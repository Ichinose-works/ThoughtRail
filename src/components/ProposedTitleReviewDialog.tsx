import { useEffect, useMemo, useRef, useState } from "react";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { displayedProposal } from "../utils/documentDisplayTitle";
import "./proposedTitleReview.css";
import { Icon } from "./Icon";
import { shownTitle } from "../utils/documentDisplayTitle";

/** Visible documents whose current proposal can still be adopted, most recently modified first. */
export function adoptableProposals(documents: readonly ThoughtDocument[]) {
  return documents.filter(doc => doc.status !== "trashed" && doc.draftVisible !== false && displayedProposal(doc, true))
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0));
}

export interface AdoptionResult { adopted: number; skipped: number }

/**
 * The stored versions of the shown documents whose body, name and proposal are still
 * what the list showed. Anything changed since then, even back to the same proposal, is skipped.
 */
export function unchangedSinceShown(shown: readonly ThoughtDocument[], stored: ReadonlyMap<string, ThoughtDocument>) {
  return shown.flatMap(doc => {
    const current = stored.get(doc.id);
    return current && current.updatedAt !== undefined && current.body === doc.body && current.title === doc.title
      && current.proposedTitle === doc.proposedTitle ? [{ documentId: doc.id, expectedUpdatedAt: current.updatedAt }] : [];
  });
}

const excerptOf = (body: string) => {
  const text = body.replace(/!\[[^\]]*\]\([^)]*\)/g, "〔图片〕").replace(/\s+/g, " ").trim();
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
};

/**
 * Lists proposed titles so the author can adopt them one by one or in bulk. Adopting
 * writes the proposal as the document's name; Ctrl+Alt+Z undoes a whole adoption.
 */
export function ProposedTitleReviewDialog({ documents, folders, showDraftTitles, onShowDraftTitles, onAdopt, onClose }: {
  documents: readonly ThoughtDocument[];
  folders: readonly ThoughtFolder[];
  showDraftTitles: boolean;
  onShowDraftTitles: (enabled: boolean) => void;
  onAdopt: (documents: ThoughtDocument[]) => Promise<AdoptionResult>;
  onClose: () => void;
}) {
  const rows = useMemo(() => adoptableProposals(documents), [documents]);
  const folderNames = useMemo(() => new Map(folders.map(folder => [folder.id, folder.name])), [folders]);
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  // Each row as the list first showed it: adoption compares against this, not the live row.
  const shownRef = useRef(new Map<string, ThoughtDocument>());
  for (const doc of rows) if (!shownRef.current.has(doc.id)) shownRef.current.set(doc.id, doc);
  const selected = rows.filter(doc => checked.has(doc.id));
  const allChecked = rows.length > 0 && selected.length === rows.length;

  useEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);
  // Adopted or outdated rows leave the list; their checks go with them.
  useEffect(() => {
    setChecked(current => {
      const present = new Set(rows.map(doc => doc.id));
      return [...current].every(id => present.has(id)) ? current : new Set([...current].filter(id => present.has(id)));
    });
  }, [rows]);

  async function adopt(targets: ThoughtDocument[]) {
    if (busy || !targets.length) return;
    setBusy(true);
    setMessage(null);
    try {
      const { adopted, skipped } = await onAdopt(targets.map(doc => shownRef.current.get(doc.id) ?? doc));
      setMessage({ text: [adopted && `已采纳 ${adopted} 个标题，关闭列表后按 Ctrl+Alt+Z 可撤销这一批`,
        skipped && `${skipped} 篇的正文或标题已变化，未采纳`].filter(Boolean).join("；") || "没有采纳任何标题" });
    } catch (error) {
      setMessage({ text: String(error).replace(/^Error:\s*/, ""), error: true });
    } finally {
      // A skipped row that stays listed now shows its current state; another try compares against that.
      for (const doc of targets) shownRef.current.delete(doc.id);
      setBusy(false);
    }
  }

  return <div className="dialog-backdrop" role="presentation" onMouseDown={() => { if (!busy) onClose(); }}>
    <section className="vault-dialog proposed-title-review" role="dialog" aria-modal="true" aria-labelledby="proposed-title-review-title"
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        if (event.key === "Escape") { event.stopPropagation(); event.preventDefault(); if (!busy) onClose(); }
      }}>
      <header className="vault-dialog__header">
        <div>
          <span className="vault-dialog__eyebrow">本机拟定 · 采纳后成为正式标题</span>
          <h2 id="proposed-title-review-title">采纳拟定标题</h2>
        </div>
        <button ref={closeRef} type="button" className="dialog-close" aria-label="关闭采纳拟定标题" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
      </header>
      <div className="vault-dialog__body">
        <label className="proposed-title-review__display">
          <input type="checkbox" checked={showDraftTitles} onChange={event => onShowDraftTitles(event.target.checked)} />
          <span>用拟定标题显示文档名<small>只改变显示，不写入正式标题</small></span>
        </label>
        {rows.length === 0
          ? <p className="proposed-title-review__empty">没有待采纳的拟定标题。</p>
          : <>
            <label className="proposed-title-review__all">
              <input type="checkbox" checked={allChecked} disabled={busy} ref={input => {
                if (input) input.indeterminate = selected.length > 0 && !allChecked;
              }} onChange={event => setChecked(event.target.checked ? new Set(rows.map(doc => doc.id)) : new Set())} />
              <span>全选（{rows.length} 篇）</span>
            </label>
            <ul className="proposed-title-review__list" aria-label="拟定标题">
              {rows.map(doc => <li key={doc.id}>
                <input type="checkbox" aria-label={`选择《${doc.proposedTitle}》`} checked={checked.has(doc.id)} disabled={busy}
                  onChange={event => setChecked(current => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(doc.id); else next.delete(doc.id);
                    return next;
                  })} />
                <div className="proposed-title-review__text">
                  <strong>{doc.proposedTitle}</strong>
                  <small>{shownTitle(doc.title)}{folderNames.get(doc.folderId) ? ` · ${folderNames.get(doc.folderId)}` : ""}</small>
                  <span>{excerptOf(doc.body)}</span>
                </div>
                <button type="button" className="secondary-dialog-action" disabled={busy}
                  aria-label={`采纳《${doc.proposedTitle}》`} onClick={() => void adopt([doc])}>采纳</button>
              </li>)}
            </ul>
          </>}
        {message && <p className="proposed-title-review__message" role={message.error ? "alert" : "status"}>{message.text}</p>}
      </div>
      <footer className="vault-dialog__footer proposed-title-review__actions">
        <button type="button" className="secondary-dialog-action" disabled={busy} onClick={onClose}>关闭</button>
        <button type="button" className="primary-dialog-action" disabled={busy || !selected.length} onClick={() => void adopt(selected)}>
          {busy ? "正在采纳…" : `采纳所选${selected.length ? `（${selected.length}）` : ""}`}
        </button>
      </footer>
    </section>
  </div>;
}
