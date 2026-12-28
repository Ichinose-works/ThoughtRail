import { useMemo, useState } from "react";
import type { OrganizationRevisionEntry, RevisionEntry, TitleRevisionEntry } from "../types";
import { buildHistoryRestoreDiff } from "../utils/historyRestore";
import { Icon } from "./Icon";

interface HistoryDialogProps {
  documentTitle: string;
  formalDocumentTitle?: string;
  currentBody: string;
  currentKind: string;
  currentFolderId: string;
  revisions: RevisionEntry[];
  titleRevisions: TitleRevisionEntry[];
  organizationRevisions: OrganizationRevisionEntry[];
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRestore: (revisionId: string, expectedBody: string) => Promise<boolean>;
  onRestoreTitle: (revisionId: string) => void;
  onRestoreOrganization: (revisionId: string) => void;
}

interface HistoryRestorePreviewProps {
  currentBody: string;
  currentTitle: string;
  currentKind: string;
  currentFolderId: string;
  revision: RevisionEntry;
  loading: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (revisionId: string, expectedBody: string) => Promise<boolean>;
}

function organizationRevisionReason(reason: string): string {
  switch (reason) {
    case "before_manual_organization": return "人工整理前";
    case "before_ai_organization": return "应用 AI 整理前";
    case "before_forced_ai_organization": return "强制应用 AI 整理前";
    case "before_organization_restore": return "恢复其他整理版本前";
    case "before_tag_merge": return "标签融合前";
    case "before_tag_merge_undo": return "撤回标签融合前";
    default: return reason;
  }
}

function titleRevisionReason(reason: string): string {
  switch (reason) {
    case "before_ai_title":
      return "应用 AI 标题前";
    case "before_forced_ai_title":
      return "强制应用 AI 标题前";
    case "before_manual_title":
      return "人工修改标题前";
    case "before_title_restore":
      return "恢复其他标题前";
    default:
      return reason;
  }
}

function revisionReason(reason: string): string {
  switch (reason) {
    case "before_side_draft":
      return "转移至侧稿或恢复正文前";
    case "periodic":
      return "周期快照";
    case "before_trash":
      return "移入回收站前";
    case "before_restore":
      return "恢复其他版本前";
    case "before_ai_title":
      return "应用 AI 标题前";
    case "before_manual_title":
      return "人工修改标题前";
    case "before_ai_polish":
      return "应用 AI 润色前";
    case "before_ai_polish_reselect":
      return "重新选择润色前";
    case "import":
      return "导入原始版本";
    default:
      return reason;
  }
}

function revisionTime(timestamp: number): string {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(timestamp);
}

export function HistoryRestorePreview({
  currentBody,
  currentTitle,
  currentKind,
  currentFolderId,
  revision,
  loading,
  error,
  onCancel,
  onConfirm
}: HistoryRestorePreviewProps) {
  const diff = useMemo(
    () => buildHistoryRestoreDiff(currentBody, revision.body),
    [currentBody, revision.body]
  );
  const metadataChanges = [
    currentTitle !== revision.title ? `标题将恢复为「${revision.title}」` : null,
    currentKind !== revision.kind ? `类型将恢复为「${revision.kind}」` : null,
    currentFolderId !== revision.folderId
      ? "普通文件夹归属将恢复到当时位置；原文件夹不存在时进入「未整理」"
      : null
  ].filter((change): change is string => Boolean(change));
  const hasChanges = diff.changeCount > 0 || metadataChanges.length > 0;

  return (
    <div className="history-restore-preview">
      <header className="history-restore-preview__header">
        <div>
          <strong>恢复前确认差异</strong>
          <span>历史版本：{revisionTime(revision.createdAt)}</span>
        </div>
        <span>
          {diff.changeCount} 处正文变化 · 删除 {diff.deletedCharacterCount.toLocaleString()} 字 ·
          恢复 {diff.insertedCharacterCount.toLocaleString()} 字
        </span>
      </header>
      <div className="polish-diff-legend history-diff-legend" aria-label="差异颜色说明">
        <span className="is-delete">红色删除线：当前正文将删除</span>
        <span className="is-insert">绿色：历史正文将增加或恢复</span>
      </div>
      <div className="history-diff-preview" aria-label="正文恢复差异">
        {diff.parts.length === 0 && <span className="history-diff-preview__empty">（空白正文）</span>}
        {diff.parts.map((part, index) => {
          if (part.kind === "delete") return <del key={`${part.kind}-${index}`}>{part.text}</del>;
          if (part.kind === "insert") return <ins key={`${part.kind}-${index}`}>{part.text}</ins>;
          return <span key={`${part.kind}-${index}`}>{part.text}</span>;
        })}
      </div>
      <div className="history-restore-preview__details">
        {metadataChanges.length > 0 ? (
          <>
            <strong>同时恢复这份正文快照中的资料</strong>
            <ul>
              {metadataChanges.map((change) => <li key={change}>{change}</li>)}
            </ul>
          </>
        ) : (
          <span>标题、类型和普通文件夹归属与当前版本一致。</span>
        )}
        <span>标签、总集归属和整理历史不随正文历史恢复。</span>
      </div>
      {error && <div className="dialog-message is-error history-restore-preview__error" role="alert">{error}</div>}
      {!hasChanges && (
        <div className="history-restore-preview__notice">当前内容已经与这个历史版本一致，无需恢复。</div>
      )}
      <div className="history-restore-preview__actions">
        <button type="button" onClick={onCancel} disabled={loading}>返回历史列表</button>
        <button
          type="button"
          className="is-primary"
          disabled={loading || !hasChanges}
          onClick={() => void onConfirm(revision.id, currentBody)}
        >
          {loading ? "正在安全恢复…" : "确认恢复"}
        </button>
      </div>
    </div>
  );
}

export function HistoryDialog({
  documentTitle,
  formalDocumentTitle = documentTitle,
  currentBody,
  currentKind,
  currentFolderId,
  revisions,
  titleRevisions,
  organizationRevisions,
  loading,
  error,
  onClose,
  onRestore,
  onRestoreTitle,
  onRestoreOrganization
}: HistoryDialogProps) {
  const [section, setSection] = useState<"body" | "title" | "organization">("body");
  const [selectedRevisionId, setSelectedRevisionId] = useState<string | null>(null);
  const selectedRevision = revisions.find((revision) => revision.id === selectedRevisionId) ?? null;
  const bodyOccurrenceCount = revisions.reduce(
    (count, revision) => count + revision.occurrences.length,
    0
  );
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={() => {
      if (!loading) onClose();
    }}>
      <section
        className="vault-dialog history-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">文档历史</span>
            <h2 id="history-dialog-title">{documentTitle}</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭历史版本" onClick={onClose} disabled={loading}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body">
          <div className="history-section-tabs" role="tablist" aria-label="历史类型">
            <button
              type="button"
              role="tab"
              aria-selected={section === "body"}
              className={section === "body" ? "is-active" : ""}
              onClick={() => { setSection("body"); setSelectedRevisionId(null); }}
              disabled={loading}
            >
              正文历史 · {revisions.length} 组
              {bodyOccurrenceCount > revisions.length ? ` / ${bodyOccurrenceCount} 次` : ""}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === "title"}
              className={section === "title" ? "is-active" : ""}
              onClick={() => { setSection("title"); setSelectedRevisionId(null); }}
              disabled={loading}
            >
              标题历史 · {titleRevisions.length}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={section === "organization"}
              className={section === "organization" ? "is-active" : ""}
              onClick={() => { setSection("organization"); setSelectedRevisionId(null); }}
              disabled={loading}
            >
              整理历史 · {organizationRevisions.length}
            </button>
          </div>
          {section === "body" && selectedRevision && (
            <HistoryRestorePreview
              currentBody={currentBody}
              currentTitle={formalDocumentTitle}
              currentKind={currentKind}
              currentFolderId={currentFolderId}
              revision={selectedRevision}
              loading={loading}
              error={error}
              onCancel={() => setSelectedRevisionId(null)}
              onConfirm={async (revisionId, expectedBody) => {
                const restored = await onRestore(revisionId, expectedBody);
                if (restored) setSelectedRevisionId(null);
                return restored;
              }}
            />
          )}
          {!selectedRevision && loading && <div className="dialog-message">正在读取历史版本…</div>}
          {!selectedRevision && error && <div className="dialog-message is-error">{error}</div>}
          {section === "body" && !selectedRevision && !loading && !error && revisions.length === 0 && (
            <div className="dialog-empty"><Icon name="history" size={28} /><strong>尚无历史版本</strong><span>正文发生后续修改时会自动生成周期快照。</span></div>
          )}
          {section === "body" && !selectedRevision && !loading && !error && revisions.map((revision) => {
            const latestOccurrence = revision.occurrences[0];
            return (
              <article className="revision-card" key={revision.id}>
                <header>
                  <div>
                    <strong>{revisionTime(latestOccurrence?.createdAt ?? revision.createdAt)}</strong>
                    <span>{revisionReason(latestOccurrence?.reason ?? revision.reason)}</span>
                  </div>
                  <button type="button" onClick={() => setSelectedRevisionId(revision.id)}>查看差异</button>
                </header>
                <p>{revision.body || "（空白正文）"}</p>
                {revision.occurrences.length > 1 && (
                  <details className="revision-occurrences">
                    <summary>相同正文共记录 {revision.occurrences.length} 次</summary>
                    <ol>
                      {revision.occurrences.map((occurrence) => (
                        <li key={occurrence.id}>
                          <time>{revisionTime(occurrence.createdAt)}</time>
                          <span>{revisionReason(occurrence.reason)}</span>
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
                <footer>标题：{revision.title} · {revision.body.length.toLocaleString()} 字符</footer>
              </article>
            );
          })}
          {section === "title" && !loading && !error && titleRevisions.length === 0 && (
            <div className="dialog-empty"><Icon name="history" size={28} /><strong>尚无标题历史</strong><span>AI 或人工修改标题后会在这里保留旧标题。</span></div>
          )}
          {section === "title" && !loading && !error && titleRevisions.map((revision) => (
            <article className="revision-card title-revision-card" key={revision.id}>
              <header>
                <div>
                  <strong>{revision.title}</strong>
                  <span>{revisionTime(revision.createdAt)} · {titleRevisionReason(revision.reason)}</span>
                </div>
                <button type="button" onClick={() => onRestoreTitle(revision.id)}>恢复此标题</button>
              </header>
            </article>
          ))}
          {section === "organization" && !loading && !error && organizationRevisions.length === 0 && (
            <div className="dialog-empty"><Icon name="tag" size={28} /><strong>尚无整理历史</strong><span>人工整理、AI 整理和标签融合前都会保留快照。</span></div>
          )}
          {section === "organization" && !loading && !error && organizationRevisions.map((revision) => (
            <article className="revision-card organization-revision-card" key={revision.id}>
              <header>
                <div>
                  <strong>{revisionTime(revision.createdAt)}</strong>
                  <span>{organizationRevisionReason(revision.reason)}</span>
                </div>
                <button type="button" onClick={() => onRestoreOrganization(revision.id)}>恢复此整理</button>
              </header>
              <p>
                {revision.documentType}{revision.typeLocked ? " · 类型已锁" : ""}
                {revision.seriesName ? ` · 系列：${revision.seriesName}${revision.seriesLocked ? "（已锁）" : ""}` : " · 无系列"}
              </p>
              <footer>
                {revision.tags.length > 0
                  ? revision.tags.map((tag) => `#${tag.name}${tag.locked ? "🔒" : ""}`).join("  ")
                  : "无标签"}
              </footer>
            </article>
          ))}
        </div>
        <footer className="vault-dialog__footer">
          {section === "body" ? "恢复正文前先看红绿差异；当前版本会先存入历史，可以再换回来。"
            : section === "title" ? "只恢复标题；正文、文件夹和标签保持不变。"
              : "只恢复类型、系列和标签；标题和正文保持不变。"}
        </footer>
      </section>
    </div>
  );
}
