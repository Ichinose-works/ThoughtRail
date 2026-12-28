import { EditorView } from "@codemirror/view";
import { captureEditorHistory, editorHistoryCache, type CachedEditorHistory } from "./editorHistoryCache";
import { captureEditorScrollAnchor, restoreEditorScrollAnchor, watchEditorScrollAnchor } from "./editorScrollAnchor";
import type { EditorScrollAnchor } from "../types";

export const sideEditorId = (id: string) => "side:" + id;
export function visibleDraftEditor(documentId: string) {
  const el = Array.from(document.querySelectorAll<HTMLElement>(".cm-editor[data-editor-document-id]"))
    .find(node => node.dataset.editorDocumentId === documentId);
  return el ? EditorView.findFromDOM(el) : null;
}
function scrollRoot(view: EditorView) {
  return view.dom.closest<HTMLElement>(".side-draft-content, .single-view, .flow-scroll");
}
interface ReadingPosition { top: number; anchor?: EditorScrollAnchor }
interface DraftSession { history: CachedEditorHistory; reading?: ReadingPosition }
const positions = new Map<string, ReadingPosition>();

// Only CodeMirror data already owned by this window travels with a draft.
export function captureDraftSession(id: string): DraftSession | null {
  const view = visibleDraftEditor(id);
  if (!view) return null;
  if (view.composing) throw new Error("请先完成输入法组字");
  const root = scrollRoot(view);
  return { history: captureEditorHistory(view.state, true), reading: root
    ? { top: root.scrollTop, anchor: captureEditorScrollAnchor(root,id) } : undefined };
}

export function giveDraftSession(id: string, session: ReturnType<typeof captureDraftSession>) {
  if (session) editorHistoryCache.set(id,session.history);
  else editorHistoryCache.delete(id);
  if (session?.reading) positions.set(id,session.reading);
  else positions.delete(id);
}

export function retainedDraftSession(id: string) {
  const live = captureDraftSession(id);
  if (live) return live;
  const history = editorHistoryCache.get(id);
  return history ? {history,reading:positions.get(id)} : null;
}

export function watchDraftScroll(root: HTMLElement, id: string, reveal: boolean) {
  const position = positions.get(id);
  return watchEditorScrollAnchor(root, {documentId:id, initial: position?.anchor, initialScrollTop:position?.top ?? 0,
    reveal, onChange:(top,anchor)=>positions.set(id,{top,anchor})});
}

export function restoreDraftScroll(id: string) {
  const view = visibleDraftEditor(id), root = view && scrollRoot(view);
  if (!root) return;
  const pos = positions.get(id);
  if (!pos?.anchor || !restoreEditorScrollAnchor(root,pos.anchor,id)) root.scrollTop = pos?.top ?? 0;
}

export function resetMountedDraft(id: string,text: string) {
  const view = visibleDraftEditor(id);
  view?.dom.dispatchEvent(new CustomEvent("thoughtrail:reset-editor-session",{detail:{text}}));
}
