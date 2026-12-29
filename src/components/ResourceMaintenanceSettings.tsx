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
      setNotice("已保存，用于以后引用的文件");
    } catch (reason) { setError(String(reason)); }
    finally { setBusy(false); }
  };
  return <section className="resource-maintenance" aria-label="文件资源设置">
    <div className="settings-inline-section">
      <div><strong>引用文件时留副本的上限</strong><small>更大的文件只记录路径，原件要自己保管。</small></div>
      <div className="resource-maintenance__limit">
        <label><input type="number" min={1} max={4096} step={1} aria-label="快照大小上限（MiB）"
          value={limit ?? ""} disabled={busy || limit === null} onChange={event => { dirty.current = true; setLimit(Number(event.target.value)); }}
          onBlur={() => { if (dirty.current && limit !== null) { if (Number.isInteger(limit) && limit >= 1 && limit <= 4096) void save(limit); else setError("填写 1 到 4096 之间的整数"); } }}
          onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />MiB</label>
        <button type="button" disabled={busy || limit === null || limit === 64} onClick={() => void save(64)} title="恢复为 64 MiB">恢复默认</button>
      </div>
      {error && <p role="alert" className="dialog-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </div>
    <div className="settings-inline-section">
      <div><strong>图片与文件占用</strong></div>
      <button type="button" onClick={() => setOpen(true)}>查看与清理…</button>
    </div>
    {open && <ResourceMaintenanceDialog onClose={() => setOpen(false)} />}
  </section>;
}
