import type { OrganizationProposal, ThoughtDocument } from "../types";
import { useEffect, useState } from "react";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { Icon } from "./Icon";
import { documentTypeLabel } from "../utils/documentTypes";

interface OrganizationSuggestionDialogProps {
  document: ThoughtDocument;
  providerLabel: string;
  usesCloud: boolean;
  candidate: OrganizationProposal | null;
  generating: boolean;
  cancelling: boolean;
  applying: boolean;
  error: string | null;
  applicationBlocked: boolean;
  forceApplyAvailable?: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onApply: (selectedTags: string[]) => void;
  onForceApply?: (selectedTags: string[]) => void;
  onClose: () => void;
  onReject?: () => void;
}

export function OrganizationSuggestionDialog({
  document,
  providerLabel,
  usesCloud,
  candidate,
  generating,
  cancelling,
  applying,
  error,
  applicationBlocked,
  forceApplyAvailable = false,
  onRetry,
  onCancel,
  onApply,
  onForceApply,
  onClose,
  onReject
}: OrganizationSuggestionDialogProps) {
  const displayTitle = useDocumentTitleDisplay();
  const [selectedTags, setSelectedTags] = useState(() => new Set(candidate?.tags ?? []));
  useEffect(() => setSelectedTags(new Set(candidate?.tags ?? [])), [candidate]);
  const tagsToApply = candidate?.tags.filter((tag) => selectedTags.has(tag)) ?? [];
  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (!applying) onClose();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [applying, onClose]);
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={() => !applying && onClose()}>
      <section
        className="vault-dialog organization-suggestion-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="organization-suggestion-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">{providerLabel} 候选 · 确认后才写入</span>
            <h2 id="organization-suggestion-title">整理《{displayTitle(document)}》</h2>
          </div>
          <button
            type="button"
            className="dialog-close"
            aria-label="关闭 AI 整理建议"
            disabled={applying}
            onClick={onClose}
          ><Icon name="close" size={16} /></button>
        </header>
        <div className="vault-dialog__body">
          {generating && (
            <div className="dialog-message">
              正在分析类型、系列和规范标签…窗口可以保留，正文不会被修改。
            </div>
          )}
          {error && <div className="dialog-message is-error" role="alert">{error}</div>}
          {candidate && (
            <>
              <div className="organization-candidate-grid">
                <div>
                  <span>文档类型</span>
                  <strong>{documentTypeLabel(candidate.documentType)}</strong>
                  {document.typeLocked && <small>人工已锁定，将保留「{document.kind}」</small>}
                </div>
                <div>
                  <span>系列 / 故事</span>
                  <strong>{candidate.seriesName || "不属于系列"}</strong>
                  {document.seriesLocked && <small>人工已锁定，将保留「{document.seriesName || "无系列"}」</small>}
                </div>
              </div>
              <div className="organization-candidate-tags" aria-label="AI 建议标签">
                <span>建议标签</span>
                <div>
                  {candidate.tags.length > 0
                    ? candidate.tags.map((tag) => <label key={tag}>
                      <input type="checkbox" checked={selectedTags.has(tag)} disabled={applying}
                        onChange={(event) => setSelectedTags((current) => {
                          const next = new Set(current);
                          if (event.target.checked) next.add(tag); else next.delete(tag);
                          return next;
                        })} /> #{tag}
                    </label>)
                    : <small>没有建议新增标签</small>}
                </div>
                <p className="ai-setting-help">本次添加 {tagsToApply.length} 个选中标签，并应用上方未锁定的类型和系列；已有标签全部保留。取消勾选不会删除标签。</p>
              </div>
              <p className="organization-candidate-reason">{candidate.reason || "模型未提供补充理由。"}</p>
              <div className="candidate-meta">
                置信度 {Math.round(candidate.confidence * 100)}% · {candidate.model} · {(candidate.elapsedMs / 1000).toFixed(1)} 秒
                {candidate.inputTruncated ? " · 长文已截取首尾" : ""}
              </div>
              {applicationBlocked && (
                <div className="dialog-message is-error">
                  {forceApplyAvailable
                    ? "文档在候选生成后已经修改。建议重新生成；也可以明确选择「无视变化仍应用」，人工锁定内容仍会保留。"
                    : "文档在候选生成后已经修改。这份旧建议仍可查看，但不能覆盖新状态，请重新生成。"}
                </div>
              )}
            </>
          )}
        </div>
        <div className="title-suggestion-actions">
          <button type="button" disabled={applying} onClick={onClose}>暂时关闭</button>
          {generating && (
            <button type="button" disabled={cancelling} onClick={onCancel}>
              {cancelling ? "正在取消…" : "取消任务"}
            </button>
          )}
          {candidate && onReject && <button type="button" disabled={generating || applying} onClick={onReject}>拒绝结果</button>}
          <button type="button" disabled={generating || applying} onClick={onRetry}>重新生成</button>
          {forceApplyAvailable && onForceApply && (
            <button
              type="button"
              className="is-force"
              disabled={!candidate || generating || applying}
              onClick={() => onForceApply(tagsToApply)}
            >
              无视变化仍应用
            </button>
          )}
          <button
            type="button"
            className="is-primary"
            disabled={!candidate || generating || applying || applicationBlocked}
            onClick={() => onApply(tagsToApply)}
          >
            {applying ? "正在应用…" : "确认应用整理"}
          </button>
        </div>
        <footer className="vault-dialog__footer">
          {usesCloud && <span>本次任务所需正文会发送给 {providerLabel}。 </span>}
          应用前会先保存尚未落盘的正文并核对数据库快照；人工锁定内容不会被覆盖，并会建立独立整理历史。
        </footer>
      </section>
    </div>
  );
}
