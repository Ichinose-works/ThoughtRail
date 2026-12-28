import { useEffect } from "react";
import type { TitleCandidate } from "../types";
import { Icon } from "./Icon";

interface TitleSuggestionDialogProps {
  documentTitle: string;
  providerLabel: string;
  usesCloud: boolean;
  candidate: TitleCandidate | null;
  generating: boolean;
  cancelling: boolean;
  applying: boolean;
  error: string | null;
  forceApplyAvailable?: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onApply: () => void;
  onForceApply?: () => void;
  onClose: () => void;
  onReject?: () => void;
}

export function TitleSuggestionDialog({
  documentTitle,
  providerLabel,
  usesCloud,
  candidate,
  generating,
  cancelling,
  applying,
  error,
  forceApplyAvailable = false,
  onRetry,
  onCancel,
  onApply,
  onForceApply,
  onClose,
  onReject
}: TitleSuggestionDialogProps) {
  const busy = generating || applying;

  useEffect(() => {
    function handleEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      if (applying) return;
      onClose();
    }
    window.addEventListener("keydown", handleEscape);
    return () => window.removeEventListener("keydown", handleEscape);
  }, [applying, onClose]);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={() => !applying && onClose()}>
      <section
        className="vault-dialog title-suggestion-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="title-suggestion-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">应用前确认</span>
            <h2 id="title-suggestion-title">AI 标题建议</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭标题建议" disabled={applying} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body title-suggestion-body">
          <div className="title-comparison">
            <div>
              <span>当前标题</span>
              <strong>{documentTitle}</strong>
            </div>
            <div className="is-candidate">
              <span>建议标题</span>
              <strong>{generating ? `正在由 ${providerLabel} 生成…` : candidate?.title ?? "尚无有效建议"}</strong>
            </div>
          </div>
          {candidate && !generating && (
            <div className="title-candidate-meta">
              <p>{candidate.reason || "模型未提供额外理由。"}</p>
              <span>置信度 {Math.round(candidate.confidence * 100)}%</span>
              <span>{candidate.model}</span>
              <span>{candidate.elapsedMs.toLocaleString()} ms</span>
              {candidate.inputTruncated && <span>长文档已截取首尾</span>}
            </div>
          )}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
        </div>
        <div className="title-suggestion-actions">
          <button type="button" disabled={applying} onClick={onClose}>暂时关闭</button>
          {candidate && onReject && <button type="button" disabled={busy} onClick={onReject}>拒绝结果</button>}
          {generating && (
            <button type="button" disabled={cancelling} onClick={onCancel}>
              {cancelling ? "正在取消…" : "取消任务"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={onRetry}>重新生成</button>
          {forceApplyAvailable && onForceApply && (
            <button type="button" className="is-force" disabled={busy || !candidate} onClick={onForceApply}>
              无视变化仍应用
            </button>
          )}
          <button type="button" className="is-primary" disabled={busy || !candidate} onClick={onApply}>
            {applying ? "正在应用…" : "确认应用"}
          </button>
        </div>
        <footer className="vault-dialog__footer">
          确认后只修改标题，并先建立可从“历史”恢复的快照；
          {usesCloud ? `本次任务所需正文会发送给 ${providerLabel}。` : "正文只发送到你配置的本机 Ollama 地址。"}
        </footer>
      </section>
    </div>
  );
}
