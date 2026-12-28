import { useMemo, useState } from "react";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { documentFolderPath } from "../utils/documentCreation";
import { documentDisplayTitle } from "../utils/documentDisplayTitle";
import "./quickDocumentTools.css";
import { Icon } from "./Icon";

export function PairSidebarRow({ documents, showDraftTitles, onFocus, onDissolve }: {
  documents: ThoughtDocument[]; showDraftTitles?: boolean;
  onFocus: (id: string) => void; onDissolve: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  if (documents.length !== 2) return null;
  const title = documents.map(doc => documentDisplayTitle(doc, showDraftTitles)).join(" ＋ ");
  return <div className="pair-sidebar-row">
    <button type="button" aria-expanded={expanded} aria-label={`临时组合：${title}`}
      title={title} onClick={() => setExpanded(value => !value)}>
      <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} /><span>{title}</span>
    </button>
    {expanded && <div className="pair-sidebar-row__members">
      {documents.map(doc => <button type="button" key={doc.id} onClick={() => onFocus(doc.id)}>
        {documentDisplayTitle(doc, showDraftTitles)}
      </button>)}
      <button type="button" className="pair-sidebar-row__dissolve" onClick={onDissolve}>解散组合</button>
    </div>}
  </div>;
}

export function QuickPairPicker({ documents, folders, showDraftTitles, initialIds, busy, onSubmit, onClose }: {
  documents: ThoughtDocument[]; folders: ThoughtFolder[]; showDraftTitles?: boolean;
  initialIds: string[]; busy: boolean; onSubmit: (ids: string[]) => void; onClose: () => void;
}) {
  const [ids, setIds] = useState(initialIds);
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(80);
  const entries = useMemo(() => {
    const paths = new Map(folders.map(folder => [folder.id, documentFolderPath("", folder.id, folders)]));
    return documents.map(doc => ({ id: doc.id, title: documentDisplayTitle(doc, showDraftTitles),
      folder: paths.get(doc.folderId) || "未整理" }));
  }, [documents, folders, showDraftTitles]);
  const selected = ids.flatMap(id => entries.find(entry => entry.id === id) ?? []);
  const selection = selected.map(entry => entry.id);
  const needle = query.trim().toLocaleLowerCase();
  const matches = entries.filter(entry => !needle || `${entry.title} ${entry.folder}`.toLocaleLowerCase().includes(needle));
  const toggle = (id: string) => setIds(selection.includes(id) ? selection.filter(value => value !== id) :
    selection.length < 2 ? [...selection, id] : selection);
  return <div className="dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <section className="vault-dialog quick-pair-picker" role="dialog" aria-modal="true" aria-labelledby="quick-pair-picker-title"
      onKeyDown={event => { if (event.key === "Escape" && !busy) { event.stopPropagation(); onClose(); } }}>
      <header className="vault-dialog__header">
        <h2 id="quick-pair-picker-title">临时拼接两篇</h2>
        <button type="button" className="dialog-close" aria-label="关闭拼接选择" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
      </header>
      <div className="quick-pair-picker__body">
        <input type="search" autoFocus aria-label="查找要拼接的文档" placeholder="搜索文档标题或文件夹"
          value={query} onChange={event => { setQuery(event.target.value); setLimit(80); }} />
        <div className="quick-pair-picker__selected" aria-label="拼接顺序">
          {selected.length === 0 ? <span>按编辑顺序选择两篇文档</span> : selected.map((entry, index) =>
            <button type="button" key={entry.id} onClick={() => toggle(entry.id)} title={`移除${entry.title}`}>
              {index + 1} · {entry.title} ×
            </button>)}
        </div>
        <div className="quick-pair-picker__list">
          {matches.slice(0, limit).map(entry => <label key={entry.id}>
            <input type="checkbox" checked={selection.includes(entry.id)}
              disabled={busy || selection.length === 2 && !selection.includes(entry.id)} onChange={() => toggle(entry.id)} />
            <span>{entry.title}<small>{entry.folder}</small></span>
          </label>)}
          {matches.length === 0 && <p>没有匹配的文档</p>}
          {matches.length > limit && <button type="button" onClick={() => setLimit(limit + 80)}>显示更多文档</button>}
        </div>
      </div>
      <footer className="vault-dialog__actions">
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        <button type="button" className="primary-action" disabled={busy || selection.length !== 2}
          onClick={() => onSubmit(selection)}>拼接编辑</button>
      </footer>
    </section>
  </div>;
}
