import type {
  AggregateFolder,
  AggregateSnapshot,
  DocumentSortMode,
  LibraryTreeItemRef,
  ThoughtDocument
} from "../types";
import type { SidebarTreeDropTarget, SidebarTreeMovePlan } from "./sidebarTree";
import { sortDocuments } from "./sorting";

export const AGGREGATE_ROOT_VIEW_ID = "aggregate-root";
export const AGGREGATE_FOLDER_VIEW_PREFIX = "aggregate:";

export interface AggregateFolderBranch {
  folder: AggregateFolder;
  depth: number;
  children: AggregateFolderBranch[];
}

export function aggregateFolderViewId(folderId: string): string {
  return `${AGGREGATE_FOLDER_VIEW_PREFIX}${folderId}`;
}

export function aggregateFolderIdFromViewId(viewId: string): string | null {
  return viewId.startsWith(AGGREGATE_FOLDER_VIEW_PREFIX)
    ? viewId.slice(AGGREGATE_FOLDER_VIEW_PREFIX.length) || null
    : null;
}

export function isAggregateViewId(viewId: string): boolean {
  return viewId === AGGREGATE_ROOT_VIEW_ID || aggregateFolderIdFromViewId(viewId) !== null;
}

export function buildAggregateFolderTree(
  folders: readonly AggregateFolder[]
): AggregateFolderBranch[] {
  const childrenByParent = new Map<string | null, AggregateFolder[]>();
  const folderIds = new Set(folders.map(({ id }) => id));
  for (const folder of folders) {
    const parentId = folder.parentId && folderIds.has(folder.parentId)
      ? folder.parentId
      : null;
    const children = childrenByParent.get(parentId) ?? [];
    children.push(folder);
    childrenByParent.set(parentId, children);
  }
  for (const children of childrenByParent.values()) {
    children.sort((left, right) =>
      left.treeRank - right.treeRank ||
      left.name.localeCompare(right.name) ||
      left.id.localeCompare(right.id)
    );
  }
  const visited = new Set<string>();
  const visiting = new Set<string>();
  const build = (folder: AggregateFolder, depth: number): AggregateFolderBranch | null => {
    if (visited.has(folder.id) || visiting.has(folder.id)) return null;
    visiting.add(folder.id);
    const children = (childrenByParent.get(folder.id) ?? [])
      .map((child) => build(child, depth + 1))
      .filter((child): child is AggregateFolderBranch => child !== null);
    visiting.delete(folder.id);
    visited.add(folder.id);
    return { folder, depth, children };
  };
  const roots = (childrenByParent.get(null) ?? [])
    .map((folder) => build(folder, 0))
    .filter((branch): branch is AggregateFolderBranch => branch !== null);
  for (const folder of [...folders].sort((left, right) =>
    left.treeRank - right.treeRank || left.name.localeCompare(right.name) || left.id.localeCompare(right.id)
  )) {
    if (visited.has(folder.id)) continue;
    const branch = build(folder, 0);
    if (branch) roots.push(branch);
  }
  return roots;
}

export function flattenAggregateFolderTree(
  branches: readonly AggregateFolderBranch[]
): AggregateFolder[] {
  const result: AggregateFolder[] = [];
  const append = (branch: AggregateFolderBranch) => {
    result.push(branch.folder);
    branch.children.forEach(append);
  };
  branches.forEach(append);
  return result;
}

export function aggregateSortModeForView(
  snapshot: AggregateSnapshot,
  viewId: string
): DocumentSortMode {
  if (viewId === AGGREGATE_ROOT_VIEW_ID) return snapshot.settings.rootSortMode;
  const folderId = aggregateFolderIdFromViewId(viewId);
  return snapshot.folders.find(({ id }) => id === folderId)?.sortMode ?? "manual";
}

export function aggregateDocumentsForView(
  documents: readonly ThoughtDocument[],
  snapshot: AggregateSnapshot,
  viewId: string
): ThoughtDocument[] {
  const documentById = new Map(documents.map((document) => [document.id, document]));
  const folderId = aggregateFolderIdFromViewId(viewId);
  const memberships = folderId
    ? snapshot.memberships.filter((membership) => membership.folderId === folderId)
    : viewId === AGGREGATE_ROOT_VIEW_ID
      ? snapshot.memberships
      : [];
  const sortMode = aggregateSortModeForView(snapshot, viewId);
  const membershipRank = new Map(
    memberships.map((membership) => [membership.documentId, membership.treeRank])
  );
  const membershipByDocumentId = new Map(
    memberships.map((membership) => [membership.documentId, membership])
  );
  const folderRank = new Map(
    flattenAggregateFolderTree(buildAggregateFolderTree(snapshot.folders))
      .map((folder, index) => [folder.id, index])
  );
  const visible = memberships
    .map((membership) => documentById.get(membership.documentId))
    .filter((document): document is ThoughtDocument => Boolean(document));
  if (sortMode !== "manual") return sortDocuments(visible, sortMode);
  return [...visible].sort((left, right) => {
    const leftMembership = membershipByDocumentId.get(left.id);
    const rightMembership = membershipByDocumentId.get(right.id);
    if (viewId === AGGREGATE_ROOT_VIEW_ID) {
      const folderDifference =
        (folderRank.get(leftMembership?.folderId ?? "") ?? Number.MAX_SAFE_INTEGER) -
        (folderRank.get(rightMembership?.folderId ?? "") ?? Number.MAX_SAFE_INTEGER);
      if (folderDifference !== 0) return folderDifference;
    }
    return (
      (membershipRank.get(left.id) ?? Number.MAX_SAFE_INTEGER) -
        (membershipRank.get(right.id) ?? Number.MAX_SAFE_INTEGER) ||
      left.id.localeCompare(right.id)
    );
  });
}

export function aggregateFolderDocumentIds(
  snapshot: AggregateSnapshot,
  folderId: string
): string[] {
  return snapshot.memberships
    .filter((membership) => membership.folderId === folderId)
    .sort((left, right) =>
      left.treeRank - right.treeRank || left.documentId.localeCompare(right.documentId)
    )
    .map(({ documentId }) => documentId);
}

export function orderedAggregateParentItems(
  snapshot: AggregateSnapshot,
  documents: readonly ThoughtDocument[],
  parentId: string | null
): LibraryTreeItemRef[] {
  const childFolders = snapshot.folders
    .filter((folder) => folder.parentId === parentId)
    .sort((left, right) =>
      left.treeRank - right.treeRank || left.name.localeCompare(right.name) || left.id.localeCompare(right.id)
    );
  if (parentId === null) {
    return childFolders.map(({ id }) => ({ kind: "folder", id }));
  }

  const memberships = snapshot.memberships.filter(({ folderId }) => folderId === parentId);
  const visibleDocumentIds = new Set(documents.map(({ id }) => id));
  const visibleMemberships = memberships.filter(({ documentId }) =>
    visibleDocumentIds.has(documentId)
  );
  const membershipRank = new Map(
    visibleMemberships.map(({ documentId, treeRank }) => [documentId, treeRank])
  );
  const sortedDocuments = aggregateDocumentsForView(
    documents,
    snapshot,
    aggregateFolderViewId(parentId)
  );
  const documentSlots = visibleMemberships
    .map(({ treeRank }) => treeRank)
    .sort((left, right) => left - right);
  const items = [
    ...childFolders.map((folder) => ({
      kind: "folder" as const,
      id: folder.id,
      rank: folder.treeRank
    })),
    ...sortedDocuments.map((document, index) => ({
      kind: "document" as const,
      id: document.id,
      rank: documentSlots[index] ?? membershipRank.get(document.id) ?? Number.MAX_SAFE_INTEGER
    }))
  ];
  return items
    .sort((left, right) => left.rank - right.rank || left.id.localeCompare(right.id))
    .map(({ kind, id }) => ({ kind, id }));
}

function aggregateFolderAncestry(
  folders: readonly AggregateFolder[],
  folderId: string
): string[] {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const ancestry: string[] = [];
  const visited = new Set<string>();
  let currentId: string | null = folderId;
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    ancestry.push(currentId);
    currentId = folderById.get(currentId)?.parentId ?? null;
  }
  return ancestry;
}

export function planAggregateTreeMove(
  snapshot: AggregateSnapshot,
  documents: readonly ThoughtDocument[],
  dragged: LibraryTreeItemRef,
  target: SidebarTreeDropTarget
): SidebarTreeMovePlan | null {
  if (dragged.kind === target.kind && dragged.id === target.id) return null;
  if (target.placement === "inside" && target.kind !== "folder") return null;
  const sourceParentId = dragged.kind === "document"
    ? snapshot.memberships.find(({ documentId }) => documentId === dragged.id)?.folderId
    : snapshot.folders.find(({ id }) => id === dragged.id)?.parentId;
  if (sourceParentId === undefined) return null;
  const targetParentId = target.placement === "inside"
    ? target.id === AGGREGATE_ROOT_VIEW_ID ? null : target.id
    : target.parentId;
  if (dragged.kind === "document" && targetParentId === null) return null;
  if (dragged.kind === "folder" && targetParentId) {
    if (targetParentId === dragged.id) return null;
    if (aggregateFolderAncestry(snapshot.folders, targetParentId).includes(dragged.id)) {
      return null;
    }
  }

  const targetExists = targetParentId === null || snapshot.folders.some(({ id }) => id === targetParentId);
  if (!targetExists) return null;
  const currentTargetItems = orderedAggregateParentItems(snapshot, documents, targetParentId);
  const targetItems = currentTargetItems.filter(
    (item) => item.kind !== dragged.kind || item.id !== dragged.id
  );
  let insertionIndex = targetItems.length;
  if (target.placement !== "inside") {
    const targetIndex = targetItems.findIndex(
      (item) => item.kind === target.kind && item.id === target.id
    );
    if (targetIndex < 0) return null;
    insertionIndex = targetIndex + (target.placement === "after" ? 1 : 0);
  }
  const orderedItems = [...targetItems];
  orderedItems.splice(insertionIndex, 0, { ...dragged });
  const unchanged = sourceParentId === targetParentId && orderedItems.every((item, index) => {
    const current = currentTargetItems[index];
    return current?.kind === item.kind && current.id === item.id;
  });
  if (unchanged) return null;
  return {
    sourceParentId,
    targetParentId,
    targetSortMode: targetParentId === null
      ? snapshot.settings.rootSortMode
      : snapshot.folders.find(({ id }) => id === targetParentId)?.sortMode ?? "manual",
    orderedItems
  };
}
