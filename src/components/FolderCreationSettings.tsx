import { useEffect, useState } from "react";
import { getFolderCreationDefaults, setFolderCreationDefaults, type FolderCreationDefaults } from "../services/folderCreation";
import type { DocumentSortMode } from "../types";

import { observeSettingChange, signalSettingChange } from "../services/settingsSync";

export function FolderCreationSettings({ libraryId }: { libraryId?: string }) {
  const key = `thoughtrail.settings.folder-order.${libraryId ?? ""}`;
  const [value, setValue] = useState<FolderCreationDefaults | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let disposed = false;
    const read = () => void getFolderCreationDefaults().then(result => { if (!disposed) setValue(result); },
      reason => { if (!disposed) setError(String(reason)); });
    read();
    const stop = observeSettingChange(key, read);
    return () => { disposed = true; stop(); };
  }, [key]);
  async function change(field: keyof FolderCreationDefaults, sort: DocumentSortMode) {
    setBusy(true); setError(null);
    try { setValue(await setFolderCreationDefaults({ [field]: sort })); signalSettingChange(key); }
    catch (reason) { setError(`未能保存默认排序：${String(reason)}`); }
    finally { setBusy(false); }
  }
  return <section className="settings-inline-section folder-creation-settings" aria-label="新建文件夹的默认文档排序">
    <div><strong>新建文件夹的默认文档排序</strong><small>用于此库以后新建的文件夹（含自动创建的总集子文件夹），以及明确执行总集合并后的目标。不会批量修改已有文件夹或文件夹彼此顺序。</small></div>
    {value && <div className="folder-creation-settings__choices">{([
      ["ordinaryDocumentSort", "普通文件夹"], ["aggregateDocumentSort", "总集子文件夹"]
    ] as const).map(([key, label]) => <label key={key}>{label}
      <select aria-label={`${label}默认文档排序`} value={value[key]} disabled={busy}
        onChange={event => void change(key, event.target.value as DocumentSortMode)}>
        <option value="manual">手动排序</option><option value="created">创建时间：新到旧</option>
        <option value="updated">修改时间：新到旧</option><option value="title">标题排序</option>
      </select></label>)}</div>}
    {error && <span role="alert">{error}</span>}
    {!value && !error && <small>正在读取…</small>}
  </section>;
}
