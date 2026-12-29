import type { DocumentViewState, ThoughtDocument } from "../types";

export function orderedDocumentTabIds(
  previewId: string | null, pinnedIds: readonly string[], availableIds: ReadonlyMap<string, unknown>
): string[] {
  return [...new Set([...(previewId && !pinnedIds.includes(previewId) ? [previewId] : []), ...pinnedIds])]
    .filter(id => availableIds.has(id));
}

/** The tab that takes over when this one goes: the next one, or the last one left. */
export const neighbourTab = (tabs: readonly string[], id: string) => {
  const index = tabs.indexOf(id);
  return tabs[index + 1] ?? tabs[index - 1] ?? null;
};

export function pinDocumentAtStart(pinnedIds: string[], documentId: string): string[] {
  return pinnedIds.includes(documentId) ? pinnedIds : [documentId, ...pinnedIds];
}

// Creation replies can arrive out of order. Only order those new tabs relative
// to one another; opening an existing fixed tab never moves it.
export function appendCreatedDocument(
  pinnedIds: string[], documentId: string, creationRequests: ReadonlyMap<string, number>
): string[] {
  if (pinnedIds.includes(documentId)) return pinnedIds;
  const request = creationRequests.get(documentId) ?? Infinity;
  const index = pinnedIds.findIndex(id => (creationRequests.get(id) ?? -1) > request);
  return index < 0 ? [...pinnedIds, documentId]
    : [...pinnedIds.slice(0, index), documentId, ...pinnedIds.slice(index)];
}

export function chooseInitialWindowDocumentId(
  requestedDocumentId: string | null | undefined,
  visibleDocumentIds: readonly string[]
): string | null {
  if (requestedDocumentId && visibleDocumentIds.includes(requestedDocumentId)) {
    return requestedDocumentId;
  }
  return visibleDocumentIds[0] ?? null;
}

export function shouldInitializeWindowSelection(options: {
  loading: boolean;
  selectionAlreadyApplied: boolean;
  activeDocumentId: string | null;
  documentCount: number;
}): boolean {
  return !options.loading &&
    !options.selectionAlreadyApplied &&
    options.activeDocumentId === null &&
    options.documentCount > 0;
}

export function initializeWindowDocumentViewStates(
  documents: readonly ThoughtDocument[],
  current: ReadonlyMap<string, DocumentViewState>
): Map<string, DocumentViewState> {
  const next = new Map<string, DocumentViewState>();
  for (const document of documents) {
    next.set(document.id, current.get(document.id) ?? { ...document.viewState });
  }
  return next;
}

export function applyWindowDocumentViewState(
  document: ThoughtDocument,
  states: ReadonlyMap<string, DocumentViewState>
): ThoughtDocument {
  const viewState = states.get(document.id);
  return viewState ? { ...document, viewState } : document;
}

export function documentSelectionForPolish(document: ThoughtDocument): {
  selectionStart: number;
  selectionEnd: number;
  originalText: string;
} {
  const bodyLength = document.body.length;
  const anchor = Math.max(0, Math.min(bodyLength, document.viewState.anchor));
  const head = Math.max(0, Math.min(bodyLength, document.viewState.head));
  const hasSelection = anchor !== head;
  const selectionStart = hasSelection ? Math.min(anchor, head) : 0;
  const selectionEnd = hasSelection ? Math.max(anchor, head) : bodyLength;
  return {
    selectionStart,
    selectionEnd,
    originalText: document.body.slice(selectionStart, selectionEnd)
  };
}

export function updateWindowDocumentViewState(
  current: ReadonlyMap<string, DocumentViewState>,
  document: ThoughtDocument,
  patch: Partial<Pick<DocumentViewState, "anchor" | "head" | "scrollTop" | "scrollAnchor">>,
  updatedAt = Date.now()
): Map<string, DocumentViewState> {
  const previous = current.get(document.id) ?? document.viewState;
  if (current instanceof Map && current.has(document.id) && Object.entries(patch).every(([key, value]) => {
    const oldValue = previous[key as keyof DocumentViewState];
    if (key !== "scrollAnchor") return Object.is(value, oldValue);
    const nextAnchor = value as DocumentViewState["scrollAnchor"];
    const oldAnchor = previous.scrollAnchor;
    return nextAnchor === oldAnchor || (!!nextAnchor && !!oldAnchor &&
      nextAnchor.position === oldAnchor.position && nextAnchor.offset === oldAnchor.offset &&
      nextAnchor.image === oldAnchor.image && nextAnchor.imageRatio === oldAnchor.imageRatio);
  })) return current;
  const next = new Map(current);
  next.set(document.id, {
    ...previous,
    ...patch,
    documentId: document.id,
    updatedAt
  });
  return next;
}

export function remapWindowDocumentViewState(
  current: ReadonlyMap<string, DocumentViewState>,
  previousId: string,
  nextId: string
): Map<string, DocumentViewState> {
  const previous = current.get(previousId);
  if (!previous) return new Map(current);
  const next = new Map(current);
  next.delete(previousId);
  next.set(nextId, { ...previous, documentId: nextId });
  return next;
}
