import type { ThoughtDocument } from "../types";

export function toggleDocumentSelection(selectedIds: string[], documentId: string): string[] {
  return selectedIds.includes(documentId)
    ? selectedIds.filter((id) => id !== documentId)
    : [...selectedIds, documentId];
}

export function selectedDocumentsInViewOrder(
  documents: ThoughtDocument[],
  selectedIds: string[]
): ThoughtDocument[] {
  if (selectedIds.length === 0) return [];
  const selected = new Set(selectedIds);
  return documents.filter((document) => selected.has(document.id));
}
