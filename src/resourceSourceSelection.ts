import { EditorSelection, Prec, StateEffect, StateField, type EditorState, type Transaction } from "@codemirror/state";
import { EditorView, ViewPlugin, keymap, type Command } from "@codemirror/view";
import { resourceObjectExtensions, selectedResourceObject } from "./resourceObject";

const pointerSelection = StateEffect.define<boolean>();

/** Resource source layout follows a caret, not every intermediate drag range. */
export const resourceSourceSelection = StateField.define<{ selection: EditorSelection; pointer: boolean }>({
  create: state => ({ selection: state.selection, pointer: false }),
  update(value, tr) {
    let pointer = value.pointer;
    for (const effect of tr.effects) if (effect.is(pointerSelection)) pointer = effect.value;
    let selection = value.selection.map(tr.changes);
    if (!pointer && (tr.selection || value.pointer) &&
        (tr.newSelection.ranges.every(range => range.empty) || tr.isUserEvent("select.resource"))) selection = tr.newSelection;
    return { pointer, selection };
  }
});

export function resourceSourceVisible(state: EditorState, from: number, to: number) {
  const object = state.field(selectedResourceObject, false);
  return !(object?.from === from && object.to === to) &&
    state.field(resourceSourceSelection).selection.ranges.some(range => range.from <= to && range.to >= from);
}
export function resourceSelectionLayoutChanged(tr: Transaction) {
  return !tr.startState.field(resourceSourceSelection).selection.eq(tr.state.field(resourceSourceSelection).selection) ||
    tr.startState.field(selectedResourceObject, false) !== tr.state.field(selectedResourceObject, false);
}

const pointerTracking = ViewPlugin.fromClass(class {
  finish = () => {
    if (this.view.state.field(resourceSourceSelection).pointer) this.view.dispatch({ effects: pointerSelection.of(false) });
  };
  constructor(readonly view: EditorView) {
    view.dom.ownerDocument.addEventListener("pointerup", this.finish);
    view.dom.ownerDocument.addEventListener("pointercancel", this.finish);
    view.dom.ownerDocument.defaultView?.addEventListener("blur", this.finish);
  }
  destroy() {
    this.view.dom.ownerDocument.removeEventListener("pointerup", this.finish);
    this.view.dom.ownerDocument.removeEventListener("pointercancel", this.finish);
    this.view.dom.ownerDocument.defaultView?.removeEventListener("blur", this.finish);
  }
}, { eventHandlers: {
  pointerdown(event) {
    if (event.button !== 0 || (event.target as Element)?.closest("button, a, input, [contenteditable=false]")) return false;
    this.view.dispatch({ effects: pointerSelection.of(true) });
    return false;
  }
} });

const enterAdjacentResource = (direction: -1 | 1, extend = false): Command => view => {
  if (view.composing || view.compositionStarted || view.state.selection.ranges.length !== 1) return false;
  const range = view.state.selection.main;
  if (!extend && !range.empty) return false;
  const line = view.state.doc.lineAt(range.head), next = line.number + direction;
  if (next < 1 || next > view.state.doc.lines) return false;
  // Let ordinary vertical movement traverse soft-wrapped prose first.
  const proposed = view.moveVertically(range, direction > 0);
  if (view.state.doc.lineAt(proposed.head).number === line.number) return false;
  const target = view.state.doc.line(next);
  let source: { from: number; to: number } | undefined;
  for (const decorations of view.state.facet(EditorView.decorations)) {
    if (typeof decorations === "function") continue;
    decorations.between(target.from, target.to, (from, to, decoration) => {
      if (from === target.from && to === target.to && decoration.spec.thoughtRailResourceSource) {
        source = decoration.spec.thoughtRailResourceSource;
      }
    });
  }
  if (!source) return false;
  const head = Math.min(source.to, source.from + range.head - line.from);
  view.dispatch({ selection: EditorSelection.range(extend ? range.anchor : head, head),
    scrollIntoView: true, userEvent: "select.resource" });
  return true;
};

export const resourceSourceSelectionExtensions = [resourceSourceSelection, resourceObjectExtensions, pointerTracking,
  Prec.high(keymap.of([
    { key: "ArrowUp", run: enterAdjacentResource(-1), shift: enterAdjacentResource(-1, true) },
    { key: "ArrowDown", run: enterAdjacentResource(1), shift: enterAdjacentResource(1, true) }
  ]))];
