import { measuredInvoke as invoke } from "./diagnostics";

// One serial channel per WebView; remounts cannot send an older lease set last.
let sequence = 0;
const sequenceKey = "thoughtrail.window.documentLeaseSequence";
function nextSequence(): number {
  // A named layout reloads the same native WebView and therefore retains its lease counter.
  try {
    const previous = Number(sessionStorage.getItem(sequenceKey));
    sequence = Math.max(sequence, Number.isSafeInteger(previous) ? previous : 0) + 1;
    sessionStorage.setItem(sequenceKey, String(sequence));
  } catch { sequence = Math.max(sequence + 1, Date.now()); }
  return sequence;
}
let tail: Promise<unknown> = Promise.resolve();
function ordered<T>(operation: () => Promise<T>): Promise<T> {
  const next = tail.catch(() => undefined).then(operation);
  tail = next;
  return next;
}
export function registerWindowDocuments(documentIds: string[], temporaryPreviewIds: string[] = []): Promise<void> {
  const input = { documentIds, sequence: nextSequence(), ...(temporaryPreviewIds.length ? { temporaryPreviewIds } : {}) };
  return ordered(() => invoke("register_open_documents", { input }));
}
export function replaceWindowDocument(documentId: string, documentIds: string[], discard: boolean, temporaryPreviewIds: string[] = []): Promise<{ deletedIds: string[]; warnings: string[] }> {
  const input = { documentIds, sequence: nextSequence(), closingDocumentId: documentId, discard,
    ...(temporaryPreviewIds.length ? { temporaryPreviewIds } : {}) };
  return ordered(() => invoke("register_open_documents", { input }));
}
export function stageDocumentWindowClose(discard: boolean): Promise<void> {
  return ordered(() => invoke("stage_document_window_close", { discard }));
}
export function cancelDocumentWindowClose(): Promise<void> {
  return ordered(() => invoke("cancel_document_window_close"));
}
export function closeDocumentTab(documentId: string, discard: boolean, onlyEmptyDraft = false): Promise<{ deletedIds: string[]; warnings: string[] }> {
  return ordered(() => invoke("close_document_tab", { documentId, discard, ...(onlyEmptyDraft ? { onlyEmptyDraft } : {}) }));
}
