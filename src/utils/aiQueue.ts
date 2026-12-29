import type {
  AiBatchPreferences,
  AiGenerationControls,
  AiJob,
  AiJobKind,
  AiJobTaskRequest,
  AiModelSelection,
  AiTaskModelChoices,
  AiQueueHistoryStatus,
  AiOrganizationPreparation,
  OllamaSettings,
  OrganizationProposal,
  PolishStrength,
  TitleCandidate
} from "../types";
import { normalizeAiGenerationControls } from "./aiSettings";
import { aiPromptSnapshot, aiPromptSnapshotFromJob } from "./aiPrompts";

const PREFERENCES_KEY = "thoughtrail.ai.queue.preferences.v1";
const VIEW_ORDER_KEY = "thoughtrail.ai.queue.view-order.v1";

export type AiQueueViewOrder = "newest" | "oldest";

export const DEFAULT_AI_BATCH_PREFERENCES: AiBatchPreferences = {
  title: true,
  polish: false,
  organization: true,
  executionMode: "review_gated"
};

export const AI_TASKS: readonly AiJobKind[] = ["title", "polish", "organization"];
export const AI_JOB_KIND_LABELS: Record<AiJobKind, string> = {
  title: "生成标题",
  polish: "润色",
  organization: "整理标签"
};

export function normalizeAiBatchPreferences(value: unknown): AiBatchPreferences {
  if (!value || typeof value !== "object") return DEFAULT_AI_BATCH_PREFERENCES;
  const candidate = value as Partial<AiBatchPreferences>;
  return {
    title: typeof candidate.title === "boolean" ? candidate.title : true,
    polish: typeof candidate.polish === "boolean" ? candidate.polish : false,
    organization: typeof candidate.organization === "boolean" ? candidate.organization : true,
    executionMode:
      candidate.executionMode === "continuous" || candidate.executionMode === "review_gated"
        ? candidate.executionMode
        : "review_gated"
  };
}

export function loadAiBatchPreferences(storage?: Pick<Storage, "getItem"> | null): AiBatchPreferences {
  const target = storage ?? (typeof window === "undefined" ? null : window.localStorage);
  if (!target) return DEFAULT_AI_BATCH_PREFERENCES;
  try {
    return normalizeAiBatchPreferences(JSON.parse(target.getItem(PREFERENCES_KEY) ?? "null"));
  } catch {
    return DEFAULT_AI_BATCH_PREFERENCES;
  }
}

export function persistAiBatchPreferences(
  preferences: AiBatchPreferences,
  storage?: Pick<Storage, "setItem"> | null
) {
  const target = storage ?? (typeof window === "undefined" ? null : window.localStorage);
  try {
    target?.setItem(PREFERENCES_KEY, JSON.stringify(preferences));
  } catch {
    // 偏好写入失败不应阻止本次入队；SQLite 队列仍是权威状态。
  }
}

export function defaultTaskModel(settings: OllamaSettings, kind: AiJobKind): AiModelSelection {
  return { provider: settings[`${kind}Provider`], model: settings[`${kind}Model`] };
}

export function buildAiJobTasks(
  preferences: AiBatchPreferences,
  settings: OllamaSettings,
  choices: AiTaskModelChoices = {}
): AiJobTaskRequest[] {
  const tasks: AiJobTaskRequest[] = [];
  const titleTask: AiJobTaskRequest = {
    kind: "title",
    ...(choices.title ?? defaultTaskModel(settings, "title")),
    options: {
      generationControls: settings.titleControls,
      promptSnapshot: aiPromptSnapshot("title", settings.taskInstructions.title)
    }
  };
  const polishTask: AiJobTaskRequest = {
    kind: "polish",
    ...(choices.polish ?? defaultTaskModel(settings, "polish")),
    options: {
      strength: settings.polishStrength,
      generationControls: settings.polishControls,
      promptSnapshot: aiPromptSnapshot("polish", settings.taskInstructions.polish)
    }
  };
  const organizationTask: AiJobTaskRequest = {
    kind: "organization",
    ...(choices.organization ?? defaultTaskModel(settings, "organization")),
    options: {
      generationControls: settings.organizationControls,
      promptSnapshot: aiPromptSnapshot(
        "organization",
        settings.taskInstructions.organization
      )
    }
  };
  if (preferences.executionMode === "review_gated") {
    if (preferences.polish) tasks.push(polishTask);
    if (preferences.title) tasks.push(titleTask);
    if (preferences.organization) tasks.push(organizationTask);
  } else {
    if (preferences.title) tasks.push(titleTask);
    if (preferences.polish) tasks.push(polishTask);
    if (preferences.organization) tasks.push(organizationTask);
  }
  return tasks;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function titleCandidateFromAiJob(job: AiJob): TitleCandidate | null {
  const value = job.result?.candidate;
  if (
    job.kind !== "title" ||
    !isRecord(value) ||
    typeof value.title !== "string" ||
    typeof value.reason !== "string" ||
    typeof value.confidence !== "number" ||
    typeof value.model !== "string" ||
    typeof value.elapsedMs !== "number" ||
    typeof value.inputTruncated !== "boolean"
  ) return null;
  return value as unknown as TitleCandidate;
}

export function organizationResultFromAiJob(job: AiJob): {
  proposal: OrganizationProposal;
  preparation: AiOrganizationPreparation;
} | null {
  const proposal = job.result?.proposal;
  const preparation = job.result?.preparation;
  if (
    job.kind !== "organization" ||
    !isRecord(proposal) ||
    !isRecord(preparation) ||
    typeof preparation.snapshotToken !== "string" ||
    !isRecord(preparation.document) ||
    typeof preparation.document.id !== "string" ||
    typeof preparation.document.body !== "string" ||
    typeof proposal.documentType !== "string" ||
    !(proposal.seriesName === null || typeof proposal.seriesName === "string") ||
    !Array.isArray(proposal.tags) ||
    !proposal.tags.every((tag) => typeof tag === "string") ||
    typeof proposal.reason !== "string" ||
    typeof proposal.confidence !== "number" ||
    typeof proposal.model !== "string"
  ) return null;
  return {
    proposal: proposal as unknown as OrganizationProposal,
    preparation: preparation as unknown as AiOrganizationPreparation
  };
}

export function polishCandidateIdFromAiJob(job: AiJob): string | null {
  const candidateId = job.result?.candidateId;
  return job.kind === "polish" && typeof candidateId === "string" ? candidateId : null;
}

export function polishOptionsFromAiJob(job: AiJob): {
  strength: PolishStrength;
} {
  const strength = job.options.strength;
  return {
    strength:
      strength === "minimal" || strength === "balanced" || strength === "light"
        ? strength
        : "light"
  };
}

export { aiPromptSnapshotFromJob };

export function generationControlsFromAiJob(job: AiJob): AiGenerationControls {
  return normalizeAiGenerationControls(job.options.generationControls);
}

const REVIEW_GATE_RESOLVED_STATUSES = new Set<AiJob["status"]>([
  "applied",
  "rejected",
  "skipped"
]);

export type AiReviewGateIndex = ReadonlyMap<string, number>;

function reviewGateKey(job: Pick<AiJob, "batchId" | "documentRank">): string {
  return `${job.batchId}:${job.documentRank}`;
}

export function buildAiReviewGateIndex(jobs: readonly AiJob[]): AiReviewGateIndex {
  const earliestUnresolvedTaskRank = new Map<string, number>();
  for (const job of jobs) {
    if (REVIEW_GATE_RESOLVED_STATUSES.has(job.status)) continue;
    const key = reviewGateKey(job);
    const current = earliestUnresolvedTaskRank.get(key);
    if (current === undefined || job.taskRank < current) {
      earliestUnresolvedTaskRank.set(key, job.taskRank);
    }
  }
  return earliestUnresolvedTaskRank;
}

export function isAiJobWaitingForReviewWithIndex(
  job: AiJob,
  reviewGateIndex: AiReviewGateIndex
): boolean {
  if (job.status !== "queued" || job.batchExecutionMode !== "review_gated") return false;
  const earliestUnresolvedTaskRank = reviewGateIndex.get(reviewGateKey(job));
  return earliestUnresolvedTaskRank !== undefined && earliestUnresolvedTaskRank < job.taskRank;
}

export function isAiJobWaitingForReview(job: AiJob, jobs: readonly AiJob[]): boolean {
  return isAiJobWaitingForReviewWithIndex(job, buildAiReviewGateIndex(jobs));
}

export function hasClaimableQueuedAiJob(jobs: readonly AiJob[]): boolean {
  return nextClaimableQueuedAiJob(jobs) !== null;
}

export function nextClaimableQueuedAiJob(jobs: readonly AiJob[]): AiJob | null {
  const reviewGateIndex = buildAiReviewGateIndex(jobs);
  return jobs.find(
    (job) => job.status === "queued" && !isAiJobWaitingForReviewWithIndex(job, reviewGateIndex)
  ) ?? null;
}

export function bulkApplicableAiJobs(jobs: AiJob[]): AiJob[] {
  const grouped = new Map<string, AiJob[]>();
  for (const job of jobs) {
    const applicable = (() => {
      if (job.options?.sideDraft || job.status !== "awaiting_review") return false;
      if (job.kind === "title") return titleCandidateFromAiJob(job) !== null;
      if (job.kind === "organization") return organizationResultFromAiJob(job) !== null;
      return false;
    })();
    if (!applicable) continue;
    const group = grouped.get(job.documentId) ?? [];
    group.push(job);
    grouped.set(job.documentId, group);
  }
  return [...grouped.values()].flatMap((group) => group.sort((left, right) =>
    (left.kind === "organization" ? 0 : 1) - (right.kind === "organization" ? 0 : 1) ||
    left.createdAt - right.createdAt ||
    left.taskRank - right.taskRank
  ));
}

export function aiJobResultSummary(job: AiJob): string | null {
  if (!job.result) return null;
  if (job.result.noChange === true) return "模型返回完整原文，无需修改";
  if (job.kind === "title") return titleCandidateFromAiJob(job)?.title ?? null;
  if (job.kind === "polish") {
    const summary = job.result?.summary;
    return typeof summary === "string" ? summary : "润色候选已保存";
  }
  const result = organizationResultFromAiJob(job);
  return result ? result.proposal.tags.map((tag) => `#${tag}`).join(" ") || "无新增标签" : null;
}

export function normalizeAiQueueViewOrder(value: unknown): AiQueueViewOrder {
  return value === "oldest" ? "oldest" : "newest";
}

export function loadAiQueueViewOrder(
  storage?: Pick<Storage, "getItem"> | null
): AiQueueViewOrder {
  const target = storage ?? (typeof window === "undefined" ? null : window.localStorage);
  try {
    return normalizeAiQueueViewOrder(target?.getItem(VIEW_ORDER_KEY));
  } catch {
    return "newest";
  }
}

export function persistAiQueueViewOrder(
  order: AiQueueViewOrder,
  storage?: Pick<Storage, "setItem"> | null
): void {
  const target = storage ?? (typeof window === "undefined" ? null : window.localStorage);
  try {
    target?.setItem(VIEW_ORDER_KEY, order);
  } catch {
    // 显示偏好保存失败不影响 SQLite 队列的真实执行顺序。
  }
}

const DELETABLE_HISTORY_STATUSES = new Set<AiQueueHistoryStatus>([
  "applied",
  "rejected",
  "skipped"
]);

export function isDeletableAiQueueHistoryJob(job: AiJob): boolean {
  return DELETABLE_HISTORY_STATUSES.has(job.status as AiQueueHistoryStatus);
}

export function sortAiQueueJobsForView(
  jobs: readonly AiJob[],
  order: AiQueueViewOrder
): AiJob[] {
  const direction = order === "newest" ? -1 : 1;
  return [...jobs].sort((left, right) => {
    if (left.batchId === right.batchId) {
      return left.documentRank - right.documentRank || left.taskRank - right.taskRank;
    }
    return direction * (left.createdAt - right.createdAt) ||
      direction * left.batchId.localeCompare(right.batchId);
  });
}
