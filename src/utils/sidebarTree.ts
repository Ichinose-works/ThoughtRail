import type {
  DocumentSortMode,
  LibraryTreeItemRef,
  ThoughtDocument,
  ThoughtFolder
} from "../types";
import { sortDocuments } from "./sorting";

/** An open folder shows its drafts; only a long one is cut short. */
export const SIDEBAR_DOCUMENT_PREVIEW_LIMIT = 20;

/** Counts distinct visible documents through their actual ownership ancestry. */
export function recursiveSidebarDocumentCounts(
  folders: readonly { id: string; parentId: string | null }[],
  documents: readonly ThoughtDocument[],
  ownership?: ReadonlyMap<string, string>
): Map<string, number> {
  const parents = new Map(folders.map(folder => [folder.id, folder.parentId]));
  const counts = new Map(folders.map(folder => [folder.id, 0]));
  const seen = new Set<string>();
  for (const document of documents) {
    if (document.status === "trashed" || document.draftVisible === false || document.isDraft || seen.has(document.id)) continue;
    seen.add(document.id);
    let id: string | null | undefined = ownership ? ownership.get(document.id) : document.folderId;
    const visited = new Set<string>();
    while (id && parents.has(id) && !visited.has(id)) {
      visited.add(id);
      counts.set(id, (counts.get(id) ?? 0) + 1);
      id = parents.get(id);
    }
  }
  return counts;
}


export function shouldSummarizeSidebarDocuments(
  documentCount: number,
  previewLimit = SIDEBAR_DOCUMENT_PREVIEW_LIMIT
): boolean {
  return Math.max(0, Math.floor(documentCount)) > Math.max(0, Math.floor(previewLimit));
}

export function sidebarNavigationDocumentBudget(
  directChildFolderCount: number,
  totalBudget = SIDEBAR_DOCUMENT_PREVIEW_LIMIT
): number {
  return Math.max(0, Math.floor(totalBudget) - Math.max(0, Math.floor(directChildFolderCount)));
}

export interface SidebarFolderBranch {
  folder: ThoughtFolder;
  depth: number;
  children: SidebarFolderBranch[];
}

export interface SidebarDocumentSlice {
  documents: ThoughtDocument[];
  totalCount: number;
  isLimited: boolean;
  canReorder: boolean;
}

function compareFolders(left: ThoughtFolder, right: ThoughtFolder): number {
  if (left.treeRank !== undefined && right.treeRank !== undefined) {
    const byTreeRank = left.treeRank - right.treeRank;
    if (byTreeRank !== 0) return byTreeRank;
  }
  return left.rank.localeCompare(right.rank) ||
    left.name.localeCompare(right.name) ||
    left.id.localeCompare(right.id);
}

export interface SidebarParentItem extends LibraryTreeItemRef {
  parentId: string | null;
  folder?: ThoughtFolder;
  document?: ThoughtDocument;
}

export type SidebarTreeDropPlacement = "before" | "inside" | "after";

export interface SidebarTreeDropTarget extends LibraryTreeItemRef {
  parentId: string | null;
  placement: SidebarTreeDropPlacement;
}

export interface SidebarTreeMovePlan {
  sourceParentId: string | null;
  targetParentId: string | null;
  targetSortMode: DocumentSortMode;
  orderedItems: LibraryTreeItemRef[];
}

function itemLabel(item: SidebarParentItem): string {
  return item.document?.title ?? item.folder?.name ?? item.id;
}

function itemTimestamp(
  item: SidebarParentItem,
  mode: "created" | "updated"
): number {
  if (item.document) {
    return mode === "created"
      ? item.document.createdAt ?? 0
      : item.document.updatedAt ?? 0;
  }
  return mode === "created"
    ? item.folder?.createdAt ?? 0
    : item.folder?.updatedAt ?? 0;
}

function manualItemOrder(left: SidebarParentItem, right: SidebarParentItem): number {
  const leftRank = left.document?.treeRank ?? left.folder?.treeRank;
  const rightRank = right.document?.treeRank ?? right.folder?.treeRank;
  if (leftRank !== undefined && rightRank !== undefined && leftRank !== rightRank) {
    return leftRank - rightRank;
  }
  if (left.kind !== right.kind) {
    // Pre-v17 rendering placed documents before child folders. Keeping that
    // fallback prevents a transient jump while an old vault is migrated.
    return left.kind === "document" ? -1 : 1;
  }
  if (left.document && right.document) {
    return left.document.sequence - right.document.sequence || left.id.localeCompare(right.id);
  }
  if (left.folder && right.folder) return compareFolders(left.folder, right.folder);
  return left.id.localeCompare(right.id);
}

export function orderedSidebarParentItems(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  parentId: string | null,
  sortMode: DocumentSortMode = "manual"
): SidebarParentItem[] {
  const items: SidebarParentItem[] = folders
    .filter((folder) => folder.id !== "inbox" && folder.parentId === parentId)
    .map((folder) => ({
      kind: "folder" as const,
      id: folder.id,
      parentId,
      folder
    }));
  if (parentId !== null) {
    for (const document of documents) {
      if (document.folderId !== parentId) continue;
      items.push({
        kind: "document",
        id: document.id,
        parentId,
        document
      });
    }
  }

  return items.sort((left, right) => {
    if (sortMode === "created" || sortMode === "updated") {
      const byTime = itemTimestamp(right, sortMode) - itemTimestamp(left, sortMode);
      if (byTime !== 0) return byTime;
    } else if (sortMode === "title") {
      const byTitle = itemLabel(left).localeCompare(itemLabel(right), ["zh-CN", "ja-JP"], {
        numeric: true,
        sensitivity: "base"
      });
      if (byTitle !== 0) return byTitle;
    }
    return manualItemOrder(left, right);
  });
}

function itemParentId(
  item: LibraryTreeItemRef,
  folders: ThoughtFolder[],
  documents: ThoughtDocument[]
): string | null | undefined {
  if (item.kind === "folder") {
    return folders.find((folder) => folder.id === item.id)?.parentId;
  }
  return documents.find((document) => document.id === item.id)?.folderId;
}

export function planSidebarTreeMove(
  folders: ThoughtFolder[],
  documents: ThoughtDocument[],
  dragged: LibraryTreeItemRef,
  target: SidebarTreeDropTarget
): SidebarTreeMovePlan | null {
  if (dragged.kind === target.kind && dragged.id === target.id) return null;
  if (target.placement === "inside" && target.kind !== "folder") return null;
  const sourceParentId = itemParentId(dragged, folders, documents);
  if (sourceParentId === undefined) return null;
  const targetParentId = target.placement === "inside" ? target.id : target.parentId;
  if (dragged.kind === "document" && targetParentId === null) return null;
  if (dragged.kind === "folder" && targetParentId === "inbox") return null;
  if (dragged.kind === "folder" && targetParentId) {
    if (targetParentId === dragged.id) return null;
    const targetAncestry = sidebarFolderAncestry(folders, targetParentId);
    if (targetAncestry.includes(dragged.id)) return null;
  }

  const targetFolder = targetParentId
    ? folders.find((folder) => folder.id === targetParentId)
    : undefined;
  if (targetParentId !== null && !targetFolder) return null;
  const targetSortMode = targetFolder?.sortMode ?? "manual";
  const currentTargetItems = orderedSidebarParentItems(
    folders,
    documents,
    targetParentId,
    targetSortMode
  );
  const targetItems = currentTargetItems.filter(
    (item) => item.kind !== dragged.kind || item.id !== dragged.id
  );

  let insertionIndex = targetItems.length;
  if (target.placement !== "inside") {
    const targetIndex = targetItems.findIndex(
      (item) => item.kind === target.kind && item.id === target.id
    );
    if (targetIndex >= 0) {
      insertionIndex = targetIndex + (target.placement === "after" ? 1 : 0);
    } else if (target.kind === "folder" && target.id === "inbox" && targetParentId === null) {
      insertionIndex = 0;
    } else {
      return null;
    }
  }

  const orderedItems = targetItems.map(({ kind, id }) => ({ kind, id }));
  orderedItems.splice(insertionIndex, 0, { ...dragged });
  const unchanged = sourceParentId === targetParentId && orderedItems.every((item, index) => {
    const current = currentTargetItems[index];
    return current?.kind === item.kind && current.id === item.id;
  });
  if (unchanged) return null;
  return { sourceParentId, targetParentId, targetSortMode, orderedItems };
}

/**
 * Builds a defensive hierarchy for the visible library folders. The internal
 * inbox is deliberately omitted: its documents are rendered at the root.
 * Orphans and cyclic folders remain reachable as root entries.
 */
export function buildSidebarFolderTree(folders: ThoughtFolder[]): SidebarFolderBranch[] {
  const visibleFolders = folders.filter((folder) => folder.id !== "inbox");
  const folderById = new Map(visibleFolders.map((folder) => [folder.id, folder]));
  const childrenByParent = new Map<string | null, ThoughtFolder[]>();

  for (const folder of visibleFolders) {
    const parentId = folder.parentId && folderById.has(folder.parentId)
      ? folder.parentId
      : null;
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.push(folder);
    childrenByParent.set(parentId, siblings);
  }
  for (const siblings of childrenByParent.values()) siblings.sort(compareFolders);

  const visited = new Set<string>();
  const visiting = new Set<string>();
  function createBranch(folder: ThoughtFolder, depth: number): SidebarFolderBranch | null {
    if (visited.has(folder.id) || visiting.has(folder.id)) return null;
    visiting.add(folder.id);
    const children = (childrenByParent.get(folder.id) ?? [])
      .map((child) => createBranch(child, depth + 1))
      .filter((child): child is SidebarFolderBranch => child !== null);
    visiting.delete(folder.id);
    visited.add(folder.id);
    return { folder, depth, children };
  }

  const roots = (childrenByParent.get(null) ?? [])
    .map((folder) => createBranch(folder, 0))
    .filter((branch): branch is SidebarFolderBranch => branch !== null);

  // A cycle has no natural root. Keep every affected folder visible instead of
  // silently losing it from the sidebar.
  for (const folder of [...visibleFolders].sort(compareFolders)) {
    if (visited.has(folder.id)) continue;
    const branch = createBranch(folder, 0);
    if (branch) roots.push(branch);
  }
  return roots;
}

export function sidebarFolderAncestry(
  folders: ThoughtFolder[],
  folderId: string
): string[] {
  const folderById = new Map(folders.map((folder) => [folder.id, folder]));
  const ancestry: string[] = [];
  const visited = new Set<string>();
  let current = folderById.get(folderId);
  while (current && current.id !== "inbox" && !visited.has(current.id)) {
    visited.add(current.id);
    ancestry.unshift(current.id);
    current = current.parentId ? folderById.get(current.parentId) : undefined;
  }
  return ancestry;
}

/**
 * Limits a collapsed folder using its complete current order. The active document is added
 * when needed so the current location never disappears from the tree. A
 * limited slice is intentionally not reorderable because hidden members make
 * the resulting order ambiguous.
 */
export function sliceSidebarDocuments(
  documents: ThoughtDocument[],
  options: {
    expanded: boolean;
    sortMode: DocumentSortMode;
    activeDocumentId?: string | null;
    limit?: number;
    preserveInputOrder?: boolean;
  }
): SidebarDocumentSlice {
  const limit = Math.max(0, options.limit ?? SIDEBAR_DOCUMENT_PREVIEW_LIMIT);
  const fullOrder = options.preserveInputOrder
    ? [...documents]
    : sortDocuments(documents, options.sortMode);
  if (options.expanded || fullOrder.length <= limit) {
    return {
      documents: fullOrder,
      totalCount: fullOrder.length,
      isLimited: false,
      canReorder: !options.preserveInputOrder
    };
  }

  const preview = fullOrder.filter((document, index) => index < limit || document.id === options.activeDocumentId);
  return {
    documents: preview,
    totalCount: fullOrder.length,
    isLimited: true,
    canReorder: false
  };
}
