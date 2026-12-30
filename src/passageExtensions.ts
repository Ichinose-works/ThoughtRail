import { ChangeSet, EditorSelection, EditorState, Facet, findClusterBreak, Prec, RangeSet, RangeValue, StateEffect, StateField,
  Text as DocText, Transaction, type ChangeDesc, type Extension, type Range, type StateCommand, type Text, type TransactionSpec } from "@codemirror/state";
import { Decoration, EditorView, keymap, WidgetType, type Command, type DecorationSet } from "@codemirror/view";
import { copyLineDown, copyLineUp, deleteCharBackward, deleteCharForward, deleteGroupBackward, deleteGroupForward, indentLess, indentMore,
  invertedEffects, isolateHistory, moveLineDown, moveLineUp } from "@codemirror/commands";
import { extentOf, followsPassages, passagesOf, passagesShown, rememberPassages, type Passage, type TextRange } from "./services/passages";

/*
 * A manuscript hides the passages that are set aside, and nothing done to the text around them can
 * change them. A side draft shows the same passages between its own words, where they can be edited.
 */

/** What a passage's button or a click on its faint text asks for; the side draft panel answers. */
export interface PassageAction { documentId: string; action: "open" | "locate" | "release" | "erase"; ids: string[]; from?: number; to?: number }
export const PASSAGE_ACTION = "thoughtrail:passage-action";
export const requestPassageAction = (detail: PassageAction) => window.dispatchEvent(new CustomEvent(PASSAGE_ACTION, { detail }));
/** An undo or redo in the manuscript showed or hid passages; the side draft follows. */
export interface PassageStep { documentId: string; released: string[]; hidden: Passage[] }
export const PASSAGE_STEP = "thoughtrail:passages-undone";

const inSideDraft = Facet.define<boolean, boolean>({ combine: values => values.some(Boolean) });
const editorId = Facet.define<string, string>({ combine: values => values[0] ?? "" });

function mapped(passage: Passage, changes: ChangeDesc, grows: boolean): Passage {
  const from = changes.mapPos(passage.from, grows ? -1 : 1), to = Math.max(from, changes.mapPos(passage.to, grows ? 1 : -1));
  return from === passage.from && to === passage.to ? passage : { ...passage, from, to };
}
const inOrder = (passages: readonly Passage[]) => [...passages].sort((a, b) => a.from - b.from || a.to - b.to);
const place = (passages: readonly Passage[], next: Passage) => inOrder([...passages.filter(passage => passage.id !== next.id), next]);

/** Everything at once, as the library has it. */
export const resetPassages = StateEffect.define<readonly Passage[]>();
export const placePassage = StateEffect.define<Passage>({ map: (passage, changes) => mapped(passage, changes, false) });
export const removePassage = StateEffect.define<string>();
const isPassageEffect = (effect: StateEffect<unknown>) => effect.is(resetPassages) || effect.is(placePassage) || effect.is(removePassage);

function nextPassages(value: readonly Passage[], tr: Transaction): readonly Passage[] {
  let next = value;
  if (tr.docChanged && next.length) next = next.map(passage => mapped(passage, tr.changes, tr.startState.facet(inSideDraft)));
  for (const effect of tr.effects) {
    if (effect.is(resetPassages)) next = effect.value;
    else if (effect.is(placePassage)) next = place(next, effect.value);
    else if (effect.is(removePassage)) next = next.filter(passage => passage.id !== effect.value);
  }
  return next;
}
export const passagesField = StateField.define<readonly Passage[]>({ create: () => [], update: nextPassages });

/** An undo gives every passage its earlier place, unless moving back with the text does that already. */
const undoPassages = invertedEffects.of(tr => {
  const before = tr.startState.field(passagesField), after = nextPassages(before, tr);
  if (!before.length && !after.length) return [];
  const grows = tr.startState.facet(inSideDraft), undone = tr.changes.invertedDesc;
  return [
    ...before.filter(passage => {
      const now = after.find(other => other.id === passage.id), back = now && mapped(now, undone, grows);
      return !back || back.from !== passage.from || back.to !== passage.to;
    }).map(passage => placePassage.of(passage)),
    ...after.filter(passage => !before.some(other => other.id === passage.id)).map(passage => removePassage.of(passage.id))
  ];
});

/** Passages that touch are one gap in the text; `rest` is where the caret stands beside it. */
interface Gap extends TextRange { rest: number }
function gapsIn(passages: readonly Passage[], doc: Text): Gap[] {
  const gaps: Gap[] = [];
  for (const passage of passages) {
    const { from, to } = extentOf(passage), last = gaps.at(-1);
    if (from === to) continue;
    if (last && from <= last.to) last.to = Math.max(last.to, to);
    else gaps.push({ from, to, rest: 0 });
  }
  // At the start of a line the gap is above the words that follow, otherwise after those before it.
  for (const gap of gaps) gap.rest = doc.lineAt(gap.from).from === gap.from ? gap.to : gap.from;
  return gaps;
}
const gaps = new WeakMap<EditorState, Gap[]>();
function gapsOf(state: EditorState): readonly Gap[] {
  let found = gaps.get(state);
  if (!found) gaps.set(state, found = gapsIn(state.field(passagesField, false) ?? [], state.doc));
  return found;
}
export const touchesHidden = (state: EditorState, from: number, to: number) =>
  !state.facet(inSideDraft) && gapsOf(state).some(gap => from < gap.to && to > gap.from);

/** What can be seen of the selected text. */
export const shownSelection = (state: EditorState): TextRange[] => state.selection.ranges.flatMap(({ from, to }) => {
  const parts: TextRange[] = [];
  if (!state.facet(inSideDraft)) for (const gap of gapsOf(state)) {
    if (gap.to <= from || gap.from >= to) continue;
    parts.push({ from, to: gap.from });
    from = gap.to;
  }
  return [...parts, { from, to }].filter(part => part.from < part.to);
});

/** The text as it reads, and the way back to the positions of the whole text. */
class ShownText {
  constructor(readonly doc: Text, readonly gaps: readonly Gap[]) {}
  toShown(at: number) { return at - this.gaps.reduce((sum, gap) => sum + Math.max(0, Math.min(at, gap.to) - gap.from), 0); }
  toWhole(at: number, side: -1 | 0 | 1) {
    for (const gap of this.gaps) {
      if (gap.from > at || gap.from === at && (side < 0 || !side && gap.rest === gap.from)) break;
      at += gap.to - gap.from;
    }
    return at;
  }
  slice(from: number, to: number) {
    let text = "";
    for (const gap of this.gaps) {
      if (gap.to <= from || gap.from >= to) continue;
      text += this.doc.sliceString(from, Math.max(from, gap.from));
      from = Math.min(to, gap.to);
    }
    return text + this.doc.sliceString(from, to);
  }
}
const shownText = (state: EditorState) => new ShownText(state.doc, gapsOf(state));

/**
 * Lets a line or deletion command work on the text as it reads, then does the same to the whole
 * text. Working on the whole text, moving a line past a hidden one would copy the hidden one.
 */
export function onShownText(state: EditorState, dispatch: (tr: Transaction) => void): Parameters<StateCommand>[0] {
  if (state.facet(inSideDraft) || !gapsOf(state).length) return { state, dispatch };
  const before = shownText(state);
  const shown = EditorState.create({
    doc: before.slice(0, state.doc.length),
    selection: EditorSelection.create(state.selection.ranges.map(range =>
      EditorSelection.range(before.toShown(range.anchor), before.toShown(range.head))), state.selection.mainIndex),
    extensions: EditorState.allowMultipleSelections.of(true)
  });
  return { state: shown, dispatch: tr => {
    const edits: { from: number; to?: number; insert?: Text }[] = [];
    tr.changes.iterChanges((from, to, _fromB, _toB, insert) => {
      let start = before.toWhole(from, from === to ? 0 : 1);
      const end = from === to ? start : before.toWhole(to, -1);
      if (insert.length) edits.push({ from: start, insert });
      for (const gap of before.gaps) {
        if (gap.from < start || gap.to > end) continue;
        edits.push({ from: start, to: gap.from });
        start = gap.to;
      }
      if (start < end) edits.push({ from: start, to: end });
    }, true);
    const changes = ChangeSet.of(edits, state.doc.length);
    const doc = changes.apply(state.doc);
    const after = new ShownText(doc, gapsIn(state.field(passagesField).map(passage => mapped(passage, changes, false)), doc));
    const isolated = tr.annotation(isolateHistory);
    dispatch(state.update({
      changes, scrollIntoView: true, userEvent: tr.annotation(Transaction.userEvent), annotations: isolated ? isolateHistory.of(isolated) : [],
      selection: EditorSelection.create(tr.newSelection.ranges.map(range =>
        EditorSelection.range(after.toWhole(range.anchor, 0), after.toWhole(range.head, 0))), tr.newSelection.mainIndex)
    }));
  } };
}
// Where the command has nothing to do, the key is used up: its default would work on the whole text.
const shownCommand = (command: StateCommand): Command => view =>
  gapsOf(view.state).length > 0 && (command(onShownText(view.state, tr => view.dispatch(tr))), true);

/** Beside a gap, deleting towards it takes the nearest character that can be seen. */
const deleteAcross = (direction: -1 | 1, command: Command): Command => view => {
  const { main } = view.state.selection;
  if (!main.empty || view.state.selection.ranges.length > 1) return false;
  const gap = gapsOf(view.state).find(gap => gap.rest === main.head && gap.rest === (direction < 0 ? gap.to : gap.from));
  // CodeMirror's deletions read nothing but the state, and shift the result through `dispatch`.
  return !!gap && (command(onShownText(view.state, tr => view.dispatch(tr)) as unknown as EditorView), true);
};
const beside = (doc: Text, at: number, direction: -1 | 1) => {
  const line = doc.lineAt(at);
  if (at === (direction < 0 ? line.from : line.to)) return Math.max(0, Math.min(doc.length, at + direction));
  return line.from + findClusterBreak(line.text, at - line.from, direction > 0);
};
const stepAcross = (direction: -1 | 1, extend: boolean): Command => view => {
  const { state } = view, { main } = state.selection;
  if (!main.empty && !extend) return false;
  const gap = gapsOf(state).find(gap => gap.rest === main.head && gap.rest === (direction < 0 ? gap.to : gap.from));
  if (!gap) return false;
  const edge = direction < 0 ? gap.from : gap.to;
  if (edge !== (direction < 0 ? 0 : state.doc.length)) {
    const head = beside(state.doc, edge, direction);
    view.dispatch({ selection: extend ? EditorSelection.range(main.anchor, head) : EditorSelection.cursor(head), scrollIntoView: true, userEvent: "select" });
  }
  return true;
};

/** `mark` is one of a pair put around text that stays. */
interface Edit { from: number; to: number; insert: Text; mark?: boolean }
const formatMark = /^[^\p{L}\p{N}\s]{1,4}$/u;
/**
 * The changes one by one. Formatting commands put the selected text back between their marks; only
 * the marks are taken for a change, so that a passage among that text is neither replaced nor repeated.
 */
function editsOf(tr: Transaction): Edit[] {
  const edits: Edit[] = [], { doc } = tr.startState;
  tr.changes.iterChanges((from, to, _fromB, _toB, insert) => {
    if (from < to && insert.length) {
      const before = doc.sliceString(from, to), after = insert.toString(), kept = after.indexOf(before), left = before.indexOf(after);
      const end = kept + before.length;
      if (kept >= 0) {
        if (kept) edits.push({ from, to: from, insert: insert.slice(0, kept), mark: true });
        if (end < after.length) edits.push({ from: to, to, insert: insert.slice(end), mark: true });
        return;
      }
      if (left >= 0 && formatMark.test(before.slice(0, left)) && formatMark.test(before.slice(left + after.length))) {
        edits.push({ from, to: from + left, insert: DocText.empty }, { from: from + left + after.length, to, insert: DocText.empty });
        return;
      }
    }
    edits.push({ from, to, insert });
  }, true);
  return edits;
}

/**
 * The same transaction without its changes to `kept`, which are in order. What it inserts always
 * stays; CodeMirror's own change filter would drop text typed over a selection starting at a kept range.
 * Null when it reaches none of them, unless `always`.
 */
function sparing(tr: Transaction, kept: readonly TextRange[], insertAt: (from: number) => number, all = editsOf(tr), always = false): Transaction | null {
  const edits: { from: number; to?: number; insert?: Text }[] = [], spared: TextRange[] = [], { doc } = tr.startState;
  const reached = (from: number, to: number) => kept.filter(range => from === to ? range.from < from && range.to > from : range.from < to && range.to > from);
  let moved = -1, needed = always;
  tr.changes.iterChanges((from, to) => { needed ||= reached(from, to).length > 0; }, true);
  if (!needed) return null;
  for (let { from, to, insert } of all) {
    const inside = reached(from, to);
    if (!inside.length) { edits.push({ from, to, insert }); continue; }
    if (insert.length) {
      const at = insertAt(from);
      if (at !== from) moved = at;
      edits.push({ from: at, insert });
    }
    for (const range of inside) {
      if (range.from > from) edits.push({ from, to: range.from });
      if (from < to) spared.push({ from: Math.max(from, range.from), to: Math.min(to, range.to) });
      from = Math.max(from, range.to);
    }
    if (from < to) edits.push({ from, to });
  }
  const changes = ChangeSet.of(edits, doc.length), back = ChangeSet.of(spared, doc.length).map(changes).invert(changes.apply(doc));
  const event = tr.annotation(Transaction.userEvent), recorded = tr.annotation(Transaction.addToHistory), isolated = tr.annotation(isolateHistory);
  return tr.startState.update({
    changes, scrollIntoView: tr.scrollIntoView, filter: false, effects: StateEffect.mapEffects(tr.effects, back),
    selection: moved < 0 ? tr.newSelection.map(back, -1) : EditorSelection.cursor(changes.mapPos(moved, 1)),
    annotations: [...event ? [Transaction.userEvent.of(event)] : [], ...recorded === undefined ? [] : [Transaction.addToHistory.of(recorded)],
      ...isolated ? [isolateHistory.of(isolated)] : []]
  });
}

/** Text cut around passages. Pasted into the same manuscript, it takes them along. */
interface Cut { text: string; carried: { id: string; at: number }[] }
const lastCut = new WeakMap<EditorView, Cut>();
const cutOf = StateField.define<{ view: EditorView | null }>({ create: () => ({ view: null }), update: value => value });
function carriedBy(state: EditorState): Cut | null {
  if (state.selection.ranges.length > 1 || state.selection.main.empty) return null;
  const { from, to } = state.selection.main, shown = shownText(state);
  const carried = state.field(passagesField).filter(passage => extentOf(passage).from >= from && extentOf(passage).to <= to)
    .map(passage => ({ id: passage.id, at: shown.toShown(extentOf(passage).from) - shown.toShown(from) }));
  return carried.length ? { text: shown.slice(from, to), carried } : null;
}
function followText(tr: Transaction): TransactionSpec | null {
  const dropped = tr.isUserEvent("move.drop");
  if (!dropped && !tr.isUserEvent("input.paste")) return null;
  const view = tr.startState.field(cutOf).view, cut = dropped ? carriedBy(tr.startState) : view && lastCut.get(view);
  if (!cut) return null;
  let start = -1, inserts = 0;
  tr.changes.iterChanges((_from, _to, fromB, _toB, inserted) => {
    if (!inserted.length) return;
    inserts++;
    if (inserted.toString() === cut.text) start = fromB;
  }, true);
  const now = nextPassages(tr.startState.field(passagesField), tr), doc = tr.newDoc;
  const moving = cut.carried.map(({ id, at }) => ({ passage: now.find(passage => passage.id === id), at }));
  if (start < 0 || inserts !== 1 || moving.some(({ passage }) => !passage)) return null;
  const edits: { from: number; to?: number; insert?: Text }[] = [];
  for (const { passage, at } of moving) {
    const extent = extentOf(passage!);
    // A line break that would close the text again belongs behind the passage, not in front of it.
    edits.push({ from: extent.from, to: extent.to }, { from: start + at, insert: doc.slice(extent.from, extent.to) });
  }
  const changes = ChangeSet.of(edits, doc.length);
  let behind = 0, last = -1;
  const effects = moving.map(({ passage, at }) => {
    if (at !== last) { behind = 0; last = at; }
    const extent = extentOf(passage!), from = changes.mapPos(start + at, -1) + behind + passage!.lead;
    behind += extent.to - extent.from;
    return placePassage.of({ ...passage!, from, to: from + passage!.to - passage!.from });
  });
  return { changes, effects, selection: tr.newSelection.map(changes, 1), sequential: true };
}

/**
 * Keeps the caret on the one side of each gap where typing goes on with the text. The browser may
 * report either side for the same place, after an input method closes for example.
 */
function settled({ ranges, mainIndex }: EditorSelection, found: readonly Gap[]): EditorSelection | null {
  const rest = (at: number) => found.find(gap => at >= gap.from && at <= gap.to)?.rest ?? at;
  return ranges.some(range => rest(range.anchor) !== range.anchor || rest(range.head) !== range.head)
    ? EditorSelection.create(ranges.map(range => EditorSelection.range(rest(range.anchor), rest(range.head))), mainIndex) : null;
}

/** An undo of something older than hiding a passage would change text nobody sees. */
function undoneInside(tr: Transaction): string[] {
  if (!tr.docChanged || !tr.isUserEvent("undo") && !tr.isUserEvent("redo") || tr.effects.some(isPassageEffect)) return [];
  return tr.startState.field(passagesField).filter(passage => {
    const { from, to } = extentOf(passage);
    let inside = false;
    tr.changes.iterChangedRanges((start, end) => { inside ||= start === end ? start > from && start < to : start < to && end > from; });
    return inside;
  }).map(passage => passage.id);
}
/** Such an undo shows the passage again instead, as undoing the step that hid it does. */
export function dispatchBesidePassages(transactions: readonly Transaction[], view: EditorView) {
  const state = transactions[0]?.startState;
  const ids = !state || state.facet(inSideDraft) ? [] : transactions.flatMap(undoneInside);
  if (ids.length) view.update([state.update({ effects: ids.map(id => removePassage.of(id)), userEvent: "undo",
    annotations: Transaction.addToHistory.of(false) })]);
  else view.update(transactions);
  // Undo and changes from elsewhere pass by the filters below and may leave the caret on the other side of a gap.
  if (view.state.facet(inSideDraft) || !transactions.length) return;
  const selection = settled(view.state.selection, gapsOf(view.state));
  if (selection) view.update([view.state.update({ selection, filter: false, annotations: Transaction.addToHistory.of(false) })]);
}

export const showHidden = StateEffect.define<boolean>();
const hiddenShown = StateField.define<boolean>({
  create: passagesShown,
  update: (value, tr) => tr.effects.reduce((shown, effect) => effect.is(showHidden) ? effect.value : shown, value)
});

class HiddenSpot extends WidgetType {
  constructor(readonly ids: string, readonly touched: boolean, readonly block: boolean) { super(); }
  eq(other: HiddenSpot) { return this.ids === other.ids && this.touched === other.touched && this.block === other.block; }
  toDOM(view: EditorView) {
    const spot = document.createElement(this.block ? "div" : "span");
    spot.className = "tr-hidden-passage";
    if (!this.touched) return spot;
    const button = document.createElement("button");
    button.type = "button";
    button.tabIndex = -1;
    button.title = "这里有一段收在侧稿里，点一下打开";
    button.setAttribute("aria-label", button.title);
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => requestPassageAction({ documentId: view.state.facet(editorId), action: "open", ids: this.ids.split(" ") });
    spot.append(button);
    return spot;
  }
  get estimatedHeight() { return this.block ? 0 : -1; }
  ignoreEvent() { return true; }
}

function hiddenDecorations(state: EditorState): DecorationSet {
  const passages = state.field(passagesField), { doc } = state, found: Range<Decoration>[] = [];
  const shown = state.field(hiddenShown), all = gapsOf(state);
  const blocks: { from: number; to: number; ids: string; touched: boolean; block: boolean }[] = [];
  let covered = 0;
  for (const gap of all) {
    const ids = passages.filter(passage => passage.from >= gap.from && passage.to <= gap.to).map(passage => passage.id).join(" ");
    if (shown) {
      const attributes = { title: "收在侧稿里，点一下去那里修改" };
      for (let at = gap.from; at <= gap.to;) {
        const line = doc.lineAt(at);
        if (line.from >= gap.from && line.to <= gap.to && (line.to > line.from || line.to < gap.to))
          found.push(Decoration.line({ class: "tr-passage-shown", attributes }).range(line.from));
        else if (Math.min(line.to, gap.to) > at) found.push(Decoration.mark({ class: "tr-passage-shown", attributes }).range(at, Math.min(line.to, gap.to)));
        at = line.to + 1;
      }
      continue;
    }
    // Hidden lines are taken out as lines, so that those around them keep their own style.
    const first = doc.lineAt(gap.from), last = doc.lineAt(gap.to);
    const from = first.from === gap.from ? gap.from : first.to === gap.from ? gap.from + 1 : -1;
    const to = last.to === gap.to && (last.from < gap.to || last.from !== last.to) ? gap.to : last.from === gap.to ? gap.to - 1 : -1;
    const block = from >= 0 && to >= from && doc.lineAt(from).from === from && doc.lineAt(to).to === to;
    if (block) covered += doc.lineAt(to).number - doc.lineAt(from).number + 1;
    const near = block && gap.from ? gap.from - 1 : gap.from;
    blocks.push({ ...(block ? { from, to } : gap), ids, block, touched: state.selection.ranges.some(range => range.from <= gap.to && range.to >= near) });
  }
  // With every line hidden, one stays as the empty line to write on.
  if (covered === doc.lines && blocks.length) Object.assign(blocks.at(-1)!, { ...all.at(-1)!, block: false });
  for (const { from, to, ids, touched, block } of blocks)
    found.push(Decoration.replace({ widget: new HiddenSpot(ids, touched, block), block }).range(from, to));
  return Decoration.set(found, true);
}

const atom = new class extends RangeValue {}();
const manuscriptPassages: Extension = [
  EditorState.transactionFilter.of(original => {
    const changed = original.effects.some(isPassageEffect);
    if (!changed && (!original.startState.field(passagesField).length || !original.docChanged && !original.selection)) return original;
    const kept = original.startState.field(passagesField).map(extentOf);
    const tr = original.docChanged && sparing(original, kept,
      from => kept.find(range => range.from < from && from < range.to)?.to ?? from) || original;
    const follow = followText(tr);
    if (follow) return [tr, follow];
    const selection = settled(tr.newSelection, gapsIn(nextPassages(tr.startState.field(passagesField), tr), tr.newDoc));
    return selection ? [tr, { selection, sequential: true }] : tr;
  }),
  hiddenShown,
  EditorView.decorations.compute(["doc", "selection", passagesField, hiddenShown], hiddenDecorations),
  EditorView.atomicRanges.of(view => RangeSet.of(gapsOf(view.state).map(gap => atom.range(gap.from, gap.to)))),
  EditorView.clipboardOutputFilter.of((text, state) => {
    if (!gapsOf(state).length) return text;
    const shown = shownText(state), { ranges } = state.selection;
    if (ranges.some(range => !range.empty)) return ranges.filter(range => !range.empty).map(range => shown.slice(range.from, range.to)).join("\n");
    return [...new Set(ranges.map(range => state.doc.lineAt(range.head)))].map(line => shown.slice(line.from, line.to)).join("\n");
  }),
  cutOf,
  EditorView.updateListener.of(update => {
    update.state.field(cutOf).view = update.view;
    for (const tr of update.transactions) {
      if (tr.isUserEvent("delete.cut")) {
        const cut = carriedBy(tr.startState);
        if (cut) lastCut.set(update.view, cut); else lastCut.delete(update.view);
      } else if (tr.isUserEvent("input.paste") && tr.effects.some(effect => effect.is(placePassage))) lastCut.delete(update.view);
      if (!tr.isUserEvent("undo") && !tr.isUserEvent("redo")) continue;
      const before = tr.startState.field(passagesField), after = tr.state.field(passagesField);
      const released = before.filter(passage => !after.some(other => other.id === passage.id)).map(passage => passage.id);
      const hidden = after.filter(passage => !before.some(other => other.id === passage.id));
      if (released.length || hidden.length) window.dispatchEvent(new CustomEvent<PassageStep>(PASSAGE_STEP,
        { detail: { documentId: update.state.facet(editorId), released, hidden } }));
    }
  }),
  EditorView.domEventHandlers({
    // What was cut before is no longer what a paste brings.
    copy(_event, view) { lastCut.delete(view); return false; },
    mousedown(event, view) {
      if (event.button || !(event.target instanceof Element) || !event.target.closest(".tr-passage-shown")) return false;
      const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
      const passage = view.state.field(passagesField).find(passage => at >= passage.from && at <= passage.to);
      if (!passage) return false;
      event.preventDefault();
      requestPassageAction({ documentId: view.state.facet(editorId), action: "open", ids: [passage.id], from: at - passage.from, to: at - passage.from });
      return true;
    }
  }),
  Prec.highest(keymap.of([
    { key: "Backspace", run: deleteAcross(-1, deleteCharBackward), shift: deleteAcross(-1, deleteCharBackward) },
    { key: "Delete", run: deleteAcross(1, deleteCharForward) },
    { key: "Mod-Backspace", run: shownCommand(deleteGroupBackward) }, { key: "Mod-Delete", run: shownCommand(deleteGroupForward) },
    { key: "ArrowLeft", run: stepAcross(-1, false), shift: stepAcross(-1, true) },
    { key: "ArrowRight", run: stepAcross(1, false), shift: stepAcross(1, true) },
    { key: "Alt-ArrowUp", run: shownCommand(moveLineUp) }, { key: "Alt-ArrowDown", run: shownCommand(moveLineDown) },
    { key: "Mod-[", run: shownCommand(indentLess) }, { key: "Mod-]", run: shownCommand(indentMore) },
    { key: "Shift-Alt-ArrowUp", run: shownCommand(copyLineUp) }, { key: "Shift-Alt-ArrowDown", run: shownCommand(copyLineDown) }
  ]))
];

/* In the side draft */

const releaseRequest = StateEffect.define<string[]>();
class PassageRule extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: PassageRule) { return this.id === other.id; }
  toDOM(view: EditorView) {
    const rule = document.createElement("div");
    rule.className = "tr-passage-rule";
    const add = (action: PassageAction["action"], label: string, title: string) => {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = label;
      button.title = title;
      button.setAttribute("aria-label", label || title);
      button.className = `tr-passage-rule__${action}`;
      button.onmousedown = event => event.preventDefault();
      button.onclick = () => requestPassageAction({ documentId: view.state.facet(editorId), action, ids: [this.id] });
      rule.append(button);
    };
    add("locate", "", "回到正文里的位置");
    add("release", "放回正文", "在正文原处重新显示，并从侧稿移除");
    add("erase", "从原文删除", "正文里的原文也一起删除");
    return rule;
  }
  get estimatedHeight() { return 26; }
  ignoreEvent() { return true; }
}

const breakAt = (doc: Text, at: number) => at >= 0 && at < doc.length && doc.sliceString(at, at + 1) === "\n";
const sideDraftPassages: Extension = [
  inSideDraft.of(true),
  // Removing a passage as a whole means giving it back, never losing it.
  EditorState.transactionFilter.of(tr => {
    const passages = tr.startState.field(passagesField), { doc } = tr.startState;
    if (!passages.length || !tr.docChanged) return tr;
    const edits = editsOf(tr), kept: TextRange[] = [], whole: Passage[] = [];
    let crossed = false;
    tr.changes.iterChanges((start, end) => { crossed ||= passages.some(({ from, to }) => start < to && end > from && (start < from || end > to)); }, true);
    // A line may move within one passage or among the writer's own. Across an edge it would mix the two.
    const reached = passages.filter(({ from, to }) => edits.some(edit => edit.from <= to && edit.to >= from));
    if (tr.isUserEvent("move.line") && reached.length &&
        (reached.length > 1 || edits.some(edit => edit.from < reached[0].from || edit.to > reached[0].to))) return [];
    // Ranges that only touch stay apart: the line between two passages is there to write on.
    const keep = (from: number, to: number) => {
      const last = kept.at(-1);
      if (last && from < last.to) last.to = Math.max(last.to, to); else if (from < to) kept.push({ from, to });
    };
    for (const passage of passages) {
      const { from, to } = passage;
      const removed = edits.some(({ from: start, to: end, insert }) => from === to
        ? end > start && (start < from && end >= from || start <= to && end > to)
        : start <= from && end >= to && (end - start > to - from || !insert.length));
      // The line breaks beside a passage keep it on lines of its own. Marks may stand there instead.
      const above = from - Number(breakAt(doc, from - 1)), below = to + Number(breakAt(doc, to));
      if (removed) {
        whole.push(passage);
        keep(above, below);
      } else {
        keep(above, from);
        keep(to, below);
      }
    }
    // Written over whole passages, text is the writer's own and goes below them.
    const written = (from: number) => {
      for (const { from: start, to } of whole) if (from >= start && from <= to) from = to + Number(breakAt(doc, to));
      return from;
    };
    const next = sparing(tr, kept, written, edits, crossed);
    if (!next) return tr;
    // Marks around more than one passage belong to the writer's text. Half a pair in a passage would spoil both.
    const marks = edits.filter(edit => edit.mark).map(edit => edit.from);
    const brought = tr.isUserEvent("input.paste") || tr.isUserEvent("input.drop");
    if (!brought && marks.some(at => passages.some(({ from, to }) => at > from && at < to))) return [];
    const closed = passages.filter(passage => whole.includes(passage) || marks.includes(passage.from) || marks.includes(passage.to) ||
      edits.some(edit => written(edit.from) < passage.from && edit.to > passage.from));
    // One that the manuscript does not show yet keeps its place; it is not known here what it says.
    const release = whole.filter(passage => passage.sideId).map(passage => passage.id);
    return closed.length ? [next, { effects: [...closed.map(passage => placePassage.of(mapped(passage, next.changes, false))),
      ...release.length ? [releaseRequest.of(release)] : []], sequential: true }] : next;
  }),
  EditorView.updateListener.of(update => {
    for (const tr of update.transactions) for (const effect of tr.effects) {
      if (!effect.is(releaseRequest)) continue;
      const documentId = update.state.facet(editorId), ids = effect.value;
      // The edit itself is handed on first.
      queueMicrotask(() => requestPassageAction({ documentId, action: "release", ids }));
    }
  }),
  // At either end of a passage Enter goes on with the writer's own words; Shift+Enter adds a line to it.
  Prec.highest(keymap.of([{ key: "Enter", run: view => {
    const { state } = view, { main } = state.selection;
    if (view.composing || !main.empty) return false;
    const passage = state.field(passagesField).find(({ from, to }) => main.head === to || main.head === from);
    if (!passage) return false;
    const { doc } = state, below = breakAt(doc, passage.to), above = breakAt(doc, passage.from - 1);
    if (main.head === passage.to) {
      const next = below ? doc.lineAt(passage.to + 1) : null;
      if (next && !next.length) view.dispatch({ selection: { anchor: next.from }, scrollIntoView: true, userEvent: "select" });
      else view.dispatch({ changes: { from: passage.to + Number(below), insert: "\n" }, selection: { anchor: passage.to + 1 },
        effects: placePassage.of(passage), scrollIntoView: true, userEvent: "input" });
    } else view.dispatch({ changes: { from: passage.from - Number(above), insert: "\n" }, selection: { anchor: passage.from },
      effects: placePassage.of({ ...passage, from: passage.from + 1, to: passage.to + 1 }), scrollIntoView: true, userEvent: "input" });
    return true;
  } }])),
  EditorView.decorations.compute(["doc", passagesField], state => {
    const found: Range<Decoration>[] = [];
    for (const { id, sideId, from, to } of state.field(passagesField)) {
      if (!sideId) continue;
      const first = state.doc.lineAt(from);
      found.push(Decoration.widget({ widget: new PassageRule(id), block: true, side: -1 }).range(first.from));
      for (let at = first.from; at <= to;) {
        const line = state.doc.lineAt(at);
        found.push(Decoration.line({ class: "tr-passage" }).range(line.from));
        at = line.to + 1;
      }
    }
    return Decoration.set(found, true);
  })
];

/** Passages of the document an editor shows; the positions follow every edit and are kept for saving. */
export function passageExtensions(documentId: string): Extension {
  return [
    passagesField.init(state => passagesOf(documentId, state.doc.toString())), editorId.of(documentId), undoPassages,
    documentId.startsWith("side:") ? sideDraftPassages : manuscriptPassages,
    EditorView.updateListener.of(update => {
      const passages = update.state.field(passagesField);
      if (update.docChanged && (passages.length || followsPassages(documentId)) || passages !== update.startState.field(passagesField))
        rememberPassages(documentId, update.state.doc.toString(), passages);
    })
  ];
}
