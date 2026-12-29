import { StateEffect, StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import type { FlowSearchMatch } from "./utils/flowSearchReplace";

const showSearchHit = StateEffect.define<{ from: number; to: number } | null>();
const mark = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });

const searchHitField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(showSearchHit)) continue;
      return effect.value ? Decoration.set(mark.range(effect.value.from, effect.value.to)) : Decoration.none;
    }
    // Writing or moving the caret means the author has moved on.
    return transaction.docChanged || transaction.selection ? Decoration.none : value;
  },
  provide: field => EditorView.decorations.from(field)
});

/*
 * The flow search has one current match per window. What is marked in the text is the only record
 * of it: the panel numbers `shown` and nothing else, so number and mark cannot disagree.
 */
let shown: FlowSearchMatch | null = null;
let view: EditorView | null = null;
/** Where a step is heading while its card is still being laid out. */
let target: FlowSearchMatch | null = null;
/** The last match shown. Stepping goes on from here after its mark is gone. */
let last: FlowSearchMatch | null = null;
const listeners = new Set<() => void>();

export const sameMatch = (a: FlowSearchMatch, b: FlowSearchMatch) =>
  a.documentId === b.documentId && a.anchor === b.anchor && a.head === b.head;
export const shownSearchHit = () => shown;
export const searchStepBase = () => target ?? last;
export function subscribeSearchHit(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function show(next: FlowSearchMatch | null, nextView: EditorView | null) {
  view = nextView;
  if (shown === next) return;
  shown = next;
  for (const listener of listeners) listener();
}

/** All matches of the flow search, marked in whichever cards are on screen. */
let marked: ReadonlyMap<string, readonly FlowSearchMatch[]> = new Map();
const markedEditors = new Set<{ refresh: () => void }>();
const refreshMatches = StateEffect.define<null>();
const softMark = Decoration.mark({ class: "cm-searchMatch" });
export function markSearchMatches(matches: readonly FlowSearchMatch[]) {
  if (!matches.length && !marked.size) return;
  const next = new Map<string, FlowSearchMatch[]>();
  for (const match of matches) { const list = next.get(match.documentId); if (list) list.push(match); else next.set(match.documentId, [match]); }
  marked = next;
  for (const editor of markedEditors) editor.refresh();
}
const allMatches = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(readonly owner: EditorView) { this.decorations = this.build(); markedEditors.add(this); }
  refresh() { this.owner.dispatch({ effects: refreshMatches.of(null) }); }
  update(update: ViewUpdate) {
    if (update.transactions.some(tr => tr.effects.some(effect => effect.is(refreshMatches)))) this.decorations = this.build();
    // The panel searches the new text right after; until then the old marks move along with it.
    else if (update.docChanged) this.decorations = this.decorations.map(update.changes);
  }
  destroy() { markedEditors.delete(this); }
  build(): DecorationSet {
    const id = this.owner.dom.dataset.editorDocumentId ?? this.owner.contentDOM.closest<HTMLElement>("[data-editor-document-id]")?.dataset.editorDocumentId;
    const ranges: Range<Decoration>[] = [];
    for (const match of (id && marked.get(id)) || [])
      if (match.anchor < match.head && match.head <= this.owner.state.doc.length) ranges.push(softMark.range(match.anchor, match.head));
    return Decoration.set(ranges);
  }
}, { decorations: plugin => plugin.decorations });

export const searchHitExtension = [allMatches, searchHitField, ViewPlugin.fromClass(class {
  constructor(readonly owner: EditorView) {}
  update(update: ViewUpdate) { if (update.state.field(searchHitField).size === 0) this.drop(); }
  destroy() { this.drop(); }
  drop() { if (view === this.owner) show(null, null); }
})];

export function seekSearchHit(match: FlowSearchMatch) { target = match; }
export const isSearchTarget = (match: FlowSearchMatch) => target !== null && sameMatch(target, match);
/** The jump was interrupted or something else took over; the next step sets out again from the last match shown. */
export function abandonSearchJump() { target = null; }

export function landSearchHit(owner: EditorView, match: FlowSearchMatch) {
  if (!isSearchTarget(match)) return;
  target = null;
  unmarkSearchHit();
  if (match.anchor >= match.head) return;
  owner.dispatch({ effects: showSearchHit.of({ from: match.anchor, to: match.head }) });
  last = match;
  show(match, owner);
}

/** Returns the editor that was showing the match, if it is still on screen. */
export function unmarkSearchHit(): EditorView | null {
  const owner = view;
  show(null, null);
  if (!owner?.dom.isConnected) return null;
  owner.dispatch({ effects: showSearchHit.of(null) });
  return owner;
}

/** A new search: nothing visited yet. */
export function resetSearchHit() {
  target = last = null;
  return unmarkSearchHit();
}
