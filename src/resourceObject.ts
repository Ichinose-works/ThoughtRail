import { invertedEffects, isolateHistory } from "@codemirror/commands";
import { EditorSelection, Prec, StateEffect, StateField } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";

export type ResourceObject = { from: number; to: number; kind: "image" | "file" | "rule" };
const chooseObject = StateEffect.define<ResourceObject>({ map(target, changes) {
  const from = changes.mapPos(target.from, 1), to = changes.mapPos(target.to, -1);
  return from < to ? { ...target, from, to } : undefined;
} });
export const selectedResourceObject = StateField.define<ResourceObject | null>({
  create: () => null,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(chooseObject)) return effect.value;
    if (!value || tr.selection) return null;
    if (!tr.docChanged) return value;
    const from = tr.changes.mapPos(value.from, 1), to = tr.changes.mapPos(value.to, -1);
    return from < to && tr.startState.sliceDoc(value.from, value.to) === tr.newDoc.sliceString(from, to) &&
      tr.newSelection.main.from === from && tr.newSelection.main.to === to ? { ...value, from, to } : null;
  }
});

export function selectResourceObject(view: EditorView, target: ResourceObject) {
  if (view.composing || view.compositionStarted) return;
  view.dispatch({ selection: EditorSelection.range(target.from, target.to), effects: chooseObject.of(target),
    userEvent: "select.object" });
  view.focus();
}

export function deleteResourceObject(view: EditorView, target: ResourceObject): boolean {
  if (view.composing || view.compositionStarted || view.state.readOnly) return false;
  const doc = view.state.doc, line = doc.lineAt(target.from);
  let { from, to } = target;
  if (doc.lineAt(to).number === line.number && !doc.sliceString(line.from, from).trim() && !doc.sliceString(to, line.to).trim()) {
    from = line.from; to = line.to;
    if (to < doc.length) to++;
    else if (from > 0) from--;
  }
  view.dispatch({ changes: { from, to }, selection: EditorSelection.cursor(from),
    annotations: isolateHistory.of("full"), userEvent: "delete.resource" });
  view.focus();
  return true;
}

function deleteSelection(view: EditorView) {
  const target = view.state.field(selectedResourceObject);
  return !!target && deleteResourceObject(view, target);
}

function paint(view: EditorView, element: HTMLElement) {
  const from = Number(element.dataset.resourceObjectFrom), to = Number(element.dataset.resourceObjectTo);
  const selected = view.state.selection.ranges.some(range => range.from <= from && range.to >= to);
  element.classList.toggle("tr-resource-selected", selected);
}

export const resourceObjectExtensions = [
  selectedResourceObject, invertedEffects.of(tr => {
    const selected = tr.startState.field(selectedResourceObject);
    return selected && tr.isUserEvent("delete.resource") ? [chooseObject.of(selected)] : [];
  }), Prec.highest(keymap.of([
    { key: "Backspace", run: deleteSelection }, { key: "Delete", run: deleteSelection }
  ])), EditorView.updateListener.of(update => {
    if (update.selectionSet) {
      for (const element of update.view.contentDOM.querySelectorAll<HTMLElement>("[data-resource-object-from]")) paint(update.view, element);
    }
  })
];

export const OPEN_RESOURCE_OBJECT_MENU = "thoughtrail-resource-object-menu";
type MenuPoint = { x: number; y: number };
export interface ResourceObjectMenuRequest {
  kind: ResourceObject["kind"]; name: string; position: MenuPoint; host: Element; canDelete: boolean;
  select: () => void; remove: () => void; source: () => void; focus: () => void;
  /** Images only. Absent while the picture is unavailable. Rejects with the reason to show. */
  copy?: () => Promise<void>;
}
const names = { image: "图片", file: "文件引用", rule: "分隔线" };
export function bindResourceObject(element: HTMLElement, view: EditorView, target: ResourceObject,
  openFileMenu?: (point: MenuPoint) => void, copy?: () => Promise<void>) {
  element.dataset.resourceObjectFrom = String(target.from);
  element.dataset.resourceObjectTo = String(target.to);
  element.tabIndex = 0;
  element.setAttribute("aria-haspopup", "menu");
  element.setAttribute("aria-label", names[target.kind] + "，按 Enter 选择整个对象");
  paint(view, element);
  const anchor = () => { const rect = element.getBoundingClientRect(); return { x: rect.left + 4, y: rect.top + 4 }; };
  const open = (position: MenuPoint) => {
    if (openFileMenu) { openFileMenu(position); return; }
    const doc = view.state.doc;
    const valid = () => view.dom.isConnected && view.state.doc === doc && !view.composing && !view.compositionStarted;
    const request: ResourceObjectMenuRequest = { kind: target.kind, name: names[target.kind], position, copy,
      host: view.dom.closest(".app-shell") ?? view.dom.ownerDocument.body, canDelete: !view.state.readOnly,
      select: () => { if (valid()) selectResourceObject(view, target); },
      remove: () => { if (valid()) deleteResourceObject(view, target); },
      source: () => { if (valid()) { view.dispatch({ selection: EditorSelection.cursor(doc.lineAt(target.from).to), userEvent: "select.resource" }); view.focus(); } },
      focus: () => { if (element.isConnected) element.focus({ preventScroll: true }); } };
    view.dom.dispatchEvent(new CustomEvent(OPEN_RESOURCE_OBJECT_MENU, { bubbles: true, detail: request }));
  };
  element.addEventListener("contextmenu", event => {
    if (view.composing || view.compositionStarted) return;
    event.preventDefault(); event.stopPropagation();
    open(event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : anchor());
  });
  element.addEventListener("keydown", event => {
    if (event.target !== element || event.isComposing || view.composing || view.compositionStarted) return;
    if (event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey)) {
      event.preventDefault(); event.stopPropagation(); open(anchor());
    } else if ((event.key === "Enter" || event.key === " ") && !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey) {
      event.preventDefault(); event.stopPropagation(); selectResourceObject(view, target);
    }
  });
}
