import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, type DecorationSet } from "@codemirror/view";

/** Marks the match that a search panel outside this editor has just gone to. */
export const showSearchHit = StateEffect.define<{ from: number; to: number } | null>();

const hit = Decoration.mark({ class: "cm-searchMatch cm-searchMatch-selected" });

export const searchHitField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(showSearchHit)) continue;
      return effect.value && effect.value.from < effect.value.to
        ? Decoration.set(hit.range(effect.value.from, effect.value.to)) : Decoration.none;
    }
    // Writing or moving the caret means the author has moved on.
    return transaction.docChanged || transaction.selection ? Decoration.none : value;
  },
  provide: field => EditorView.decorations.from(field)
});
