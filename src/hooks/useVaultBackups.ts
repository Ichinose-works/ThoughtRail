import { useCallback, useEffect, useRef, useState } from "react";
import {
  createManualBackup,
  listBackups,
  openBackupDirectory,
  runRestoreDrill,
  runScheduledBackup
} from "../services/vault";
import { observeSettingChange, signalSettingChange } from "../services/settingsSync";
import { onDocumentHidden } from "../services/privatePanel";
import type { BackupRecord, RestoreDrillResult } from "../types";

interface UseVaultBackupsOptions {
  enabled: boolean;
  libraryId?: string;
}

function backupWarning(record: BackupRecord) {
  return record.missingAssets?.length ? `不完整备份：数据库已保存，${record.missingAssets.length} 项资源未备份；请展开备份记录查看详情。` : null;
}

export function useVaultBackups({ enabled, libraryId }: UseVaultBackupsOptions) {
  const recordKey = `thoughtrail.backup.records.${libraryId ?? ""}`;
  const [backups, setBackups] = useState<BackupRecord[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [creating, setCreating] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastDrill, setLastDrill] = useState<RestoreDrillResult | null>(null);
  const visibility = useRef(0);

  const refresh = useCallback(async () => {
    const generation = visibility.current;
    const records = await listBackups();
    if (generation !== visibility.current) return [];
    setBackups(records);
    return records;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    return onDocumentHidden(() => {
      const generation = ++visibility.current;
      setBackups([]); setLastDrill(null); setWarning(null); setError(null);
      void refresh().catch(reason => {
        if (generation === visibility.current) setError(String(reason));
      });
    });
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    let running = false;
    let checkedDay = -1;
    let retryAfter = 0;
    setLoading(true);
    setError(null);
    setBackups([]);
    setWarning(null);
    setLastDrill(null);
    const check = async () => {
      const now = Date.now();
      const day = Math.floor(now / 86_400_000);
      if (cancelled || running || checkedDay === day || now < retryAfter) return;
      running = true;
      const generation = visibility.current;
      try {
        const result = await runScheduledBackup();
        if (cancelled || generation !== visibility.current) return;
        setWarning(result.warning);
        const records = await listBackups();
        if (cancelled || generation !== visibility.current) return;
        setBackups(records);
        if (result.warning) retryAfter = Date.now() + 300_000;
        else checkedDay = day;
      } catch (startupError) {
        retryAfter = Date.now() + 300_000;
        if (!cancelled && generation === visibility.current) setWarning(String(startupError));
      } finally {
        running = false;
        if (!cancelled) setLoading(false);
      }
    };
    const wake = () => { void check(); };
    wake();
    const timer = window.setInterval(wake, 60_000);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [enabled, libraryId]);

  useEffect(() => {
    if (!enabled || !libraryId) return;
    let active = true;
    const stop = observeSettingChange(recordKey, () => {
      const generation = visibility.current;
      void listBackups().then(records => {
        if (!active || generation !== visibility.current) return;
        setBackups(records);
        if (records.length) setWarning(backupWarning(records[0]));
      }).catch(reason => { if (active && generation === visibility.current) setWarning(String(reason)); });
    });
    return () => { active = false; stop(); };
  }, [enabled, libraryId, recordKey]);

  const create = useCallback(async () => {
    const generation = visibility.current;
    setCreating(true);
    setError(null);
    try {
      const record = await createManualBackup();
      if (generation === visibility.current) setWarning(backupWarning(record));
      if (libraryId) signalSettingChange(recordKey);
      await refresh();
      return generation === visibility.current ? record : null;
    } catch (createError) {
      if (generation === visibility.current) setError(String(createError));
      return null;
    } finally {
      setCreating(false);
    }
  }, [refresh, libraryId, recordKey]);

  const verify = useCallback(async (backupId: string) => {
    const generation = visibility.current;
    setVerifyingId(backupId);
    setError(null);
    try {
      const result = await runRestoreDrill(backupId);
      if (generation !== visibility.current) return null;
      setLastDrill(result);
      return result;
    } catch (verifyError) {
      if (generation === visibility.current) setError(String(verifyError));
      return null;
    } finally {
      setVerifyingId(null);
    }
  }, []);

  const openDirectory = useCallback(async () => {
    setError(null);
    try {
      return await openBackupDirectory();
    } catch (openError) {
      setError(String(openError));
      return null;
    }
  }, []);

  return {
    backups,
    loading,
    creating,
    verifyingId,
    warning,
    error,
    lastDrill,
    refresh,
    create,
    verify,
    openDirectory
  };
}
