import { measuredInvoke } from "./diagnostics";
import { sourceMessage, translateMessage } from "./ipc";
export interface SyncProbeReceipt { ready: boolean; checkedAtMs: number; nextCheckMs: number; reason: string | null }
export async function probeVaultSync(observedFailureMs: number, manual: boolean): Promise<SyncProbeReceipt> {
  const receipt = await measuredInvoke<SyncProbeReceipt>("probe_vault_sync", { observedFailureMs, manual });
  return { ...receipt, reason: receipt.reason && translateMessage(receipt.reason) };
}
/** Auto recovery is restricted to transient local database failures, not conflicts or access errors. */
export function isRecoverableSyncError(error: string): boolean {
  return /locking protocol|database (?:is )?(?:locked|busy)|SQLITE_(?:BUSY|LOCKED|PROTOCOL)|数据库.*(?:忙|锁定|超时)/i.test(sourceMessage(error));
}
