import { useEffect, useMemo, useRef, useState } from "react";
import type { AggregateFolder, DocumentSortMode } from "../types";
import { getFolderCreationDefaults } from "../services/folderCreation";
import type { MergeAggregateInput } from "../services/aggregateMerge";
import { SIDEBAR_FOLDER_SORT_OPTIONS } from "./UnifiedSidebar";
import { Icon } from "./Icon";

export function AggregateMergeDialog({folders, initialId, onClose, onMerge}: {
  folders: AggregateFolder[]; initialId: string; onClose: () => void;
  onMerge: (input: MergeAggregateInput) => Promise<void>;
}) {
  const [selected, setSelected] = useState([initialId]);
  const [sortMode, setSortMode] = useState<DocumentSortMode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Freeze the review's folder versions; a cross-window change is rejected by
  // the transaction instead of silently changing the confirmed target.
  const [snapshot] = useState(folders);
  const parents = useMemo(() => new Set(snapshot.map(folder => folder.parentId)), [snapshot]);
  const chosen = snapshot.filter(folder => selected.includes(folder.id)).sort((a,b) => a.createdAt-b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const target = chosen[0];
  const nested = chosen.some(folder => parents.has(folder.id));
  useEffect(() => {
    let disposed = false;
    closeRef.current?.focus();
    void getFolderCreationDefaults().then(value => { if (!disposed) setSortMode(value.aggregateDocumentSort); },
      reason => { if (!disposed) setError(`无法读取默认排序：${String(reason)}`); });
    return () => { disposed = true; };
  }, []);
  async function merge() {
    if (submitting.current || !target || chosen.length < 2 || nested || !sortMode) return;
    submitting.current = true; setBusy(true); setError(null);
    try {
      await onMerge({folders:chosen.map(({id,updatedAt})=>({id,updatedAt})),targetId:target.id,sortMode});
      onClose();
    } catch (reason) { setError(String(reason).replace(/^Error:\s*/, "")); }
    finally { submitting.current=false;setBusy(false); }
  }
  return <div className="dialog-backdrop" role="presentation" onMouseDown={() => {if (!busy) onClose();}}>
    <section className="vault-dialog aggregate-merge-dialog" role="dialog" aria-modal="true" aria-labelledby="aggregate-merge-title"
      onMouseDown={event=>event.stopPropagation()} onKeyDown={event=>{
        if (event.key === "Escape") {event.stopPropagation();event.preventDefault();if (!busy) onClose();}
      }}>
      <header className="vault-dialog__header"><h2 id="aggregate-merge-title">合并总集子文件夹</h2>
        <button ref={closeRef} type="button" className="dialog-close" aria-label="关闭合并窗口" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button></header>
      <div className="vault-dialog__body">
        <p>勾选至少两个文件夹；文档归入所选项中最早创建的文件夹，其他所选文件夹移除。正文及普通想法库归属保持。</p>
        <div className="aggregate-merge-options">{snapshot.map(folder=><label key={folder.id}>
          <input type="checkbox" checked={selected.includes(folder.id)} disabled={busy} onChange={event=>setSelected(ids=>event.target.checked?[...ids,folder.id]:ids.filter(id=>id!==folder.id))}/>
          <span>{folder.name}{parents.has(folder.id) && <small>含嵌套子文件夹，不能参与合并</small>}</span>
        </label>)}</div>
        {nested && <p role="alert">参与项（包括目标）不能包含嵌套子文件夹，请取消勾选这些项。</p>}
        <p>合并目标：<strong>{chosen.length >= 2 ? target?.name : "至少选择两个文件夹"}</strong></p>
        <p>目标文档排序：{sortMode ? SIDEBAR_FOLDER_SORT_OPTIONS.find(option=>option.value===sortMode)?.label : "正在读取…"}{(sortMode === "created" || sortMode === "updated") && "：新到旧"}</p>
        <small>应用本库当前的新建总集子文件夹默认排序。合并可通过资料树撤销；后续归属或结构变化时会检查冲突。</small>
        {error && <p role="alert">{error}</p>}
      </div>
      <footer className="vault-dialog__footer aggregate-merge-actions"><button type="button" className="secondary-dialog-action" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="primary-dialog-action" disabled={busy || chosen.length<2 || nested || !sortMode} onClick={()=>void merge()}>{busy?"正在合并…":"确认合并"}</button></footer>
    </section>
  </div>;
}
