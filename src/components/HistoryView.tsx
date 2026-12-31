import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { OrganizationRevisionEntry, RevisionEntry, TitleRevisionEntry } from "../types";
import { buildHistoryRestoreDiff, type HistoryRestoreDiff } from "../utils/historyRestore";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { Icon } from "./Icon";
import { documentTypeLabel, UNCATEGORIZED } from "../utils/documentTypes";
import { dateLocale } from "../i18n/language";
import { shownTitle } from "../utils/documentDisplayTitle";

export interface HistoryItem {
  id: string;
  at: number;
  label: string;
  /** Why the version was kept, when it was not just a periodic snapshot. */
  reason?: string;
  title?: string;
}

const day = new Intl.DateTimeFormat(dateLocale, { month: "long", day: "numeric" });
const clock = new Intl.DateTimeFormat(dateLocale, { hour: "2-digit", minute: "2-digit", hour12: false });

function dayName(at: number, now = Date.now()): string {
  const start = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  const year = new Date(at).getFullYear(), date = day.format(at);
  return days === 0 ? "今天" : days === 1 ? "昨天" : year === new Date(now).getFullYear() ? date : `${year} 年 ${date}`;
}

export function versionTime(at: number): string { return `${dayName(at)} ${clock.format(at)}`; }

/** Which way versions are being read, kept while the app is open. */
let plainByChoice = true;

/** Reads an old version in place of the text: versions on the left, the page they produce on the right. */
export function HistoryView({ items, selectedId, onSelect, onClose, onRestore, modal = false, loading = false, busy = false, error, diff, unchanged = false, name, restoreLabel = "恢复这一版", plainLabel = "当时全文", children }: {
  items: readonly HistoryItem[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  onClose: () => void;
  onRestore: () => void;
  /** The version stands in for the whole workspace, so its shortcuts pause. */
  modal?: boolean;
  loading?: boolean;
  busy?: boolean;
  error?: ReactNode;
  diff?: HistoryRestoreDiff | null;
  unchanged?: boolean;
  /** Whose history this is, and what restoring brings back. */
  name?: string;
  restoreLabel?: string;
  /** What the page shows without the comparison. Only a version of the text can show the text of its time. */
  plainLabel?: string;
  children?: ReactNode;
}) {
  const [plain, setPlain] = useState(plainByChoice);
  const show = (next: boolean) => { plainByChoice = next; setPlain(next); };
  const list = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const origin = useRef<Element | null>(null);
  useEffect(() => {
    origin.current = document.activeElement;
    return () => { if (origin.current instanceof HTMLElement && origin.current.isConnected) origin.current.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => { list.current?.focus({ preventScroll: true }); }, [items.length === 0]);
  useEffect(() => {
    list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);
  // A change far down a long text would otherwise look like no change at all.
  useEffect(() => {
    const page = root.current?.querySelector<HTMLElement>(".history-view__page");
    if (!page) return;
    const change = page.querySelector(".history-page__text :is(del, ins)");
    page.scrollTop = 0;
    if (change && change.getBoundingClientRect().bottom > page.getBoundingClientRect().bottom) change.scrollIntoView?.({ block: "center" });
  }, [selectedId, diff]);
  const move = (step: number) => {
    const next = items[Math.min(items.length - 1, Math.max(0, items.findIndex(item => item.id === selectedId) + step))];
    if (next) onSelect(next.id);
  };
  useEscapeKey(root, () => { if (!busy) onClose(); });
  return <section ref={root} className="history-view" role="dialog" aria-modal={modal || undefined} aria-label="历史">
    <header className="history-view__bar">
      <button type="button" className="icon-button" aria-label="返回正文" title="返回正文（Esc）" disabled={busy} onClick={onClose}><Icon name="chevronLeft" size={18} /></button>
      <strong>{name ? `${name} · 历史` : "历史"}</strong>
      <span className="toolbar-spacer" />
      {selectedId && !unchanged && <div className="view-switch" role="group" aria-label="显示方式">
        <button type="button" className={plain ? "is-active" : ""} aria-pressed={plain} onClick={() => show(true)}>{plainLabel}</button>
        <button type="button" className={plain ? "" : "is-active"} aria-pressed={!plain} title="恢复这一版时，红色会删去，绿色会找回" onClick={() => show(false)}>与现在对比</button>
      </div>}
      {selectedId && !unchanged && diff && diff.changeCount > 0 && <span className="history-view__counts" title="恢复这一版会带来的变化">
        {diff.deletedCharacterCount > 0 && <del>删去 {diff.deletedCharacterCount.toLocaleString()} 字</del>}
        {diff.insertedCharacterCount > 0 && <ins>找回 {diff.insertedCharacterCount.toLocaleString()} 字</ins>}</span>}
      {selectedId && (unchanged ? <span className="history-view__same">与当前相同</span>
        : <button type="button" className="primary-dialog-action" disabled={busy || loading} onClick={onRestore}>{busy ? "正在恢复…" : restoreLabel}</button>)}
    </header>
    {error && <div className="dialog-message is-error" role="alert">{error}</div>}
    {items.length === 0 ? <div className="history-view__empty">{loading ? "正在读取…" : !error && "还没有历史版本"}</div> : <div className="history-view__body">
      <div ref={list} className="history-view__list" role="listbox" aria-label="版本" tabIndex={0}
        aria-activedescendant={selectedId ? `history-${selectedId}` : undefined}
        onKeyDown={event => {
          const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (step) { event.preventDefault(); move(step); }
        }}>
        {items.map((item, index) => {
          const name = dayName(item.at);
          return <div key={item.id} role="presentation">
            {(index === 0 || name !== dayName(items[index - 1].at)) && <h3>{name}</h3>}
            <div id={`history-${item.id}`} role="option" aria-selected={item.id === selectedId} className="history-view__item"
              title={item.title} onClick={() => { if (!busy) onSelect(item.id); }}>
              <time>{clock.format(item.at)}</time><span>{item.label}</span>
              {item.reason && <small>{item.reason}</small>}
            </div>
          </div>;
        })}
      </div>
      <div className={`history-view__page${plain ? " is-plain" : ""}`} tabIndex={0} aria-label="这个版本的内容">{children}</div>
    </div>}
  </section>;
}

/** The page as it would read after restoring: red leaves, green returns. */
export function HistoryPage({ title, currentTitle, changes = [], diff }: {
  title: string; currentTitle: string; changes?: readonly string[]; diff: HistoryRestoreDiff;
}) {
  return <article className="history-page">
    <h1>{title === currentTitle ? title : <><del>{currentTitle}</del> <ins>{title}</ins></>}</h1>
    {changes.length > 0 && <p className="history-page__changes">{changes.join("；")}</p>}
    <div className="history-page__text" aria-label="恢复差异">
      {diff.parts.map((part, index) => part.kind === "delete" ? <del key={index}>{part.text}</del>
        : part.kind === "insert" ? <ins key={index}>{part.text}</ins> : <span key={index}>{part.text}</span>)}
    </div>
  </article>;
}

const REASONS: Record<string, string> = {
  before_side_draft: "移到侧稿前", before_trash: "移入回收站前", before_restore: "恢复其他版本前",
  before_ai_title: "应用 AI 标题前", before_forced_ai_title: "应用 AI 标题前", before_manual_title: "改名前", before_title_restore: "恢复其他标题前",
  before_ai_polish: "润色前", before_ai_polish_reselect: "重新选择润色前", import: "导入时",
  before_manual_organization: "整理前", before_ai_organization: "AI 整理前", before_forced_ai_organization: "AI 整理前",
  before_organization_restore: "恢复其他整理前", before_tag_merge: "合并标签前", before_tag_merge_undo: "撤回合并标签前"
};
const reasonText = (reason: string) => reason === "periodic" ? undefined : REASONS[reason] ?? reason;

interface DocumentHistoryProps {
  title: string;
  formalTitle?: string;
  body: string;
  kind: string;
  seriesName?: string | null;
  tags?: readonly string[];
  folderId: string;
  revisions: RevisionEntry[];
  titleRevisions: TitleRevisionEntry[];
  organizationRevisions: OrganizationRevisionEntry[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRestore: (revisionId: string, expectedBody: string) => Promise<boolean>;
  onRestoreTitle: (revisionId: string) => Promise<boolean>;
  onRestoreOrganization: (revisionId: string) => Promise<boolean>;
  onRestored?: (message: string) => void;
}

/** Text, titles and labels of one document on a single timeline. */
export function DocumentHistory({ title, formalTitle = title, body, kind, seriesName, tags = [], folderId, revisions, titleRevisions, organizationRevisions,
  loading, error, onClose, onRestore, onRestoreTitle, onRestoreOrganization, onRestored }: DocumentHistoryProps) {
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const here = useRef(false);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const items = useMemo<HistoryItem[]>(() => [
    ...revisions.map(revision => {
      const latest = revision.occurrences[0] ?? revision;
      return { id: revision.id, at: latest.createdAt, reason: reasonText(latest.reason),
        label: `${Array.from(revision.body).length.toLocaleString()} 字`,
        title: revision.occurrences.length > 1 ? `相同正文记录了 ${revision.occurrences.length} 次：\n${revision.occurrences.map(item =>
          versionTime(item.createdAt)).join("\n")}` : undefined };
    }),
    ...titleRevisions.map(revision => ({ id: revision.id, at: revision.createdAt, label: `《${shownTitle(revision.title)}》`, reason: reasonText(revision.reason) })),
    ...organizationRevisions.map(revision => ({ id: revision.id, at: revision.createdAt, reason: reasonText(revision.reason),
      label: revision.tags.map(tag => `#${tag.name}`).join(" ") || revision.seriesName || "无标签" }))
  ].sort((a, b) => b.at - a.at), [revisions, titleRevisions, organizationRevisions]);
  const selectedId = items.some(item => item.id === picked) ? picked : items[0]?.id ?? null;
  const revision = revisions.find(item => item.id === selectedId);
  const oldTitle = titleRevisions.find(item => item.id === selectedId);
  const labels = organizationRevisions.find(item => item.id === selectedId);
  const historicalBody = revision?.body ?? body;
  const diff = useMemo(() => buildHistoryRestoreDiff(body, historicalBody), [body, historicalBody]);
  const describe = (type: string, series: string | null | undefined, names: readonly string[]) =>
    [type !== UNCATEGORIZED && documentTypeLabel(type), series, ...names.map(name => `#${name}`)].filter(Boolean).join("  ") || "无标签";
  const now = describe(kind, seriesName, tags), then = labels && describe(labels.documentType, labels.seriesName, labels.tags.map(tag => tag.name));
  const changes = [
    revision && kind !== revision.kind && `类型恢复为「${documentTypeLabel(revision.kind)}」`,
    revision && folderId !== revision.folderId && "文件夹恢复到当时的位置"
  ].filter((change): change is string => !!change);
  // Labels that read the same may still differ in what is locked, so theirs can always be restored.
  const unchanged = revision ? diff.changeCount === 0 && !changes.length && formalTitle === revision.title
    : oldTitle ? formalTitle === oldTitle.title : false;
  const restore = async () => {
    const item = items.find(entry => entry.id === selectedId);
    if (!item || busy) return;
    setBusy(true);
    const restored = await (revision ? onRestore(item.id, body) : oldTitle ? onRestoreTitle(item.id) : onRestoreOrganization(item.id));
    // By now the writer may be looking at another document's history, which this must not close.
    if (!here.current) return;
    setBusy(false);
    if (restored) { onRestored?.(revision ? `已恢复到 ${versionTime(item.at)}` : oldTitle ? `已恢复标题到 ${versionTime(item.at)}` : `已恢复标签到 ${versionTime(item.at)}`); onClose(); }
  };
  return <HistoryView modal items={items} selectedId={selectedId} onSelect={setPicked} onClose={onClose} onRestore={() => void restore()}
    loading={loading} busy={busy} error={error} diff={diff} unchanged={unchanged} name={title}
    restoreLabel={oldTitle ? "恢复标题" : labels ? "恢复标签" : undefined} plainLabel={revision ? undefined : "恢复后的样子"}>
    {labels ? <article className="history-page"><h1>{title}</h1>
      <p className="history-page__labels">{now === then ? then : <><del>{now}</del><ins>{then}</ins></>}</p>
      <div className="history-page__text">{body}</div></article>
      : <HistoryPage title={shownTitle(revision?.title ?? oldTitle?.title ?? title)} currentTitle={shownTitle(revision || oldTitle ? formalTitle : title)} changes={changes} diff={diff} />}
  </HistoryView>;
}
