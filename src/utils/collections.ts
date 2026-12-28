import type { SavedCollection, ThoughtDocument } from "../types";
import { sortDocuments } from "./sorting";

export const COLLECTION_VIEW_PREFIX = "collection:";

export function collectionViewId(collectionId: string): string {
  return `${COLLECTION_VIEW_PREFIX}${collectionId}`;
}

export function collectionIdFromViewId(viewId: string): string | null {
  return viewId.startsWith(COLLECTION_VIEW_PREFIX)
    ? viewId.slice(COLLECTION_VIEW_PREFIX.length) || null
    : null;
}

export function filterDocumentsForCollection(
  documents: readonly ThoughtDocument[],
  collection: SavedCollection
): ThoughtDocument[] {
  if (!collection.sourceAvailable || !collection.sourceId) return [];
  if (collection.sourceKind === "folder") {
    return documents.filter((document) => document.folderId === collection.sourceId);
  }
  const sourceTag = collection.sourceLabel.toLocaleLowerCase();
  return documents.filter((document) =>
    document.tags.some((tag) => tag.toLocaleLowerCase() === sourceTag)
  );
}

export function orderDocumentsForCollection(
  documents: readonly ThoughtDocument[],
  collection: SavedCollection
): ThoughtDocument[] {
  const members = filterDocumentsForCollection(documents, collection);
  if (collection.sortMode !== "manual") {
    return sortDocuments(members, collection.sortMode);
  }
  const rankById = new Map(
    collection.orderedDocumentIds.map((documentId, rank) => [documentId, rank])
  );
  return [...members].sort((left, right) => {
    const leftRank = rankById.get(left.id);
    const rightRank = rankById.get(right.id);
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return left.sequence - right.sequence || left.id.localeCompare(right.id);
  });
}
