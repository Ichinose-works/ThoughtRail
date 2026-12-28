import { ChangeSet, EditorSelection, EditorState, Prec, StateEffect, StateField, Text, type StateCommand, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from "@codemirror/view";
import { codeFolding, foldedRanges, foldEffect, foldService, foldState, unfoldEffect } from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import { parseThoughtRailFootnotes, type ThoughtRailFootnoteDefinition } from "./utils/footnotes";
import { copyFootnoteContent, pasteFootnoteContent, footnoteIndentSpans, deleteFootnoteContent } from "./footnoteContent";
import { parseDetailsBlocks } from "./detailsExtensions";

interface GeneratedDefinition { from: number; id: string }
const generatedDefinitions = StateEffect.define<GeneratedDefinition[]>({
  map: (values, changes) => changes.empty ? values : values.map(value => ({ ...value, from: changes.mapPos(value.from, 1) }))
});
export const footnoteDocument = StateField.define({
  create: state => ({ index: parseThoughtRailFootnotes(state.doc.toString()), generated: [] as GeneratedDefinition[] }),
  update(value, tr) {
    const index = tr.docChanged ? parseThoughtRailFootnotes(tr.newDoc.toString()) : value.index;
    let generated = value.generated.map(item => ({ ...item, from: tr.changes.mapPos(item.from, 1) }));
    for (const effect of tr.effects) if (effect.is(generatedDefinitions)) generated.push(...effect.value);
    generated = generated.filter(item => index.definitions.some(def => def.from === item.from && def.normalizedId === item.id && !def.content));
    const isEdit = tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move");
    if (tr.docChanged && !isEdit) generated = [];
    return { index, generated };
  }
});

interface Layout {
  changes: ChangeSet;
  selection: EditorSelection;
  generated: GeneratedDefinition[];
}

/** Move only definition blocks when they actually have prose after them. Once
 * a document has a trailing note area, ordinary typing doesn't move text. */
function layoutNotes(text: string, selection: EditorSelection, missing: string[], remove: ReadonlySet<number>): Layout | null {
  const index = parseThoughtRailFootnotes(text);
  // A definition in an explicit content block belongs to that block. Ordinary
  // note-area normalization must not move it across the closing details tag.
  const blocks = parseDetailsBlocks(text);
  const movable = index.definitions.filter(def => !blocks.some(block => def.from > block.summaryTo && def.to <= block.to));
  const definitions = movable.filter(def => !remove.has(def.from));
  let boundary = text.length;
  let trailingCount = 0;
  for (const def of [...movable].reverse()) {
    if (text.slice(def.to, boundary).trim()) break;
    boundary = def.from;
    if (!remove.has(def.from)) trailingCount += 1;
  }
  const relocate = trailingCount !== definitions.length;
  if (!relocate && !missing.length && !remove.size) return null;
  const changes: { from: number; to: number; insert: string }[] = [];
  for (const def of index.definitions) {
    if ((relocate && movable.includes(def)) || remove.has(def.from)) changes.push({
      from: remove.has(def.from) && text.slice(def.from - 2, def.from) === "\n\n" ? def.from - 2 : def.from,
      to: def.to, insert: ""
    });
  }
  const moved = relocate ? definitions : [];
  const parts = [...moved.map(def => text.slice(def.from, def.to)), ...missing.map(id => `[^${id}]: `)];
  const retained = ChangeSet.of(changes, text.length).apply(Text.of(text.split("\n"))).toString();
  const separator = retained.endsWith("\n\n") ? "" : retained.endsWith("\n") ? "\n" : "\n\n";
  const appended = parts.length ? separator + parts.join("\n\n") : "";
  if (appended) changes.push({ from: text.length, to: text.length, insert: appended });
  const set = ChangeSet.of(changes, text.length);
  let position = set.newLength - appended.length + separator.length;
  const destinations = moved.map(def => {
    const to = position; position += def.to - def.from + 2;
    return { def, to };
  });
  const generated = missing.map(id => { const from = position; position += `[^${id}]: `.length + 2; return { from, id }; });
  const map = (pos: number) => {
    const moved = destinations.find(({ def }) => pos >= def.from && pos <= def.to);
    return moved ? moved.to + pos - moved.def.from : set.mapPos(pos, -1);
  };
  return { changes: set, generated, selection: EditorSelection.create(selection.ranges.map(range =>
    EditorSelection.range(map(range.anchor), map(range.head))), selection.mainIndex) };
}

export const completeThoughtRailFootnotes = EditorState.transactionFilter.of((tr: Transaction) => {
  const previous = tr.startState.field(footnoteDocument);
  if (!tr.docChanged || !(tr.isUserEvent("input") || tr.isUserEvent("delete") || tr.isUserEvent("move"))) return tr;
  const text = tr.newDoc.toString();
  if (!text.includes("[^")) return tr;
  const index = parseThoughtRailFootnotes(text);
  const defined = new Set(index.definitions.map(def => def.normalizedId));
  const previousIds = new Set(previous.index.references.map(ref => ref.normalizedId));
  const touched: { from: number; to: number }[] = [];
  tr.changes.iterChangedRanges((_from, _to, from, to) => touched.push({ from, to }));
  const missing = new Set<string>();
  for (const ref of index.references) {
    if (defined.has(ref.normalizedId)) continue;
    // The auto-paired ']' already makes this a reference. Complete in the same
    // transaction, never a later selection-only transaction with its own undo.
    if (!previousIds.has(ref.normalizedId) || touched.some(span => span.from < ref.to && span.to > ref.from)) missing.add(ref.normalizedId);
  }
  const remove = new Set<number>();
  for (const generated of previous.generated) {
    const from = tr.changes.mapPos(generated.from, 1);
    const own = index.definitions.find(def => def.from === from && def.normalizedId === generated.id && !def.content);
    // Typing ':' after a just-completed reference can make a handwritten
    // definition. Remove only our still-empty placeholder, never written notes.
    const renamingReference = previous.index.references.some(ref => ref.normalizedId === generated.id &&
      index.references.some(next => next.from === tr.changes.mapPos(ref.from, -1) && next.normalizedId !== generated.id));
    if (own && (index.definitions.some(def => def !== own && def.normalizedId === own.normalizedId) ||
      (renamingReference && !index.references.some(ref => ref.normalizedId === own.normalizedId)))) remove.add(from);
  }
  const layout = layoutNotes(text, tr.newSelection, [...missing], remove);
  if (!layout) return tr;
  return [tr, { sequential: true, changes: layout.changes, selection: layout.selection,
    // While a paired ID (including an IME composition) is still being edited,
    // keep the ordinary typing group; only the untouched placeholder follows it.
    effects: generatedDefinitions.of(layout.generated),
    annotations: index.references.some(ref => tr.newSelection.ranges.some(range => range.head > ref.from && range.head < ref.to))
      ? [] : isolateHistory.of("after") }];
});

export const continueThoughtRailFootnote: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false;
  const index = state.field(footnoteDocument).index;
  if (!state.selection.ranges.every(range => index.definitions.some(def => range.from >= def.contentFrom && range.to <= def.to))) return false;
  dispatch(state.update(state.changeByRange(range => ({ changes: { from: range.from, to: range.to, insert: "\n    " },
    range: EditorSelection.cursor(range.from + 5) })), { scrollIntoView: true, userEvent: "input.footnote.newline" }));
  return true;
};

const foldedNote = (state: EditorState, def: ThoughtRailFootnoteDefinition) => {
  let folded = false;
  foldedRanges(state).between(def.contentFrom, def.to, (from, to) => { if (from === def.contentFrom && to === def.to) folded = true; });
  return folded;
};

class FootnoteArea extends WidgetType {
  eq() { return true; }
  toDOM() {
    const block = document.createElement("div"); block.className = "tr-footnote-block";
    const area = document.createElement("div"); area.className = "tr-footnote-area";
    const label = document.createElement("span"); label.textContent = "脚注";
    area.append(label); block.append(area); return block;
  }
  ignoreEvent() { return true; }
}

class FootnoteToggle extends WidgetType {
  constructor(readonly from: number, readonly id: string, readonly collapsed: boolean, readonly empty: boolean, readonly unreferenced: boolean) { super(); }
  eq(other: FootnoteToggle) { return this.from === other.from && this.id === other.id && this.collapsed === other.collapsed && this.empty === other.empty && this.unreferenced === other.unreferenced; }
  toDOM(view: EditorView) {
    const span = document.createElement("span"); span.className = "tr-footnote-controls";
    const button = document.createElement("button"); button.type = "button";
    button.textContent = this.collapsed ? "+" : "−";
    button.setAttribute("aria-label", `${this.collapsed ? "展开" : "收起"}脚注 ${this.id}`);
    button.title = `${this.collapsed ? "展开" : "收起"}脚注 ${this.id}`;
    button.setAttribute("aria-expanded", String(!this.collapsed)); button.disabled = this.empty;
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => {
      const def = view.state.field(footnoteDocument).index.definitions.find(item => item.from === this.from && item.id === this.id);
      if (!def || def.to <= def.contentFrom) return;
      if (view.composing || view.compositionStarted) {
        view.plugin(deferredNoteFold)?.request(def.id, !foldedNote(view.state, def));
      } else {
        view.dispatch({ effects: (foldedNote(view.state, def) ? unfoldEffect : foldEffect).of({ from: def.contentFrom, to: def.to }) });
      }
    });
    span.append(button);
    if (this.unreferenced) { const hint = document.createElement("span"); hint.textContent = "未引用"; hint.className = "tr-footnote-unused"; span.append(hint); }
    return span;
  }
  ignoreEvent() { return true; }
}

const footnoteControls = EditorView.decorations.compute([footnoteDocument, foldState], state => {
  const index = state.field(footnoteDocument).index;
  const first = index.definitions[0];
  if (!first) return Decoration.none;
  const referenced = new Set(index.references.map(ref => ref.normalizedId));
  const ranges = [Decoration.widget({ widget: new FootnoteArea(), block: true, side: -1 }).range(first.from)];
  for (const def of index.definitions) ranges.push(Decoration.widget({ widget: new FootnoteToggle(def.from, def.id,
    foldedNote(state, def), def.contentFrom === def.to, !referenced.has(def.normalizedId)), side: -1 }).range(def.markerFrom));
  return Decoration.set(ranges, true);
});

const footnoteIndent = StateField.define({
  create: state => buildIndent(state),
  update: (value, tr) => tr.docChanged ? buildIndent(tr.state) : value,
  // Whole resource-line replacements must own their structural prefix too.
  // Otherwise this shorter replacement can suppress an image block inside a note.
  provide: field => [Prec.lowest(EditorView.decorations.from(field)), EditorView.atomicRanges.of(view => view.state.field(field))]
});
function buildIndent(state: EditorState) {
  return Decoration.set(state.field(footnoteDocument).index.definitions.flatMap(def =>
    footnoteIndentSpans(state, def).map(span => Decoration.replace({}).range(span.from, span.to))), true);
}

const revealSelectedNotes = EditorState.transactionExtender.of(tr => {
  if (!tr.selection && !tr.docChanged) return null;
  const effects: StateEffect<{ from: number; to: number }>[] = [];
  const oldDefinitions = tr.startState.field(footnoteDocument).index.definitions;
  const definitions = tr.state.field(footnoteDocument).index.definitions;
  foldedRanges(tr.startState).between(0, tr.startState.doc.length, (oldFrom, oldTo) => {
    const from = tr.changes.mapPos(oldFrom, 1), to = tr.changes.mapPos(oldTo, -1);
    const removedDefinition = tr.docChanged && oldDefinitions.some(def => def.contentFrom === oldFrom && def.to === oldTo)
      && !definitions.some(def => def.contentFrom === from && def.to === to);
    if (removedDefinition || (tr.selection && tr.newSelection.ranges.some(range => range.empty ? range.head > from && range.head < to : range.from < to && range.to > from))) {
      effects.push(unfoldEffect.of({ from, to }));
    }
  });
  return effects.length ? { effects } : null;
});

// Fold is a display action. Move any covered selection to visible boundaries in
// the same transaction, without writing text or creating a body-history entry.
const protectFoldedSelection = EditorState.transactionFilter.of(tr => {
  const folds = tr.effects.filter(effect => effect.is(foldEffect)).map(effect => effect.value as {from:number;to:number});
  if (!folds.length) return tr;
  const { definitions, references } = tr.startState.field(footnoteDocument).index;
  const map = (pos: number) => {
    for (const span of folds) if (pos >= span.from && pos <= span.to) {
      const def = definitions.find(item => tr.changes.mapPos(item.contentFrom) === span.from && tr.changes.mapPos(item.to) === span.to);
      if (def) {
        // Return to its visible body reference, not immediately before '[^id]:'.
        // Typing at that marker would turn the definition into ordinary text.
        const reference = references.find(ref => ref.normalizedId === def.normalizedId
          && !definitions.some(note => ref.from >= note.from && ref.to <= note.to));
        const boundary = reference?.to ?? (def.from > 0 ? def.from - 1 : def.markerFrom);
        return tr.changes.mapPos(boundary);
      }
    }
    return pos;
  };
  const selection = EditorSelection.create(tr.newSelection.ranges.map(range=>
    EditorSelection.range(map(range.anchor),map(range.head))),tr.newSelection.mainIndex);
  return selection.eq(tr.newSelection) ? tr : [tr,{sequential:true,selection}];
});

const deferredNoteFold = ViewPlugin.fromClass(class {
  pending: {id:string;fold:boolean} | null = null;
  timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly view: EditorView) {}
  request(id:string,fold:boolean) { this.pending={id,fold}; }
  finish() {
    if (!this.pending) return;
    clearTimeout(this.timer);
    // compositionend listeners run before the browser/CodeMirror commit settles.
    this.timer=setTimeout(()=> {
      if (!this.pending || this.view.composing) return;
      const {id,fold}=this.pending; this.pending=null;
      const def=this.view.state.field(footnoteDocument).index.definitions.find(item=>item.id===id);
      if (def && def.to>def.contentFrom) this.view.dispatch({effects:(fold?foldEffect:unfoldEffect).of({from:def.contentFrom,to:def.to})});
    },0);
  }
  update() { if (this.pending && !this.view.composing) this.finish(); }
  destroy() { clearTimeout(this.timer); this.pending=null; }
},{eventHandlers:{compositionend(){this.finish();return false;}}});

// CodeMirror normally reconstructs redo's caret from change endpoints. A body
// reference and its appended definition share an insertion endpoint, so retain
// the actual post-edit selection in its existing selection history instead.
const retainBodyCaret = EditorView.updateListener.of(update => {
  const state = update.state;
  if (state.field(footnoteDocument).index.references.some(ref => state.selection.ranges.some(range =>
    range.head > ref.from && range.head < ref.to))) return;
  const generated = update.transactions.some(tr => tr.effects.some(effect => effect.is(generatedDefinitions)));
  const finishedReference = update.transactions.some(tr => tr.isUserEvent("input") &&
    tr.startState.field(footnoteDocument).index.references.some(ref => tr.startState.selection.ranges.some(range =>
      range.head > ref.from && range.head < ref.to)));
  if (!generated && !finishedReference) return;
  queueMicrotask(() => {
    if (update.view.state === state && update.view.dom.isConnected) {
      update.view.dispatch({ selection: state.selection, userEvent: "select.footnote.remember" });
    }
  });
});

export const footnoteEditingExtensions = [footnoteDocument, completeThoughtRailFootnotes, codeFolding(), footnoteControls, footnoteIndent, protectFoldedSelection, revealSelectedNotes, deferredNoteFold, retainBodyCaret,
  EditorView.clipboardInputFilter.of(pasteFootnoteContent), EditorView.clipboardOutputFilter.of(copyFootnoteContent),
  Prec.highest(keymap.of([{ key: "Enter", run: continueThoughtRailFootnote },
    { key: "Backspace", run: deleteFootnoteContent(true) }, { key: "Delete", run: deleteFootnoteContent(false) }])),
  foldService.of((state, from) => {
    const def = state.field(footnoteDocument).index.definitions.find(def => def.from === from);
    return def && def.to > def.contentFrom ? { from: def.contentFrom, to: def.to } : null;
  })];
