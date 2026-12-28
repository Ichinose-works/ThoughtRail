import type {
  CheckedTrashDocumentVersion,
  RecreateFolderSnapshot,
  RedoCreatedFolderInput,
  ThoughtDocument,
  ThoughtFolder,
  UndoCreatedFolderInput,
  UndoDocumentTitleInput,
  UndoFolderRenameInput,
  UndoLibraryTreeScopesInput,
  UndoDocumentMoveInput
} from "../types";
import { shortcutMatchesEvent } from "./shortcutPreferences";
import type { UndoAggregateMergeInput } from "../services/aggregateMerge";
import type { FolderActionUndo } from "../services/folderActions";

interface SidebarUndoKeyEvent {
  code: string;
  key: string;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
}

interface SidebarUndoTarget {
  tagName: string;
  isContentEditable?: boolean;
  closest: (selector: string) => unknown;
}

export function shouldHandleSidebarUndo(
  event: SidebarUndoKeyEvent,
  target: SidebarUndoTarget | null
): boolean {
  if (!target?.closest(".sidebar")) return false;
  if (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  ) return false;
  return shortcutMatchesEvent("Ctrl+Z", event);
}

export function shouldHandleSidebarRedo(
  event: SidebarUndoKeyEvent,
  target: SidebarUndoTarget | null,
  shortcuts: readonly string[]
): boolean {
  if (!target?.closest(".sidebar")) return false;
  if (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  ) return false;
  return shortcuts.some((shortcut) => shortcutMatchesEvent(shortcut, event));
}

export type SidebarHistoryEntry =
  | { id: string; kind: "organization"; label: string; undoId: string }
  | { id: string; kind: "folderAction"; label: string; input: FolderActionUndo }
  | { id: string; kind: "aggregateMerge"; label: string; input: UndoAggregateMergeInput }
  | { id: string; kind: "tree"; label: string; input: UndoLibraryTreeScopesInput }
  | { id: string; kind: "documentMove"; label: string; input: UndoDocumentMoveInput; notice?: string }
  | { id: string; kind: "folderRename"; label: string; input: UndoFolderRenameInput }
  | { id: string; kind: "folderTitles"; label: string; changes: UndoDocumentTitleInput[] }
  | { id: string; kind: "documentTitle"; label: string; input: UndoDocumentTitleInput }
  | {
      id: string;
      kind: "createdFolder";
      label: string;
      input: UndoCreatedFolderInput;
      folder: RecreateFolderSnapshot;
    }
  | { id: string; kind: "recreateFolder"; label: string; input: RedoCreatedFolderInput }
  | {
      id: string;
      kind: "trash";
      label: string;
      direction: "restore" | "retrash";
      versions: CheckedTrashDocumentVersion[];
      previousActiveDocumentId: string | null;
    };

export function reverseLibraryTreeUndoInput(
  input: UndoLibraryTreeScopesInput
): UndoLibraryTreeScopesInput {
  return {
    expectedScopes: input.restoreScopes.map((scope) => ({
      ...scope,
      orderedItems: scope.orderedItems.map((item) => ({ ...item }))
    })),
    restoreScopes: input.expectedScopes.map((scope) => ({
      ...scope,
      orderedItems: scope.orderedItems.map((item) => ({ ...item }))
    }))
  };
}

export function inverseFolderRenameInput(
  input: UndoFolderRenameInput,
  restored: ThoughtFolder
): UndoFolderRenameInput {
  if (restored.updatedAt === undefined) throw new Error("文件夹版本缺失，无法建立重做记录");
  return {
    folderId: restored.id,
    expectedName: restored.name,
    expectedParentId: restored.parentId,
    expectedUpdatedAt: restored.updatedAt,
    restoreName: input.expectedName
  };
}

export function inverseDocumentTitleInput(
  input: UndoDocumentTitleInput,
  restored: ThoughtDocument
): UndoDocumentTitleInput {
  if (restored.updatedAt === undefined) throw new Error("文档版本缺失，无法建立标题重做记录");
  return {
    documentId: restored.id,
    expectedTitle: restored.title,
    expectedTitleOrigin: restored.titleOrigin ?? "temporary",
    expectedTitleLocked: restored.titleLocked ?? false,
    expectedUpdatedAt: restored.updatedAt,
    restoreTitle: input.expectedTitle,
    restoreTitleOrigin: input.expectedTitleOrigin,
    restoreTitleLocked: input.expectedTitleLocked
  };
}

export function recreateFolderSnapshot(folder: ThoughtFolder): RecreateFolderSnapshot {
  if (folder.treeRank === undefined || folder.createdAt === undefined) {
    throw new Error("文件夹位置或创建时间缺失，无法建立重做记录");
  }
  return {
    id: folder.id,
    name: folder.name,
    parentId: folder.parentId,
    sortMode: folder.sortMode,
    treeRank: folder.treeRank,
    createdAt: folder.createdAt
  };
}

export function undoCreatedFolderInput(folder: ThoughtFolder): UndoCreatedFolderInput {
  if (folder.updatedAt === undefined) throw new Error("文件夹版本缺失，无法建立撤销记录");
  return {
    folderId: folder.id,
    expectedName: folder.name,
    expectedParentId: folder.parentId,
    expectedUpdatedAt: folder.updatedAt
  };
}

export function checkedDocumentVersions(
  documents: readonly ThoughtDocument[]
): CheckedTrashDocumentVersion[] {
  return documents.map((document) => {
    if (document.updatedAt === undefined) {
      throw new Error(`文档“${document.title}”缺少版本，无法建立资料树历史`);
    }
    return { documentId: document.id, expectedUpdatedAt: document.updatedAt };
  });
}
