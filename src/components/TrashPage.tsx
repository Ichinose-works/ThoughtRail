import { useEffect, useRef, useState } from "react";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { useEscapeKey } from "../hooks/useEscapeKey";
import type { ImageAsset, ThoughtDocument } from "../types";
import { ask } from "./AskDialog";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { Icon } from "./Icon";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { PageText } from "./PageText";

interface TrashPageProps {
  documents: ThoughtDocument[];
  imageAssets?: readonly ImageAsset[];
  /** Where a document was, and will return to. */
  folderPath: (folderId: string) => string;
  restoringId: string | null;
  deletingId: string | null;
  error: string | null;
  notice: OperationNoticeValue | null;
  onClose: () => void;
  onRestore: (documentId: string) => void;
  onPermanentlyDelete: (documentIds: string[]) => void;
}

const NO_ASSETS: readonly ImageAsset[] = [];

/** What was thrown away, read in full before it comes back or goes for good. */
export function TrashPage({ documents, imageAssets = NO_ASSETS, folderPath, restoringId, deletingId, error, notice, onClose, onRestore, onPermanentlyDelete }: TrashPageProps) {
  const displayTitle = useDocumentTitleDisplay();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // More than one is only ever chosen to be deleted together.
  const [marked, setMarked] = useState<string[]>([]);
  const root = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [origin] = useState(() => globalThis.document.activeElement);
  useEffect(() => () => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); }, [origin]);
  useEffect(() => { (list.current ?? root.current)?.focus({ preventScroll: true }); }, [documents.length === 0]);
  const shown = documents.find(item => item.id === selectedId) ?? documents[0];
  useEffect(() => { list.current?.querySelector('[data-current="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [shown?.id]);
  const chosen = documents.filter(item => marked.includes(item.id));
  const busy = restoringId !== null || deletingId !== null;
  useEscapeKey(root, () => { if (busy) return; if (chosen.length) setMarked([]); else onClose(); });
  // What is deleted is what the question named, even if the list changes underneath.
  const confirmDelete = async (targets: readonly ThoughtDocument[]) => {
    if (!targets.length) return;
    const names = targets.slice(0, 5).map(item => `《${displayTitle(item)}》`).join("");
    if (await ask({
      title: `彻底删除${targets.length === 1 ? names : ` ${targets.length} 篇文档`}？`,
      detail: `${targets.length === 1 ? "" : `${names}${targets.length > 5 ? "等" : ""}\n`}正文和历史都会删除，不能撤销。`,
      confirm: "彻底删除", danger: true
    })) { setMarked([]); onPermanentlyDelete(targets.map(item => item.id)); }
  };
  const pick = (id: string, together: boolean) => {
    if (!together) { setMarked([]); setSelectedId(id); return; }
    setMarked(current => {
      const from = current.length || !shown ? current : [shown.id];
      return from.includes(id) ? from.filter(item => item !== id) : [...from, id];
    });
    setSelectedId(id);
  };
  const move = (step: number) => {
    const next = documents[Math.min(documents.length - 1, Math.max(0, documents.findIndex(item => item.id === shown?.id) + step))];
    if (next) pick(next.id, false);
  };
  return <section ref={root} tabIndex={-1} className="history-view trash-page" role="dialog" aria-modal="true" aria-label="回收站">
    <header className="history-view__bar">
      <button type="button" className="icon-button" aria-label="关闭回收站" title="返回（Esc）" disabled={busy} onClick={onClose}><Icon name="chevronLeft" size={18} /></button>
      <strong>回收站</strong>
      <span className="toolbar-spacer" />
      <OperationNotice notice={notice} className="trash-page__notice" />
      {chosen.length > 0 && <button type="button" className="text-action is-danger" disabled={busy}
        onClick={() => void confirmDelete(chosen)}>彻底删除 {chosen.length} 篇…</button>}
      {shown && !chosen.length && <>
        <button type="button" className="text-action is-danger" disabled={busy} onClick={() => void confirmDelete([shown])}>彻底删除…</button>
        <button type="button" className="primary-dialog-action" disabled={busy} onClick={() => onRestore(shown.id)}>{restoringId ? "正在恢复…" : "恢复"}</button>
      </>}
    </header>
    {error && <div className="dialog-message is-error" role="alert">{error}</div>}
    {!shown ? <div className="history-view__empty">回收站是空的</div> : <div className="history-view__body">
      <div className="trash-page__side">
      <div className="trash-page__count"><span>{documents.length} 篇</span>
        <button type="button" className="text-action" disabled={busy} onClick={() => void confirmDelete(documents)}>清空…</button></div>
      <div ref={list} className="history-view__list" role="listbox" aria-label="回收站里的文档" aria-multiselectable="true" tabIndex={0}
        aria-activedescendant={`trash-${shown.id}`}
        onKeyDown={event => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step) { event.preventDefault(); move(step); }
          if (event.key === "Delete" && !busy) { event.preventDefault(); void confirmDelete(chosen.length ? chosen : [shown]); }
        }}>
        {documents.map(item => <div key={item.id} id={`trash-${item.id}`} role="option" data-current={item.id === shown.id}
          aria-selected={chosen.length ? marked.includes(item.id) : item.id === shown.id} className="history-view__item trash-page__item"
          title="Ctrl+单击选多篇" onClick={event => { if (!busy) pick(item.id, event.ctrlKey || event.metaKey); }}>
          <strong>{displayTitle(item)}</strong><small>{folderPath(item.folderId).split(" / ").at(-1)} · <DocumentModifiedTime document={item} /></small>
        </div>)}
      </div>
      </div>
      <div className="history-view__page" tabIndex={0} aria-label="这篇的内容">
        <article className="history-page"><p className="history-page__place">恢复后回到 {folderPath(shown.folderId).replaceAll(" / ", " › ")}</p>
          <h1>{displayTitle(shown)}</h1>
          <div className="history-page__text">{shown.body.trim() ? <PageText body={shown.body} assets={imageAssets} /> : "空白文档"}</div></article>
      </div>
    </div>}
  </section>;
}
