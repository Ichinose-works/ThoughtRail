import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from "@codemirror/view";

const showSearchHit = StateEffect.define<{ from: number; to: number } | null>();
const hit = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });

const searchHitField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(showSearchHit)) continue;
      return effect.value ? Decoration.set(hit.range(effect.value.from, effect.value.to)) : Decoration.none;
    }
    // Writing or moving the caret means the author has moved on.
    return transaction.docChanged || transaction.selection ? Decoration.none : value;
  },
  provide: field => EditorView.decorations.from(field)
});

// A window shows one match of the flow search at a time, whichever card it is in.
let marked: EditorView | null = null;
let generation = 0;
const dropListeners = new Set<() => void>();

const dropWatcher = ViewPlugin.fromClass(class {
  constructor(readonly view: EditorView) {}
  update(update: ViewUpdate) { if (update.state.field(searchHitField).size === 0) this.drop(); }
  destroy() { this.drop(); }
  drop() {
    if (marked !== this.view) return;
    marked = null;
    generation++;
    for (const listener of dropListeners) listener();
  }
});

export const searchHitExtension = [searchHitField, dropWatcher];

/** Told when the mark goes by itself: the author moved the caret, wrote, or scrolled its card away. */
export function listenSearchHitDropped(listener: () => void) {
  dropListeners.add(listener);
  return () => { dropListeners.delete(listener); };
}

/** Changes whenever the mark is cleared, so a jump still under way can tell that its match is no longer wanted. */
export const searchHitGeneration = () => generation;

export function markSearchHit(view: EditorView, from: number, to: number) {
  clearSearchHit();
  if (from >= to) return;
  view.dispatch({ effects: showSearchHit.of({ from, to }) });
  marked = view;
}

/** Returns the editor that was showing the match, if it is still on screen. */
export function clearSearchHit(): EditorView | null {
  const view = marked;
  marked = null;
  generation++;
  if (!view?.dom.isConnected) return null;
  view.dispatch({ effects: showSearchHit.of(null) });
  return view;
}
