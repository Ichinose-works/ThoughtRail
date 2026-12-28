import { measuredInvoke as invoke } from "./diagnostics";
import type { AggregateFolder, AggregateMembership, DocumentSortMode } from "../types";

export interface MergeAggregateInput {
  folders: Array<{id: string; updatedAt: number}>;
  targetId: string;
  sortMode: DocumentSortMode;
}
interface MergeScope {
  folders: AggregateFolder[];
  memberships: AggregateMembership[];
  imports: Array<{id: string; folderId: string}>;
  activeFolderId: string | null;
}
export interface UndoAggregateMergeInput { folderIds: string[]; expected: MergeScope; restore: MergeScope }
export interface MergeAggregateReceipt { targetId: string; undo: UndoAggregateMergeInput }
export const mergeVaultAggregateFolders = (input: MergeAggregateInput) => invoke<MergeAggregateReceipt>("merge_aggregate_folders", {input});
export const undoVaultAggregateMerge = (input: UndoAggregateMergeInput) => invoke<UndoAggregateMergeInput>("undo_aggregate_merge", {input});
