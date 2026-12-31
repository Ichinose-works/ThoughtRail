import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import type { AiBatchPreferences, AiJob, AiQueueHistoryStatus } from "../types";
import { AiBatchTaskOptions } from "./AiBatchTaskOptions";
import type { TaskModelMenu } from "./AiModelPicker";
import {
  AI_JOB_KIND_LABELS,
  aiJobResultSummary,
  buildAiReviewGateIndex,
  isAiJobWaitingForReviewWithIndex,
  isDeletableAiQueueHistoryJob,
  sortAiQueueJobsForView,
  type AiQueueViewOrder
} from "../utils/aiQueue";
import {
  captureAiQueueScrollPosition,
  restoredAiQueueScrollTop,
  type AiQueueItemLayout,
  type AiQueueScrollPosition
} from "../utils/aiQueueScroll";
import { Icon } from "./Icon";
import { dateLocale } from "../i18n/language";
import { shownTitle } from "../utils/documentDisplayTitle";

interface AiQueueDialogProps {
  modelMenu?: TaskModelMenu;
  focusJobId?: string | null;
  onRegenerate?: (job: AiJob) => void;
  onCancelRunning?: () => void;
  jobs: AiJob[];
  paused: boolean;
  loading: boolean;
  busy: boolean;
  processing: boolean;
  blockedReason: string | null;
  error: string | null;
  bulkEligibleCount: number;
  bulkApplying: boolean;
  bulkNotice: OperationNoticeValue | null;
  targetCount: number;
  targetLabel: string;
  preferences: AiBatchPreferences;
  viewOrder: AiQueueViewOrder;
  initialScrollPosition: AiQueueScrollPosition;
  onScrollPositionChange: (position: AiQueueScrollPosition) => void;
  onPreferencesChange: (preferences: AiBatchPreferences) => void;
  onViewOrderChange: (order: AiQueueViewOrder) => void;
  onDeleteHistory: (jobIds: string[]) => void;
  onEnqueue: () => void;
  onPausedChange: (paused: boolean) => void;
  onRetry: (jobId: string) => void;
  onSkip: (jobId: string) => void;
  onReleaseBatch: (batchId: string) => void;
  onBulkApply: () => void;
  onReview: (job: AiJob) => void;
  onRecheck: () => void;
  onClose: () => void;
}

const STATUS_LABELS: Record<AiJob["status"], string> = {
  queued: "排队中",
  running: "生成中",
  awaiting_review: "待确认",
  applied: "已完成",
  rejected: "已拒绝",
  failed: "失败",
  skipped: "已取消"
};

const PROVIDER_LABELS: Record<AiJob["provider"], string> = {
  ollama: "Ollama",
  openai: "OpenAI",
  gemini: "Google",
  claude: "Anthropic"
};

const ACTIVE_STATUSES = new Set<AiJob["status"]>([
  "queued",
  "running",
  "awaiting_review",
  "failed"
]);

function formatTime(timestamp: number | null): string {
  if (!timestamp) return "";
  return new Intl.DateTimeFormat(dateLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(timestamp);
}

export function AiQueueDialog({
  modelMenu,
  focusJobId,
  onRegenerate,
  onCancelRunning,
  jobs,
  paused,
  loading,
  busy,
  processing,
  blockedReason,
  error,
  bulkEligibleCount,
  bulkApplying,
  bulkNotice,
  targetCount,
  targetLabel,
  preferences,
  viewOrder,
  initialScrollPosition,
  onScrollPositionChange,
  onPreferencesChange,
  onViewOrderChange,
  onDeleteHistory,
  onEnqueue,
  onPausedChange,
  onRetry,
  onSkip,
  onReleaseBatch,
  onBulkApply,
  onReview,
  onRecheck,
  onClose
}: AiQueueDialogProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const [historyStatuses, setHistoryStatuses] = useState<AiQueueHistoryStatus[]>([
    "applied",
    "rejected",
    "skipped"
  ]);
  const { visibleJobs, hasHiddenFinishedJobs } = useMemo(() => {
    const activeJobs = jobs.filter((job) => ACTIVE_STATUSES.has(job.status));
    const allFinishedJobs = jobs.filter((job) => !ACTIVE_STATUSES.has(job.status));
    const finishedJobs = sortAiQueueJobsForView(allFinishedJobs, "newest").slice(0, 60);
    const visibleIds = new Set([...activeJobs, ...finishedJobs].map((job) => job.id));
    if (focusJobId) visibleIds.add(focusJobId);
    return {
      visibleJobs: sortAiQueueJobsForView(
        jobs.filter((job) => visibleIds.has(job.id)),
        viewOrder
      ),
      hasHiddenFinishedJobs: finishedJobs.length < allFinishedJobs.length
    };
  }, [jobs, viewOrder, focusJobId]);
  const reviewGateIndex = useMemo(() => buildAiReviewGateIndex(jobs), [jobs]);
  const groups = useMemo(() => {
    const grouped = new Map<string, {
      batchId: string;
      batchExecutionMode: AiJob["batchExecutionMode"];
      title: string;
      jobs: AiJob[];
    }>();
    for (const job of visibleJobs) {
      const key = `${job.batchId}:${job.documentId}`;
      const group = grouped.get(key) ?? {
        batchId: job.batchId,
        batchExecutionMode: job.batchExecutionMode,
        title: shownTitle(job.documentTitle),
        jobs: []
      };
      group.jobs.push(job);
      grouped.set(key, group);
    }
    const seenBatches = new Set<string>();
    return [...grouped.values()].map((group) => {
      const firstInBatch = !seenBatches.has(group.batchId);
      seenBatches.add(group.batchId);
      return { ...group, firstInBatch };
    });
  }, [visibleJobs]);
  const selectedTaskCount = Number(preferences.title) + Number(preferences.polish) +
    Number(preferences.organization);
  const queuedCount = jobs.filter((job) => job.status === "queued").length;
  const reviewCount = jobs.filter((job) => job.status === "awaiting_review").length;
  const failedCount = jobs.filter((job) => job.status === "failed").length;
  const waitingForReviewCount = jobs.filter((job) => (
    isAiJobWaitingForReviewWithIndex(job, reviewGateIndex)
  )).length;
  const historyCounts = {
    applied: jobs.filter((job) => job.status === "applied").length,
    rejected: jobs.filter((job) => job.status === "rejected").length,
    skipped: jobs.filter((job) => job.status === "skipped").length
  } satisfies Record<AiQueueHistoryStatus, number>;
  const historyDeleteIds = jobs.filter((job) => (
    isDeletableAiQueueHistoryJob(job) && historyStatuses.includes(job.status as AiQueueHistoryStatus)
  )).map((job) => job.id);
  const layoutSignature = visibleJobs.map((job) => (
    `${job.id}:${job.status}:${job.error ?? ""}:${job.finishedAt ?? ""}`
  )).join("|");

  const readItemLayouts = (container: HTMLDivElement): AiQueueItemLayout[] => {
    const containerRect = container.getBoundingClientRect();
    return [...container.querySelectorAll<HTMLElement>("[data-ai-job-id]")].map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        id: element.dataset.aiJobId ?? "",
        top: rect.top - containerRect.top + container.scrollTop,
        height: rect.height
      };
    }).filter((item) => item.id);
  };

  useLayoutEffect(() => {
    const container = listRef.current;
    if (!container) return;
    const nextScrollTop = restoredAiQueueScrollTop(
      initialScrollPosition,
      readItemLayouts(container),
      container.scrollHeight - container.clientHeight
    );
    container.scrollTop = nextScrollTop;
  }, [layoutSignature]);

  useLayoutEffect(() => {
    if (!focusJobId) return;
    const item = [...(listRef.current?.querySelectorAll<HTMLElement>("[data-ai-job-id]") ?? [])]
      .find((element) => element.dataset.aiJobId === focusJobId);
    item?.scrollIntoView?.({ block: "nearest" });
  }, [focusJobId]);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog ai-queue-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-queue-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">一次处理一项，审核不耽误其他文档</span>
            <h2 id="ai-queue-dialog-title">AI 处理队列</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭 AI 队列" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>

        <div className="ai-queue-summary" aria-label="AI 队列摘要">
          <span>排队 {queuedCount}</span>
          <span>待确认 {reviewCount}</span>
          <span className={failedCount ? "is-error" : ""}>失败 {failedCount}</span>
          <button
            type="button"
            className="secondary-dialog-action"
            disabled={busy || bulkApplying || loading}
            onClick={() => onPausedChange(!paused)}
          >
            {paused ? "继续队列" : "暂停领取"}
          </button>
          <button
            type="button"
            className="primary-dialog-action"
            disabled={busy || bulkApplying || processing || bulkEligibleCount === 0}
            onClick={onBulkApply}
          >
            {bulkApplying ? "正在批量应用…" : `批量应用标题与标签 (${bulkEligibleCount})`}
          </button>
        </div>

        <div className="ai-queue-history-tools">
          <label>
            <span>显示顺序</span>
            <select
              value={viewOrder}
              onChange={(event) => onViewOrderChange(event.target.value as AiQueueViewOrder)}
            >
              <option value="newest">新到旧</option>
              <option value="oldest">旧到新</option>
            </select>
          </label>
          <details>
            <summary>清理已结束记录</summary>
            <div className="ai-queue-history-cleanup">
              {([
                ["applied", "已完成"],
                ["rejected", "已拒绝"],
                ["skipped", "已取消"]
              ] as const).map(([status, label]) => (
                <label key={status}>
                  <input
                    type="checkbox"
                    checked={historyStatuses.includes(status)}
                    onChange={(event) => setHistoryStatuses((current) => event.target.checked
                      ? [...current, status]
                      : current.filter((item) => item !== status))}
                  />
                  {label} {historyCounts[status]}
                </label>
              ))}
              <button
                type="button"
                disabled={busy || bulkApplying || historyDeleteIds.length === 0}
                onClick={() => onDeleteHistory(historyDeleteIds)}
              >
                清理所选状态 ({historyDeleteIds.length})
              </button>
              <small>删除任务及其未应用候选；已应用的正文、标题和历史保留。</small>
            </div>
          </details>
        </div>

        <section className="ai-queue-add" aria-labelledby="ai-queue-add-title">
          <div>
            <strong id="ai-queue-add-title">加入当前选择</strong>
            <span>{targetLabel}</span>
          </div>
          <AiBatchTaskOptions preferences={preferences} onChange={onPreferencesChange} menu={modelMenu} />
          <div className="ai-queue-mode-options" role="radiogroup" aria-label="选择队列执行方式">
            <label>
              <input
                type="radio"
                name="ai-queue-execution-mode"
                checked={preferences.executionMode === "review_gated"}
                onChange={() => onPreferencesChange({ ...preferences, executionMode: "review_gated" })}
              />
              <span>
                <strong>逐步确认（推荐）</strong>
                <small>润色 → 确认 → 标题 → 确认 → 标签，避免后续候选因前一步修改而失效。</small>
              </span>
            </label>
            <label>
              <input
                type="radio"
                name="ai-queue-execution-mode"
                checked={preferences.executionMode === "continuous"}
                onChange={() => onPreferencesChange({ ...preferences, executionMode: "continuous" })}
              />
              <span>
                <strong>连续生成</strong>
                <small>不等待确认，尽快生成全部候选；后续修改可能需要强制应用标题或标签。</small>
              </span>
            </label>
          </div>
          <button
            type="button"
            className="primary-dialog-action"
            disabled={busy || bulkApplying || targetCount === 0 || selectedTaskCount === 0}
            onClick={onEnqueue}
          >
            加入 {targetCount || 0} 篇
          </button>
        </section>

        {blockedReason && queuedCount > 0 && (
          <div className="dialog-message">{blockedReason} 队列已保留，条件就绪后会继续。</div>
        )}
        {paused && <div className="dialog-message">队列已暂停，不会领取下一项；已经开始的任务会安全完成。</div>}
        {processing && <div className="dialog-message">正在生成一项任务；其他文档的可运行任务会自动继续。</div>}
        {waitingForReviewCount > 0 && (
          <div className="dialog-message">
            {waitingForReviewCount} 项正在等待同篇前一步确认；这不会暂停其他文档的生成。
          </div>
        )}
        <OperationNotice notice={bulkNotice} />
        {error && (
          <div className="dialog-message is-error">
            <span>{error}</span>
            <button type="button" onClick={onRecheck}>重新检查</button>
          </div>
        )}

        <div
          ref={listRef}
          className="ai-queue-list"
          aria-label="AI 队列任务"
          onScroll={(event) => {
            const container = event.currentTarget;
            onScrollPositionChange(captureAiQueueScrollPosition(
              container.scrollTop,
              readItemLayouts(container)
            ));
          }}
        >
          {loading ? (
            <div className="ai-queue-empty">正在读取队列…</div>
          ) : groups.length === 0 ? (
            <div className="ai-queue-empty">队列还是空的。选择文档和任务后即可加入。</div>
          ) : (
            groups.map((group, groupIndex) => (
              <article className="ai-queue-group" key={`${group.batchId}:${group.title}:${groupIndex}`}>
                <header>
                  <div>
                    <strong>{group.title}</strong>
                    <span>
                      {group.batchExecutionMode === "review_gated" ? "逐步确认" : "连续生成"}
                      {` · ${group.jobs.length} 项`}
                    </span>
                  </div>
                  {group.firstInBatch &&
                    group.batchExecutionMode === "review_gated" &&
                    jobs.some((job) => job.batchId === group.batchId && job.status === "queued") && (
                    <button
                      type="button"
                      disabled={busy || bulkApplying}
                      onClick={() => onReleaseBatch(group.batchId)}
                    >
                      立即生成本批剩余项
                    </button>
                  )}
                </header>
                {group.jobs.map((job) => {
                  const summary = aiJobResultSummary(job);
                  const waitingForReview = isAiJobWaitingForReviewWithIndex(job, reviewGateIndex);
                  const detail = job.error ?? summary ?? job.model;
                  return (
                    <div
                      className={`ai-queue-job is-${job.status}${job.id === focusJobId ? " is-focused" : ""}`}
                      data-ai-job-id={job.id}
                      key={job.id}
                    >
                      <span className="ai-queue-job__kind">{AI_JOB_KIND_LABELS[job.kind]}</span>
                      <span className="ai-queue-job__status">
                        {waitingForReview ? "等待前一步" : job.status === "applied" && job.result?.noChange === true
                          ? "完成且无需修改" : STATUS_LABELS[job.status]}
                      </span>
                      <span
                        className="ai-queue-job__detail"
                        title={`${PROVIDER_LABELS[job.provider]} / ${job.model} · ${detail}`}
                      >
                        {PROVIDER_LABELS[job.provider]} / {job.model} · {detail}
                      </span>
                      <time>{formatTime(job.finishedAt ?? job.startedAt ?? job.createdAt)}</time>
                      <div className="ai-queue-job__actions">
                        {job.status === "running" && onCancelRunning && (
                          <button type="button" disabled={busy} onClick={onCancelRunning}>取消运行</button>
                        )}
                        {(job.status === "awaiting_review" || (job.status === "applied" && job.kind === "polish")) && (
                          <button type="button" onClick={() => onReview(job)}>查看结果</button>
                        )}
                        {(job.status === "failed" || job.status === "skipped") && (
                          <button type="button" disabled={busy} onClick={() => onRetry(job.id)}>重试</button>
                        )}
                        {onRegenerate && !job.options.sideDraft && !["queued", "running"].includes(job.status) && (
                          <button type="button" disabled={busy} onClick={() => onRegenerate(job)}>按当前正文重新生成</button>
                        )}
                        {(job.status === "queued" || job.status === "failed") && (
                          <button type="button" disabled={busy} onClick={() => onSkip(job.id)}>取消任务</button>
                        )}
                          <button
                            type="button"
                            className="ai-queue-job__delete"
                            title="删除任务并丢弃未应用候选"
                            aria-label={`删除${AI_JOB_KIND_LABELS[job.kind]}任务：${shownTitle(job.documentTitle)}`}
                            disabled={busy || bulkApplying}
                            onClick={() => onDeleteHistory([job.id])}
                          >
                            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14M10 10v7M14 10v7" /></svg>
                          </button>
                      </div>
                    </div>
                  );
                })}
              </article>
            ))
          )}
        </div>

        {hasHiddenFinishedJobs && (
          <footer className="vault-dialog__footer">较早的已处理任务仍保存在本地，本页仅显示最近 60 项。</footer>
        )}
      </section>
    </div>
  );
}
