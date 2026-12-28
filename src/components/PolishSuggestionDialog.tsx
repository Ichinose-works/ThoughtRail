import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import type { PolishCandidate } from "../types";
import {
  applySelectedDiff,
  diffHunkIds,
  diffText,
  filterFormattingOnlyHunks,
  inferSelectedDiffHunks
} from "../utils/textDiff";
import { Icon } from "./Icon";

interface PolishSuggestionDialogProps {
  documentTitle: string;
  providerLabel: string;
  usesCloud: boolean;
  candidate: PolishCandidate | null;
  generating: boolean;
  cancelling: boolean;
  applying: boolean;
  error: string | null;
  sourceNotice: string | null;
  applicationBlocked: boolean;
  onRetry: () => void;
  onCancel: () => void;
  onDiscard: () => void;
  onAcknowledgeNoChanges?: () => void;
  onApply: (replacementText: string) => void;
  onClose: () => void;
}

export function PolishSuggestionDialog({
  documentTitle,
  providerLabel,
  usesCloud,
  candidate,
  generating,
  cancelling,
  applying,
  error,
  sourceNotice,
  applicationBlocked,
  onRetry,
  onCancel,
  onDiscard,
  onAcknowledgeNoChanges,
  onApply,
  onClose
}: PolishSuggestionDialogProps) {
  const taskBusy = generating || applying;
  const filteredDiff = useMemo(
    () => candidate
      ? filterFormattingOnlyHunks(diffText(candidate.originalText, candidate.revisedText))
      : { parts: [], ignoredHunkCount: 0 },
    [candidate]
  );
  const parts = filteredDiff.parts;
  const hunkIds = useMemo(() => diffHunkIds(parts), [parts]);
  const appliedReplacement = useMemo(() => {
    if (candidate?.status !== "applied" || candidate.appliedBody === null) return null;
    const prefix = candidate.originalBody.slice(0, candidate.selectionStart);
    const suffix = candidate.originalBody.slice(candidate.selectionEnd);
    if (
      candidate.appliedBody.length < prefix.length + suffix.length ||
      !candidate.appliedBody.startsWith(prefix) ||
      !candidate.appliedBody.endsWith(suffix)
    ) {
      return null;
    }
    return candidate.appliedBody.slice(
      prefix.length,
      candidate.appliedBody.length - suffix.length
    );
  }, [candidate]);
  const initialSelectedHunkIds = useMemo(
    () => appliedReplacement === null
      ? new Set(hunkIds)
      : inferSelectedDiffHunks(parts, appliedReplacement),
    [appliedReplacement, hunkIds, parts]
  );
  const [selectedHunkIds, setSelectedHunkIds] = useState<Set<number>>(
    initialSelectedHunkIds
  );

  useEffect(() => {
    setSelectedHunkIds(new Set(initialSelectedHunkIds));
  }, [candidate, initialSelectedHunkIds]);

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

  const scopeLabel = candidate
    ? candidate.selectionStart > 0 || candidate.selectionEnd < candidate.originalBody.length
      ? "当前选中文字"
      : "整篇正文"
    : "当前内容";
  const allSelected = hunkIds.length > 0 && selectedHunkIds.size === hunkIds.length;
  const selectedReplacement = applySelectedDiff(parts, selectedHunkIds);
  const selectedBody = candidate
    ? candidate.originalBody.slice(0, candidate.selectionStart) +
      selectedReplacement +
      candidate.originalBody.slice(candidate.selectionEnd)
    : "";
  const reselecting = candidate?.status === "applied";
  const selectionChanged = candidate?.status !== "applied" || selectedBody !== candidate.appliedBody;
  const canApply = Boolean(
    candidate &&
    hunkIds.length > 0 &&
    !applicationBlocked &&
    selectionChanged &&
    (reselecting || selectedHunkIds.size > 0)
  );
  const firstPartIndexByHunk = useMemo(() => {
    const indexes = new Map<number, number>();
    parts.forEach((part, index) => {
      if (part.hunkId !== null && !indexes.has(part.hunkId)) indexes.set(part.hunkId, index);
    });
    return indexes;
  }, [parts]);

  function toggleHunk(hunkId: number) {
    setSelectedHunkIds((current) => {
      const next = new Set(current);
      if (next.has(hunkId)) next.delete(hunkId);
      else next.add(hunkId);
      return next;
    });
  }

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={() => !applying && onClose()}>
      <section
        className="vault-dialog polish-suggestion-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="polish-suggestion-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">应用前确认 · {scopeLabel}</span>
            <h2 id="polish-suggestion-title">轻量润色：{documentTitle}</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="暂时关闭润色建议" disabled={applying} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body polish-suggestion-body">
          {generating && (
            <div className="dialog-message">
              正在由 {providerLabel} 生成轻量润色…可以暂时关闭，本次任务会在后台继续。
            </div>
          )}
          {sourceNotice && <div className="dialog-message polish-source-notice">{sourceNotice}</div>}
          {candidate && !generating && (
            <>
              {reselecting && (
                <div className="dialog-message polish-reselect-notice">
                  这是上次已经应用的结果。可重新勾选修改；只有当前正文未被继续编辑时才能安全替换。
                </div>
              )}
              <div className="polish-diff-legend">
                <span className="is-delete">红色删除线：原文字</span>
                <span className="is-insert">绿色：建议文字</span>
              </div>
              <div className="polish-hunk-controls" aria-label="逐处选择润色修改">
                {hunkIds.map((hunkId) => (
                  <button
                    type="button"
                    key={hunkId}
                    className={selectedHunkIds.has(hunkId) ? "is-selected" : ""}
                    aria-pressed={selectedHunkIds.has(hunkId)}
                    onClick={() => toggleHunk(hunkId)}
                  >
                    修改 {hunkId} · {selectedHunkIds.has(hunkId) ? "接受" : "保留原文"}
                  </button>
                ))}
              </div>
              {hunkIds.length === 0 && filteredDiff.ignoredHunkCount > 0 && (
                <div className="polish-format-notice">
                  本次建议仅包含空格格式调整，已全部忽略；原文格式保持不变。
                </div>
              )}
              {hunkIds.length === 0 && filteredDiff.ignoredHunkCount === 0 && (
                <div className="polish-format-notice">
                  润色已完成：模型认为原文无需修改，正文保持不变。
                </div>
              )}
              <div className="polish-diff-preview" aria-label="润色文字差异">
                {parts.map((part, index) => {
                  const accepted = part.hunkId === null || selectedHunkIds.has(part.hunkId);
                  const hunkId = part.hunkId;
                  const hunkMarker = hunkId !== null && firstPartIndexByHunk.get(hunkId) === index
                    ? <sup className="polish-hunk-marker">{hunkId}</sup>
                    : null;
                  const interaction = hunkId === null ? {} : {
                    role: "button",
                    tabIndex: 0,
                    "aria-label": `修改 ${hunkId}，${accepted ? "当前接受" : "当前保留原文"}；点击切换`,
                    onClick: () => toggleHunk(hunkId),
                    onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      toggleHunk(hunkId);
                    }
                  };
                  if (part.kind === "delete") {
                    return <del key={index} className={accepted ? "is-selected" : "is-skipped"} {...interaction}>{hunkMarker}{part.text}</del>;
                  }
                  if (part.kind === "insert") {
                    return <ins key={index} className={accepted ? "is-selected" : "is-skipped"} {...interaction}>{hunkMarker}{part.text}</ins>;
                  }
                  return <span key={index}>{part.text}</span>;
                })}
              </div>
              <div className="title-candidate-meta">
                <p>{candidate.summary || "模型未提供额外说明。"}</p>
                <span>置信度 {Math.round(candidate.confidence * 100)}%</span>
                <span>{candidate.model}</span>
                <span>{candidate.elapsedMs.toLocaleString()} ms</span>
                <span>{hunkIds.length} 处修改</span>
                {filteredDiff.ignoredHunkCount > 0 && (
                  <span>已忽略 {filteredDiff.ignoredHunkCount} 处空格格式变化</span>
                )}
              </div>
            </>
          )}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
        </div>
        <div className="title-suggestion-actions polish-suggestion-actions">
          <button type="button" disabled={applying} onClick={onClose}>暂时关闭</button>
          {generating && (
            <button type="button" disabled={cancelling} onClick={onCancel}>
              {cancelling ? "正在取消…" : "取消任务"}
            </button>
          )}
          {candidate?.status === "pending" && !generating && (
            <button type="button" disabled={applying} onClick={onDiscard}>放弃建议</button>
          )}
          <button type="button" disabled={taskBusy} onClick={onRetry}>
            {reselecting ? "生成新建议" : "重新生成"}
          </button>
          {candidate && hunkIds.length > 1 && (
            <button
              type="button"
              disabled={taskBusy}
              onClick={() => setSelectedHunkIds(allSelected ? new Set() : new Set(hunkIds))}
            >
              {allSelected ? "全部保留原文" : "选择全部修改"}
            </button>
          )}
          {candidate?.status === "pending" && hunkIds.length === 0 && onAcknowledgeNoChanges
            ? (
              <button
                type="button"
                className="is-primary"
                disabled={taskBusy || applicationBlocked}
                onClick={onAcknowledgeNoChanges}
              >
                {applying ? "正在确认…" : "确认无需修改"}
              </button>
            )
            : (
              <button
                type="button"
                className="is-primary"
                disabled={taskBusy || !canApply}
                onClick={() => onApply(selectedReplacement)}
              >
                {applying
                  ? "正在应用…"
                  : reselecting
                    ? `重新应用选择（${selectedHunkIds.size}/${hunkIds.length}）`
                  : allSelected
                    ? "接受全部并应用"
                    : `应用已选（${selectedHunkIds.size}/${hunkIds.length}）`}
              </button>
            )}
        </div>
        <footer className="vault-dialog__footer">
          {usesCloud && <span>本次任务所需正文会发送给 {providerLabel}。 </span>}
          {candidate?.status === "pending" && hunkIds.length === 0
            ? "确认无需修改只会结束本次候选；正文保持原样，也不会建立重复的历史版本。"
            : reselecting
            ? "重新应用会再次建立正文快照；若上次应用后正文已改变，本地事务会拒绝覆盖。"
            : "候选会保存在本地；未确认前数据库正文保持原样，应用前会建立可从“历史”恢复的完整快照。"}
        </footer>
      </section>
    </div>
  );
}
