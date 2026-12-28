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
    <h3>文件快照</h3>
    <p>外部文件超过阈值时仅链接原路径，不复制内容；图片粘贴不受此限制。路径引用的原件需要另外保管，备份不会携带原件。</p>
    <div className="backup-dialog__actions">
      <label>快照大小上限（MiB） <input type="number" min={1} max={4096} step={1}
        value={limit ?? ""} disabled={busy || limit === null} onChange={event => { dirty.current = true; setLimit(Number(event.target.value)); }} /></label>
      <button disabled={busy || limit === null || !Number.isInteger(limit) || limit < 1 || limit > 4096}
        onClick={() => { if (limit !== null) void save(limit); }}>保存阈值</button>
      <button disabled={busy || limit === null} onClick={() => void save(64)}>恢复默认（64 MiB）</button>
    </div>
    {error && <p role="alert" className="dialog-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    <button className="secondary-dialog-action" onClick={() => setOpen(true)}>资源占用与清理…</button>
    {open && <ResourceMaintenanceDialog onClose={() => setOpen(false)} />}
  </section>;
}
