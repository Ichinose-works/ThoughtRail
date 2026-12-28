import { measuredInvoke } from "./diagnostics";
import type { LibraryTreeItemRef, LibraryTreeScopeSnapshot, RecreateFolderSnapshot } from "../types";

export interface FolderActionInput {
  action: "complete" | "collect" | "create";
  name?: string;
  parentId?: string | null;
  documentId?: string;
  expectedFolderId?: string;
  nearItem?: LibraryTreeItemRef;
  after?: boolean;
}
interface FolderActionState {
  folder: (RecreateFolderSnapshot & { rank: string; updatedAt: number }) | null;
  scopes: LibraryTreeScopeSnapshot[];
}
export interface FolderActionUndo { expected: FolderActionState; restore: FolderActionState }
export interface FolderActionReceipt { folderId: string; undo: FolderActionUndo | null }
export const performVaultFolderAction = (input: FolderActionInput) =>
  measuredInvoke<FolderActionReceipt>("perform_folder_action", { input });
export const undoVaultFolderAction = (input: FolderActionUndo) =>
  measuredInvoke<FolderActionUndo>("undo_folder_action", { input });
