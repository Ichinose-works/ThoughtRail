import { measuredInvoke } from "./diagnostics";
export interface SyncProbeReceipt { ready: boolean; checkedAtMs: number; nextCheckMs: number; reason: string | null }
export function probeVaultSync(observedFailureMs: number, manual: boolean): Promise<SyncProbeReceipt> {
  return measuredInvoke("probe_vault_sync", { observedFailureMs, manual });
}
/** Auto recovery is restricted to transient local database failures, not conflicts or access errors. */
export function isRecoverableSyncError(error: string): boolean {
  return /locking protocol|database (?:is )?(?:locked|busy)|SQLITE_(?:BUSY|LOCKED|PROTOCOL)|数据库.*(?:忙|锁定|超时)/i.test(error);
}
