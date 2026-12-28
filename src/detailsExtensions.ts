import { EditorSelection, EditorState, Prec } from "@codemirror/state";
import { codeFolding, foldedRanges, foldEffect, foldService, foldState, unfoldEffect } from "@codemirror/language";
import { Decoration, EditorView, ViewPlugin, WidgetType, keymap } from "@codemirror/view";
import { footnoteDocument } from "./footnoteExtensions";
import { editorCommentRanges } from "./utils/editorComments";

export interface DetailsBlock { from: number; summaryFrom: number; summaryTo: number; to: number; title: string; short?: boolean }

/** Only explicit, line-delimited blocks. No HTML evaluation or attribute handling. */
export function parseDetailsBlocks(text: string): DetailsBlock[] {
  const comments = editorCommentRanges(text), stack: { from: number; summaryFrom?: number; summaryTo?: number; title?: string; short?: boolean }[] = [];
  const blocks: DetailsBlock[] = [];
  for (const match of text.matchAll(/^([ \t]*)(<details>|<summary>(.*?)<\/summary>|<\/details>|:::fold(?:[ \t]+(.+?))?|:::)[ \t]*\r?$/gm)) {
    const from = match.index!, to = from + match[0].length;
    if (comments.some(span => from >= span.from && from < span.to)) continue;
    if (match[2].startsWith(":::fold")) stack.push({ from, summaryFrom: from, summaryTo: to, title: match[4]?.trim() || "折叠块", short: true });
    else if (match[2] === "<details>") stack.push({ from });
    else if (match[2] === "</details>" || match[2] === ":::") {
      if (Boolean(stack.at(-1)?.short) !== (match[2] === ":::")) continue;
      const entry = stack.pop();
      if (entry?.summaryFrom !== undefined && entry.summaryTo !== undefined) {
        blocks.push({ from: entry.from, summaryFrom: entry.summaryFrom, summaryTo: entry.summaryTo, to, title: entry.title || "折叠块", ...(entry.short ? { short: true } : {}) });
      }
    } else {
      const entry = stack.at(-1);
      if (entry && entry.summaryFrom === undefined && !text.slice(entry.from + text.slice(entry.from).indexOf("\n"), from).trim()) {
        entry.summaryFrom = from; entry.summaryTo = to; entry.title = match[3];
      }
    }
  }
  return blocks.sort((a,b) => a.from - b.from);
}

function isFolded(state: EditorState, block: DetailsBlock) {
  let folded = false;
  foldedRanges(state).between(block.summaryTo, block.to, (from,to) => { if (from === block.summaryTo && to === block.to) folded = true; });
  return folded;
}

class DetailsToggle extends WidgetType {
  constructor(readonly from: number, readonly title: string, readonly collapsed: boolean) { super(); }
  eq(other: DetailsToggle) { return this.from === other.from && this.title === other.title && this.collapsed === other.collapsed; }
  toDOM(view: EditorView) {
    const button = document.createElement("button"); button.type = "button"; button.className = "tr-details-toggle";
    button.textContent = this.collapsed ? "+" : "−";
    button.title = `${this.collapsed ? "展开" : "收起"}内容块：${this.title}`;
    button.setAttribute("aria-label", button.title); button.setAttribute("aria-expanded", String(!this.collapsed));
    button.onmousedown = event => event.preventDefault();
    button.onclick = () => view.plugin(deferredDetailsFold)?.request(this.from);
    return button;
  }
  ignoreEvent() { return true; }
}

const deferredDetailsFold = ViewPlugin.fromClass(class {
  pending: number | null = null;
  timer: ReturnType<typeof setTimeout> | undefined;
  constructor(readonly view: EditorView) {}
  request(from: number) { this.pending = from; this.finish(); }
  finish() {
    clearTimeout(this.timer);
    if (this.pending === null) return;
    this.timer = setTimeout(() => {
      if (this.pending === null || this.view.composing) return;
      const from = this.pending; this.pending = null;
      const block = parseDetailsBlocks(this.view.state.doc.toString()).find(block => block.from === from);
      if (block) this.view.dispatch({ effects: (isFolded(this.view.state, block) ? unfoldEffect : foldEffect).of({ from: block.summaryTo, to: block.to }) });
    },0);
  }
  update(update: import("@codemirror/view").ViewUpdate) {
    if (this.pending !== null) this.pending = update.changes.mapPos(this.pending, -1);
    this.finish();
  }
  destroy() { clearTimeout(this.timer); this.pending = null; }
},{ eventHandlers: { compositionend() { this.finish(); return false; } } });

const protectDetailsSelection = EditorState.transactionFilter.of(tr => {
  const blocks = parseDetailsBlocks(tr.startState.doc.toString());
  const folds = tr.effects.filter(effect => effect.is(foldEffect)).map(effect => effect.value as {from:number;to:number});
  if (!folds.length) return tr;
  const safe = (pos: number) => {
    const block = blocks.find(block => folds.some(span => span.from === tr.changes.mapPos(block.summaryTo) && span.to === tr.changes.mapPos(block.to)) && pos > tr.changes.mapPos(block.summaryTo) && pos <= tr.changes.mapPos(block.to));
    // Keep typing inside the visible summary text, not inside hidden content.
    return block ? tr.changes.mapPos(block.short ? block.summaryTo : block.summaryTo - "</summary>".length) : pos;
  };
  const selection = EditorSelection.create(tr.newSelection.ranges.map(range => EditorSelection.range(safe(range.anchor),safe(range.head))),tr.newSelection.mainIndex);
  return selection.eq(tr.newSelection) ? tr : [tr,{sequential:true,selection}];
});

const removeInvalidDetailsFolds = EditorState.transactionExtender.of(tr => {
  if (!tr.docChanged) return null;
  const before = parseDetailsBlocks(tr.startState.doc.toString());
  const after = parseDetailsBlocks(tr.newDoc.toString());
  const effects: ReturnType<typeof unfoldEffect.of>[] = [];
  foldedRanges(tr.startState).between(0, tr.startState.doc.length, (oldFrom, oldTo) => {
    const from = tr.changes.mapPos(oldFrom, 1), to = tr.changes.mapPos(oldTo, -1);
    if (before.some(block => block.summaryTo === oldFrom && block.to === oldTo)
      && !after.some(block => block.summaryTo === from && block.to === to)) effects.push(unfoldEffect.of({ from, to }));
  });
  return effects.length ? { effects } : null;
});

export function insertDetails(view: EditorView) {
  if (view.composing) return false;
  const {from, to} = view.state.selection.main;
  const selected = view.state.sliceDoc(from, to);
  const before = (view.state.doc.lineAt(from).from === from ? "" : "\n") + ":::fold\n";
  const after = "\n:::" + (view.state.doc.lineAt(to).to === to ? "" : "\n");
  view.dispatch({ changes: {from, to, insert: before + selected + after},
    selection: { anchor: from + before.length, head: from + before.length + selected.length },
    userEvent: "input.fold", scrollIntoView: true });
  return true;
}

class DetailsLabel extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(other: DetailsLabel) { return other.label === this.label; }
  toDOM() { const span = document.createElement("span"); span.textContent = this.label; return span; }
  ignoreEvent() { return false; }
}

const detailsMarkup = EditorView.decorations.compute(["doc", "selection", foldState], state => {
  const marks = [];
  const {from, to} = state.selection.main;
  for (const block of parseDetailsBlocks(state.doc.toString())) {
    const lines = new Set([state.doc.lineAt(block.from), state.doc.lineAt(block.summaryFrom), state.doc.lineAt(block.to)]);
    const seen = new Set<number>();
    for (const line of lines) {
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      if (from <= line.to && to >= line.from || (line.to === block.to && isFolded(state, block))) continue;
      const label = line.from === block.summaryFrom ? block.title : "";
      marks.push(Decoration.replace({ widget: new DetailsLabel(label) }).range(line.from, line.to));
    }
  }
  return Decoration.set(marks, true);
});

const plainFoldEnter = Prec.high(keymap.of([{ key: "Enter", run: view => {
  const s = view.state, at = s.selection.main.from, line = s.doc.lineAt(at);
  if (view.composing || /^\s*(?:[-*+] |\d+[.)] |\[\^|>)/.test(line.text) || s.field(footnoteDocument, false)?.index.definitions.some(def => at >= def.from && at <= def.to)) return false;
  if (!parseDetailsBlocks(s.doc.toString()).some(b => at > b.summaryTo && at < b.to && !isFolded(s,b))) return false;
  view.dispatch(s.replaceSelection("\n"), { userEvent: "input.type", scrollIntoView: true });
  return true;
} }]));

export const thoughtRailDetails = [detailsMarkup, plainFoldEnter,codeFolding(), deferredDetailsFold, protectDetailsSelection, removeInvalidDetailsFolds,
  EditorView.decorations.compute(["doc", foldState], state => Decoration.set(parseDetailsBlocks(state.doc.toString()).map(block =>
    Decoration.widget({widget:new DetailsToggle(block.from,block.title,isFolded(state,block)),side:-1}).range(block.summaryFrom)),true)),
  foldService.of((state,from) => {
    const block = parseDetailsBlocks(state.doc.toString()).find(block => block.summaryFrom === from || block.from === from);
    return block ? {from:block.summaryTo,to:block.to} : null;
  })
];
