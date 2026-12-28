export type EditorSearchAction = "find" | "replace";

export const EDITOR_SEARCH_EVENT = "thoughtrail:editor-search";

export interface EditorSearchRequestDetail {
  action: EditorSearchAction;
  documentId?: string;
}

export function focusedSideSearchId(target: EventTarget | null): string | undefined {
  if (!(target instanceof Element)) return;
  return target.closest<HTMLElement>("[data-search-side-id]")?.dataset.searchSideId ??
    target.closest(".side-draft-panel")?.querySelector<HTMLElement>(".cm-editor[data-editor-document-id]")?.dataset.editorDocumentId;
}

export function editorSearchActionFromKeyboardEvent(
  event: Pick<KeyboardEvent, "altKey" | "ctrlKey" | "isComposing" | "key" | "metaKey" | "shiftKey">
): EditorSearchAction | null {
  if (
    event.isComposing ||
    event.key === "Process" ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    !event.ctrlKey
  ) return null;
  const key = event.key.toLocaleLowerCase();
  if (key === "f") return "find";
  if (key === "h") return "replace";
  return null;
}

export function dispatchEditorSearchRequest(
  action: EditorSearchAction,
  target: Pick<Window, "dispatchEvent"> = window,
  documentId = typeof document === "undefined" ? undefined : focusedSideSearchId(document.activeElement)
): void {
  target.dispatchEvent(new CustomEvent<EditorSearchRequestDetail>(EDITOR_SEARCH_EVENT, {
    detail: documentId ? { action, documentId } : { action }
  }));
}

export function editorSearchRequestDetail(event: Event): EditorSearchRequestDetail | null {
  if (!(event instanceof CustomEvent)) return null;
  const detail = event.detail as Partial<EditorSearchRequestDetail> | null;
  return detail?.action === "find" || detail?.action === "replace"
    ? detail.documentId ? { action: detail.action, documentId: detail.documentId } : { action: detail.action }
    : null;
}
