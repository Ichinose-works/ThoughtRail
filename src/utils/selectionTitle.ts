import { StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin } from "@codemirror/view";

export type TitleFragment = { from: number; to: number };
export const ADD_TITLE_SELECTION = "thoughtrail:add-title-selection";
export const TITLE_SOURCE_CHANGED = "thoughtrail:title-source-changed";

export function addSelectionToTitle(view: EditorView) {
  window.dispatchEvent(new CustomEvent(ADD_TITLE_SELECTION, { detail: view }));
}

export function mergeTitleFragments(ranges: readonly TitleFragment[]): TitleFragment[] {
  const result: TitleFragment[] = [];
  for (const { from, to } of [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (from >= to) continue;
    const previous = result.at(-1);
    if (previous && from <= previous.to) previous.to = Math.max(previous.to, to);
    else result.push({ from, to });
  }
  return result;
}

export function titleFromFragments(doc: Text, ranges: readonly TitleFragment[]): string {
  return ranges.map(({ from, to }) => doc.sliceString(from, to).split(/\r?\n/)
    .map(line => line.trim()).filter(Boolean).join(" ")).filter(Boolean).join(" ");
}

const setMarks = StateEffect.define<readonly TitleFragment[]>();
const titleMarks = StateField.define({
  create: () => Decoration.none,
  update(marks, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(setMarks)) return Decoration.set(effect.value.map(({ from, to }) =>
        Decoration.mark({ class: "tr-title-fragment" }).range(from, to)));
    }
    return transaction.docChanged ? Decoration.none : marks;
  },
  provide: field => EditorView.decorations.from(field)
});

const watchTitleSource = ViewPlugin.define(view => {
  const invalidate = () => window.dispatchEvent(new CustomEvent(TITLE_SOURCE_CHANGED, { detail: view }));
  return {
    update(change) {
      if (change.docChanged && change.startState.field(titleMarks, false)?.size) invalidate();
    },
    destroy() {
      if (view.state.field(titleMarks, false)?.size) invalidate();
    }
  };
});

export function markTitleFragments(view: EditorView, ranges: readonly TitleFragment[]) {
  if (!view.dom.isConnected) return;
  const effects: StateEffect<unknown>[] = [];
  if (!view.state.field(titleMarks, false)) {
    if (!ranges.length) return;
    effects.push(StateEffect.appendConfig.of([titleMarks, watchTitleSource]));
  }
  effects.push(setMarks.of(ranges));
  view.dispatch({ effects });
}

export function titleOutsideViewport(view: EditorView) {
  const page = view.dom.closest(".single-document, .flow-card");
  const scroller = view.dom.closest(".single-view, .flow-scroll");
  if (!page || !scroller) return false;
  const header = page.querySelector(".document-title-row :is(h1,input), .flow-card__header :is(h2,input)");
  if (!header) return scroller.scrollTop > 0;
  const area = scroller.getBoundingClientRect(), title = header.getBoundingClientRect();
  if (!area.height) return false;
  return title.bottom <= Math.max(0, area.top) || title.top >= Math.min(window.innerHeight, area.bottom);
}
