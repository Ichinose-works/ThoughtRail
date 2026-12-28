import { useEffect, useRef, useState } from "react";
import { ResourceMaintenanceDialog } from "./ResourceMaintenanceDialog";
import { getResourcePreferences, setResourcePreferences } from "../services/fileSnapshots";


import { observeSettingChange, signalSettingChange } from "../services/settingsSync";

export function ResourceMaintenanceSettings({ libraryId }: { libraryId?: string }) {
  const key = `thoughtrail.settings.snapshot-limit.${libraryId ?? ""}`;
  const dirty = useRef(false);
  const [limit, setLimit] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let active = true;
    const read = () => void getResourcePreferences().then(value => {
      if (active && !dirty.current) setLimit(value.snapshotLimitBytes / 1048576);
    }).catch(reason => { if (active) setError(String(reason)); });
    read();
    const stop = observeSettingChange(key, read);
    return () => { active = false; stop(); };
  }, [key]);
  const save = async (value: number) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const stored = await setResourcePreferences(value * 1048576);
      dirty.current = false;
      signalSettingChange(key);
      setLimit(stored.snapshotLimitBytes / 1048576);
      setNotice("已保存；仅影响以后引用的文件，不处理已有快照。");
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return <section className="resource-maintenance" aria-label="文件资源设置">
    <div className="settings-inline-section">
      <div><strong>快照大小上限</strong><small>引用的外部文件不超过上限时在库内留一份副本，更大的只链接原路径，需要自己保管原件。粘贴的图片不受此限制。</small></div>
      <div className="resource-maintenance__limit">
        <label><input type="number" min={1} max={4096} step={1} aria-label="快照大小上限（MiB）"
          value={limit ?? ""} disabled={busy || limit === null} onChange={event => { dirty.current = true; setLimit(Number(event.target.value)); }} />MiB</label>
        <button type="button" disabled={busy || limit === null || !Number.isInteger(limit) || limit < 1 || limit > 4096}
          onClick={() => { if (limit !== null) void save(limit); }}>保存上限</button>
        <button type="button" disabled={busy || limit === null} onClick={() => void save(64)} title="恢复为 64 MiB">恢复默认</button>
      </div>
      {error && <p role="alert" className="dialog-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    <div className="settings-inline-section">
      <div><strong>资源占用与清理</strong><small>查看库内图片和文件副本占多少空间，清掉不再使用的。</small></div>
      <button type="button" onClick={() => setOpen(true)}>资源占用与清理…</button>
    </div>
    {open && <ResourceMaintenanceDialog onClose={() => setOpen(false)} />}
  </section>;
}
