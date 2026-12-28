import { EditorView } from "@codemirror/view";

/** Only body-owned blank surfaces opt in. Descendant controls stay native. */
export function focusBodyBlankArea(event: {
  target: EventTarget | null; currentTarget: HTMLElement; button: number;
  clientX: number; clientY: number; ctrlKey: boolean; altKey: boolean;
  metaKey: boolean; shiftKey: boolean; preventDefault(): void;
}): boolean {
  const target = event.target;
  if (event.button !== 0 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
      !(target instanceof HTMLElement) || !target.matches(
        ".single-view, .single-document, .flow-card, .markdown-editor, .cm-editor, .cm-scroller"
      )) return false;
  const bounds = target.getBoundingClientRect();
  if ((target.offsetWidth > target.clientWidth && event.clientX >= bounds.left + target.clientLeft + target.clientWidth) ||
      (target.offsetHeight > target.clientHeight && event.clientY >= bounds.top + target.clientTop + target.clientHeight)) return false;
  const editor = event.currentTarget.querySelector<HTMLElement>(".cm-editor");
  if (!editor) return false;
  const view = EditorView.findFromDOM(editor);
  if (!view) return false;
  const content = view.contentDOM.getBoundingClientRect();
  if (event.clientY < content.top) return false;
  const position = event.clientY >= content.bottom
    ? view.state.doc.length
    : view.posAtCoords({ x: Math.max(content.left, Math.min(content.right - 1, event.clientX)), y: event.clientY }) ?? view.state.doc.length;
  event.preventDefault();
  view.dispatch({ selection: { anchor: position }, userEvent: "select.pointer" });
  view.focus();
  return true;
}
