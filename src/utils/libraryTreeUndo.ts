import type {
  DocumentSortMode,
  LibraryTreeItemRef,
  LibraryTreeScopeSnapshot,
  ThoughtDocument,
  ThoughtFolder,
  UndoLibraryTreeScopesInput
} from "../types";
import { orderedSidebarParentItems, type SidebarTreeMovePlan } from "./sidebarTree";

function itemKey(item: LibraryTreeItemRef): string {
  return `${item.kind}:${item.id}`;
}

function scopeSortMode(folders: ThoughtFolder[], parentId: string | null): DocumentSortMode {
  if (parentId === null) return "manual";
  return folders.find((folder) => folder.id === parentId)?.sortMode ?? "manual";
}

function captureScope(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  parentId: string | null
): LibraryTreeScopeSnapshot {
  return {
    parentId,
    sortMode: scopeSortMode(folders, parentId),
    orderedItems: orderedSidebarParentItems(folders, documents, parentId, "manual")
      .map(({ kind, id }) => ({ kind, id }))
  };
}

function uniqueParentIds(parentIds: readonly (string | null)[]): (string | null)[] {
  const result: (string | null)[] = [];
  for (const parentId of parentIds) {
    if (!result.some((candidate) => candidate === parentId)) result.push(parentId);
  }
  return result;
}

function cloneScope(scope: LibraryTreeScopeSnapshot): LibraryTreeScopeSnapshot {
  return {
    parentId: scope.parentId,
    sortMode: scope.sortMode,
    orderedItems: scope.orderedItems.map((item) => ({ ...item }))
  };
}

export function buildSidebarTreeMoveUndo(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  dragged: LibraryTreeItemRef,
  plan: SidebarTreeMovePlan
): UndoLibraryTreeScopesInput {
  const restoreScopes = uniqueParentIds([plan.sourceParentId, plan.targetParentId])
    .map((parentId) => captureScope(folders, documents, parentId));
  const expectedScopes = restoreScopes.map(cloneScope);
  const draggedKey = itemKey(dragged);

  for (const scope of expectedScopes) {
    scope.orderedItems = scope.orderedItems.filter((item) => itemKey(item) !== draggedKey);
  }
  const target = expectedScopes.find((scope) => scope.parentId === plan.targetParentId);
  if (!target) throw new Error("无法建立资料树撤销目标快照");
  target.orderedItems = plan.orderedItems.map((item) => ({ ...item }));
  target.sortMode = "manual";

  return { expectedScopes, restoreScopes };
}

export function buildDocumentMoveUndo(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  documentIds: readonly string[],
  targetFolderId: string
): UndoLibraryTreeScopesInput | null {
  const moving = [...new Set(documentIds)]
    .map((id) => documents.find((document) => document.id === id))
    .filter((document): document is ThoughtDocument =>
      Boolean(document && !document.isDraft && document.folderId !== targetFolderId)
    );
  if (moving.length === 0) return null;

  const restoreScopes = uniqueParentIds([
    ...moving.map((document) => document.folderId),
    targetFolderId
  ]).map((parentId) => captureScope(folders, documents, parentId));
  const expectedScopes = restoreScopes.map(cloneScope);
  const movingKeys = new Set(moving.map((document) => `document:${document.id}`));
  for (const scope of expectedScopes) {
    scope.orderedItems = scope.orderedItems.filter((item) => !movingKeys.has(itemKey(item)));
  }
  const target = expectedScopes.find((scope) => scope.parentId === targetFolderId);
  if (!target) throw new Error("无法建立文档移动撤销目标快照");
  target.orderedItems.push(...moving.map(({ id }) => ({ kind: "document" as const, id })));
  return { expectedScopes, restoreScopes };
}

export function buildDocumentReorderUndo(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  folderId: string,
  orderedDocumentIds: readonly string[]
): UndoLibraryTreeScopesInput {
  const restore = captureScope(folders, documents, folderId);
  const documentsById = new Map(
    restore.orderedItems
      .filter((item) => item.kind === "document")
      .map((item) => [item.id, item])
  );
  const reorderedDocuments = orderedDocumentIds
    .map((id) => documentsById.get(id))
    .filter((item): item is LibraryTreeItemRef => Boolean(item));
  let documentIndex = 0;
  const expectedItems = restore.orderedItems.map((item) =>
    item.kind === "document" ? reorderedDocuments[documentIndex++] ?? item : { ...item }
  );
  return {
    expectedScopes: [{ parentId: folderId, sortMode: "manual", orderedItems: expectedItems }],
    restoreScopes: [restore]
  };
}

export function sameLibraryTreeUndoInput(
  left: UndoLibraryTreeScopesInput,
  right: UndoLibraryTreeScopesInput
): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
