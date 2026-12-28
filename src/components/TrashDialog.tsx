import { useEffect, useState } from "react";
import { ContextActionMenu, command } from "./ContextActionMenu";
import type { ThoughtDocument } from "../types";
import { calculateTextStatistics } from "../utils/textStatistics";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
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
  const [confirming, setConfirming] = useState<Array<{id:string;title:string}> | null>(null);
  const confirmDelete = (ids: readonly string[]) => {
    const targets = [...new Set(ids)].flatMap(id => {
      const item = documents.find(document => document.id === id);
      return item ? [{id, title:displayTitle(item)}] : [];
    });
    if (targets.length) setConfirming(targets);
  };
  useEffect(() => {
    const existing = new Set(documents.map(document => document.id));
    setSelectedIds(ids => ids.filter(id => existing.has(id)));
  }, [documents]);
  const [contextMenu, setContextMenu] = useState<{ documentId: string; x: number; y: number } | null>(null);
  const busy = restoringId !== null || deletingId !== null;
  const toggleSelection = (id: string) => {
    if (!multiSelect || busy || confirming) return;
    setSelectedIds(ids => ids.includes(id) ? ids.filter(item => item !== id) : [...ids, id]);
  };
  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <section
        className="vault-dialog trash-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trash-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <h2 id="trash-dialog-title">回收站</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭回收站" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body">
          {error && <div className="trash-feedback is-error" role="alert">{error}</div>}
          <OperationNotice notice={notice} className="trash-feedback" />
          {documents.length > 0 && <div className="trash-batch-actions">
            <button type="button" aria-pressed={multiSelect} disabled={busy || !!confirming} onClick={() => {
              setMultiSelect(value => !value); setSelectedIds([]); setContextMenu(null);
            }}>{multiSelect ? "退出多选" : "多选文档"}</button>
            {multiSelect && <><label><input type="checkbox" aria-label="全选回收站文档" disabled={busy || !!confirming}
              checked={selectedIds.length === documents.length}
              onChange={event => setSelectedIds(event.target.checked ? documents.map(document => document.id) : [])} /> 全选</label>
            <span>已选 {selectedIds.length} 篇</span>
            <button type="button" disabled={busy || !!confirming || !selectedIds.length} onClick={() => confirmDelete(selectedIds)}>彻底删除所选…</button></>}
            <button type="button" className="is-danger-subtle trash-batch-actions__empty" disabled={busy || !!confirming} onClick={() => confirmDelete(documents.map(document => document.id))}>清空回收站…</button>
          </div>}
          {confirming && <div className="trash-delete-confirmation" role="alert">
            <strong>确认彻底删除 {confirming.length} 篇文档？</strong>
            <p>{confirming.slice(0, 5).map(item => item.title).join("、")}{confirming.length > 5 ? "等" : ""}</p>
            <p>正文、全部历史、标签关联和 AI 结果都会移除，不能通过普通撤销恢复。只能从删除前已有的库级备份中找回；确认后新进入回收站的文档不会被删除。</p>
            <div>
              <button type="button" disabled={busy} onClick={() => setConfirming(null)}>取消</button>
              <button type="button" className="is-danger" disabled={busy} onClick={() => {
                const ids = confirming.map(item => item.id);
                setConfirming(null); onPermanentlyDelete(ids);
              }}>确认彻底删除</button>
            </div>
          </div>}
          {documents.length === 0 ? (
            <div className="dialog-empty"><Icon name="trash" size={28} /><strong>回收站是空的</strong><span>移入回收站的文档会留在这里，随时可以恢复。</span></div>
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
                {multiSelect && <label className="trash-row__selection"><input type="checkbox" aria-label={`选择 ${displayTitle(document)}`} disabled={busy || !!confirming}
                  checked={selectedIds.includes(document.id)} onChange={() => toggleSelection(document.id)} /></label>}
                <div className="trash-row__content">
                  <strong>{displayTitle(document)}</strong>
                  <span>{calculateTextStatistics(document.body).nonWhitespaceGraphemes.toLocaleString()} 字 · <DocumentModifiedTime document={document} /></span>
                  <p>{document.body.trim() ? readable(document.body) : "（空白正文）"}</p>
                </div>
                  <div className="trash-row__actions">
                    <button
                      type="button"
                      disabled={busy || !!confirming}
                      onClick={() => onRestore(document.id)}
                    >
                      {restoringId === document.id ? "正在恢复…" : "恢复"}
                    </button>
                    <button
                      type="button"
                      className="is-danger-subtle"
                      disabled={busy || !!confirming}
                      onClick={() => confirmDelete([document.id])}
                    >
                      彻底删除…
                    </button>
                  </div>
              </article>
            ))
          )}
        </div>
        <footer className="vault-dialog__footer">不会自动清空回收站；彻底删除所选或清空均须明确确认。</footer>
      </section>
      {contextMenu && (() => {
        const document = documents.find((item) => item.id === contextMenu.documentId);
        if (!document) return null;
        return (
          <ContextActionMenu position={contextMenu} label={`${displayTitle(document)} 的回收站操作`} heading={displayTitle(document)}
            className="trash-context-menu" onClose={() => setContextMenu(null)} actions={[
              command("恢复", () => onRestore(document.id), { disabled: busy || !!confirming }),
              command("彻底删除…", () => confirmDelete([document.id]), { disabled: busy || !!confirming, danger: true })
            ]} />
        );
      })()}
    </div>
  );
}
