import { EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

type RecentClick = { x: number; y: number; at: number; from: number; doc: EditorView["state"]["doc"]; open?: () => void };
const clicks = new WeakMap<EditorView, { recent: RecentClick | null; doubleAt: number }>();
const handled = new WeakSet<Event>();
const controls = "button, a, input, select, [data-image-tools]";

/** Keep selection/dragging, controls and IME separate from a plain resource click. */
export function bindResourceSourceClick(element: HTMLElement, view: EditorView, from: number, open?: () => void) {
  element.dataset.resourceSourceFrom = String(from);
  let clicksForView = clicks.get(view);
  if (!clicksForView) {
    clicksForView = { recent: null, doubleAt: 0 };
    clicks.set(view, clicksForView);
    const state = clicksForView;
    let secondDown: { x: number; y: number; pointerId: number } | null = null;
    view.dom.addEventListener("pointerdown", event => {
      secondDown = event.button === 0 ? { x: event.clientX, y: event.clientY, pointerId: event.pointerId } : null;
    }, true);
    // Revealing the source can replace/move the widget before click #2. Follow
    // the physical gesture at the editor so that double-click still opens it.
    view.dom.addEventListener("pointerup", event => {
      const previous = state.recent;
      const start = secondDown; secondDown = null;
      const resource = (event.target as Element).closest<HTMLElement>("[data-resource-source-from]");
      if (!start || start.pointerId !== event.pointerId || Math.hypot(event.clientX-start.x,event.clientY-start.y)>4 ||
          !previous?.open || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
          previous.doc !== view.state.doc || (resource && Number(resource.dataset.resourceSourceFrom) !== previous.from) ||
          view.composing || view.compositionStarted || (event.target as Element).closest(controls) ||
          performance.now() - previous.at > 500 || Math.hypot(event.clientX-previous.x,event.clientY-previous.y)>4) return;
      state.recent = null; state.doubleAt = performance.now(); handled.add(event); event.preventDefault(); previous.open();
    }, true);
  }
  const state = clicksForView;
  let origin: { x: number; y: number; pointerId: number } | null = null;
  element.addEventListener("pointerdown", event => {
    origin = event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey &&
      !(event.target as Element).closest(controls)
      ? { x: event.clientX, y: event.clientY, pointerId: event.pointerId } : null;
  });
  element.addEventListener("pointerup", event => {
    const start = origin; origin = null;
    if (handled.has(event) || !start || start.pointerId !== event.pointerId || event.button !== 0 || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4 ||
        view.composing || view.compositionStarted || !view.dom.isConnected) return;
    event.preventDefault();
    state.recent = { x:event.clientX,y:event.clientY,at:performance.now(),from,doc:view.state.doc,open };
    view.dispatch({ selection: EditorSelection.cursor(view.state.doc.lineAt(from).to), scrollIntoView: true, userEvent: "select.resource" });
    view.focus();
  });
  element.addEventListener("pointercancel", () => { origin = null; });
  if (open) element.addEventListener("dblclick", event => {
    if ((event.target as Element).closest(controls)) return;
    event.preventDefault(); event.stopPropagation();
    if (performance.now() - state.doubleAt > 150) open();
  });
}
