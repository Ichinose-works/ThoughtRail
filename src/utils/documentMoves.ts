import type {
  AggregateSnapshot, DocumentMoveSpace, DocumentSortMode, LibraryTreeItemRef,
  MoveDocumentsInput, ThoughtDocument, ThoughtFolder
} from "../types";
import { orderedAggregateParentItems } from "./aggregate";
import { orderedSidebarParentItems, type SidebarTreeDropTarget } from "./sidebarTree";

export function documentIdsForDrag(id: string, selectedIds: readonly string[]): string[] {
  return selectedIds.includes(id) ? [...new Set(selectedIds)] : [id];
}

export interface DocumentMoveContext {
  space: DocumentMoveSpace;
  folders: ThoughtFolder[];
  documents: ThoughtDocument[];
  aggregate: AggregateSnapshot | null;
}

/** Captures real ownership independently of the view that displayed an alias. */
export function prepareDocumentMove(
  context: DocumentMoveContext, ids: readonly string[], targetFolderId: string
): MoveDocumentsInput {
  const { space, folders, documents, aggregate } = context;
  const targetFolders = space === "library" ? folders : aggregate?.folders ?? [];
  if (!targetFolders.some(folder => folder.id === targetFolderId)) {
    throw new Error("目标文件夹已不存在，请重新选择移动目标。");
  }
  const documentMap = new Map(documents.map(document => [document.id, document]));
  const memberships = new Map(aggregate?.memberships.map(member => [member.documentId, member.folderId]));
  const order: string[] = [], visited = new Set<string>();
  const visit = (parentId: string | null) => {
    const key = parentId ?? "__root__";
    if (visited.has(key)) return;
    visited.add(key);
    const items = space === "library"
      ? orderedSidebarParentItems(folders, documents, parentId, folders.find(folder => folder.id === parentId)?.sortMode ?? "manual")
      : orderedAggregateParentItems(aggregate!, documents, parentId);
    for (const item of items) {
      if (item.kind === "folder") visit(item.id); else order.push(item.id);
    }
  };
  if (space === "library") visit("inbox");
  visit(null);
  for (const folder of targetFolders) visit(folder.id);
  const positions = new Map(order.map((id, index) => [id, index]));
  return {
    space, targetFolderId,
    documents: [...new Set(ids)].sort((a,b) => (positions.get(a) ?? Infinity) - (positions.get(b) ?? Infinity)).map(id => {
      const document = documentMap.get(id);
      if (!document || document.status === "trashed" || document.isDraft) {
        throw new Error("选中的文档已不存在或尚未保存，本次移动未执行。");
      }
      const expectedParentId = space === "library" ? document.folderId : memberships.get(id);
      if (!expectedParentId) throw new Error("选中的文档不在总集中，请先设置总集归属。");
      return { id, expectedParentId };
    })
  };
}

export function planDocumentDrop(
  context: DocumentMoveContext, ids: readonly string[], target: SidebarTreeDropTarget,
  displayedOrder: readonly string[] = []
): { input: MoveDocumentsInput; targetSortMode: DocumentSortMode } | null {
  const selected = new Set(ids);
  if (!selected.size || (target.kind === "document" && selected.has(target.id))) return null;
  const targetFolderId = target.placement === "inside" && target.kind === "folder"
    ? target.id : target.parentId;
  if (!targetFolderId || (target.placement === "inside" && target.kind !== "folder")) return null;
  const input = prepareDocumentMove(context, ids, targetFolderId);
  const activeDocuments = context.documents.filter(document => !document.isDraft && document.draftVisible !== false && document.status !== "trashed");
  const folders = context.space === "library" ? context.folders : context.aggregate!.folders;
  const itemsFor = (parentId: string | null): LibraryTreeItemRef[] => context.space === "library"
    ? orderedSidebarParentItems(context.folders, activeDocuments, parentId,
        context.folders.find(folder => folder.id === parentId)?.sortMode ?? "manual")
    : orderedAggregateParentItems(context.aggregate!, activeDocuments, parentId);
  // Keep the displayed tree order within the group, regardless of selection-click order.
  const group: LibraryTreeItemRef[] = [];
  const visited = new Set<string>();
  const visit = (parentId: string | null) => {
    const key = parentId ?? "__root__";
    if (visited.has(key)) return;
    visited.add(key);
    for (const item of itemsFor(parentId)) {
      if (item.kind === "folder") visit(item.id);
      else if (selected.has(item.id)) group.push({ kind: "document", id: item.id });
    }
  };
  if (context.space === "library") visit("inbox");
  visit(null);
  for (const folder of folders) visit(folder.id);
  if (group.length !== selected.size) throw new Error("文档归属已变化，请刷新后重试移动。");
  // Navigation summaries use recent order. Keep their captured relative order,
  // while selected documents outside that view retain their full-tree slots.
  const displayedGroup = [...new Set(displayedOrder)].filter(id => selected.has(id));
  const displayedSet = new Set(displayedGroup);
  let nextDisplayed = 0;
  for (let index = 0; index < group.length; index++) {
    if (displayedSet.has(group[index].id)) group[index] = { kind: "document", id: displayedGroup[nextDisplayed++] };
  }
  input.documents.sort((a, b) => group.findIndex(item => item.id === a.id) - group.findIndex(item => item.id === b.id));
  const targetSortMode = folders.find(folder => folder.id === targetFolderId)?.sortMode ?? "manual";
  if (target.placement === "inside") {
    if (input.documents.every(document => document.expectedParentId === targetFolderId)) return null;
    // Folder drops are ownership moves. The backend prepends to the saved manual
    // sequence without replacing that sequence with the visible automatic order.
    return { input, targetSortMode };
  }
  const before = itemsFor(targetFolderId).map(({ kind, id }) => ({ kind, id }));
  const after = before.filter(item => item.kind !== "document" || !selected.has(item.id));
  const index = after.findIndex(item => item.kind === target.kind && item.id === target.id);
  if (index < 0) throw new Error("拖放目标已变化，请重新拖动。");
  after.splice(index + (target.placement === "after" ? 1 : 0), 0, ...group);
  if (JSON.stringify(before) === JSON.stringify(after)) return null;
  input.orderedItems = after;
  return { input, targetSortMode };
}

/** Only the currently focused editing surface supplies shortcut targets. */
export function documentMoveShortcutTargets(
  target: Element | null, activeDocumentId: string | null, selectedIds: readonly string[]
): string[] {
  if (!target || target.closest("[role=dialog], input, textarea, select")) return [];
  if (target.closest(".cm-editor")) {
    const cardId = target.closest<HTMLElement>("[data-reorder-document-id]")?.dataset.reorderDocumentId;
    return cardId || activeDocumentId ? [cardId ?? activeDocumentId!] : [];
  }
  if (target.closest(".sidebar") && !target.closest("[contenteditable=true]")) {
    return [...new Set(selectedIds)];
  }
  return [];
}
