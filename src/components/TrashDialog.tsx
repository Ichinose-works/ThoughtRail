import { useEffect, useRef, useState } from "react";
import { ask } from "./AskDialog";
import { ContextActionMenu, command } from "./ContextActionMenu";
import type { ThoughtDocument } from "../types";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { Icon } from "./Icon";
import { readable } from "./SearchOccurrences";

interface TrashDialogProps {
  documents: ThoughtDocument[];
  restoringId: string | null;
  deletingId: string | null;
  error: string | null;
  notice: OperationNoticeValue | null;
  onClose: () => void;
  onRestore: (documentId: string) => void;
  onPermanentlyDelete: (documentIds: string[]) => void;
}

export function TrashDialog({
  documents,
  restoringId,
  deletingId,
  error,
  notice,
  onClose,
  onRestore,
  onPermanentlyDelete
}: TrashDialogProps) {
  const displayTitle = useDocumentTitleDisplay();
  const [multiSelect, setMultiSelect] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const root = useRef<HTMLElement>(null);
  useEffect(() => { root.current?.focus({ preventScroll: true }); }, []);
  // What is deleted is what the question named, even if the list changes underneath.
  const confirmDelete = async (ids: readonly string[]) => {
    const targets = documents.filter(item => ids.includes(item.id));
    if (!targets.length) return;
    const names = targets.slice(0, 5).map(item => `《${displayTitle(item)}》`).join("");
    if (await ask({
      title: `彻底删除${targets.length === 1 ? names : ` ${targets.length} 篇文档`}？`,
      detail: `${targets.length === 1 ? "" : `${names}${targets.length > 5 ? "等" : ""}\n`}正文和历史都会删除，不能撤销。`,
      confirm: "彻底删除", danger: true
    })) onPermanentlyDelete(targets.map(item => item.id));
  };
  useEffect(() => {
    const existing = new Set(documents.map(document => document.id));
    setSelectedIds(ids => ids.filter(id => existing.has(id)));
  }, [documents]);
  const [contextMenu, setContextMenu] = useState<{ documentId: string; x: number; y: number } | null>(null);
  const busy = restoringId !== null || deletingId !== null;
  const toggleSelection = (id: string) => {
    if (!multiSelect || busy) return;
    setSelectedIds(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]);
  };
  useEscapeKey(root, () => { if (!busy) onClose(); });
  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <section
        ref={root}
        tabIndex={-1}
        className="vault-dialog trash-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trash-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <h2 id="trash-dialog-title">回收站</h2>
          {documents.length > 0 && <div className="trash-tools">
            {multiSelect && <>
              <label><input type="checkbox" aria-label="全选回收站文档" disabled={busy}
                checked={selectedIds.length === documents.length}
                onChange={event => setSelectedIds(event.target.checked ? documents.map(document => document.id) : [])} /> 全选</label>
              <button type="button" className="is-danger" disabled={busy || !selectedIds.length} onClick={() => void confirmDelete(selectedIds)}>
                彻底删除{selectedIds.length > 0 && ` ${selectedIds.length} 篇`}…</button>
            </>}
            <button type="button" aria-pressed={multiSelect} disabled={busy} onClick={() => {
              setMultiSelect(value => !value); setSelectedIds([]); setContextMenu(null);
            }}>{multiSelect ? "完成" : "选择"}</button>
            {!multiSelect && <button type="button" className="is-danger" disabled={busy}
              onClick={() => void confirmDelete(documents.map(document => document.id))}>清空…</button>}
          </div>}
          <button type="button" className="dialog-close" aria-label="关闭回收站" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body">
          {error && <div className="trash-feedback is-error" role="alert">{error}</div>}
          <OperationNotice notice={notice} className="trash-feedback" />
          {documents.length === 0 ? (
            <div className="dialog-empty"><Icon name="trash" size={28} /><span>回收站是空的</span></div>
          ) : (
            documents.map((document) => (
              <article
                className={`trash-row${multiSelect ? " is-selectable" : ""}${selectedIds.includes(document.id) ? " is-selected" : ""}`}
                key={document.id}
                tabIndex={multiSelect ? 0 : undefined}
                aria-label={`${displayTitle(document)}${selectedIds.includes(document.id) ? "，已选择" : ""}`}
                onClick={event => {
                  if ((event.target as Element).closest("button, a, input, label, [role=menu]")) return;
                  toggleSelection(document.id);
                }}
                onKeyDown={event => {
                  if (event.target === event.currentTarget && [" ", "Enter"].includes(event.key)) {
                    event.preventDefault(); toggleSelection(document.id);
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  setContextMenu({ documentId: document.id, x: event.clientX, y: event.clientY });
                }}
              >
                {multiSelect && <label className="trash-row__selection"><input type="checkbox" aria-label={`选择 ${displayTitle(document)}`} disabled={busy}
                  checked={selectedIds.includes(document.id)} onChange={() => toggleSelection(document.id)} /></label>}
                <div className="trash-row__content">
                  <strong>{displayTitle(document)}</strong>
                  <p>{document.body.trim() ? readable(document.body) : "空白"}</p>
                </div>
                <DocumentModifiedTime document={document} />
                <div className="trash-row__actions">
                  <button type="button" className="is-danger" aria-label={`彻底删除 ${displayTitle(document)}`} title="彻底删除"
                    disabled={busy} onClick={() => void confirmDelete([document.id])}><Icon name="trash" size={16} /></button>
                  <button type="button" disabled={busy} onClick={() => onRestore(document.id)}>
                    {restoringId === document.id ? "正在恢复…" : "恢复"}</button>
                </div>
              </article>
            ))
          )}
        </div>
      </section>
      {contextMenu && (() => {
        const document = documents.find((item) => item.id === contextMenu.documentId);
        if (!document) return null;
        return (
          <ContextActionMenu position={contextMenu} label={`${displayTitle(document)} 的回收站操作`} heading={displayTitle(document)}
            className="trash-context-menu" onClose={() => setContextMenu(null)} actions={[
              command("恢复", () => onRestore(document.id), { disabled: busy }),
              command("彻底删除…", () => void confirmDelete([document.id]), { disabled: busy, danger: true })
            ]} />
        );
      })()}
    </div>
  );
}
