import type { AiJob } from "../types";

export type AiQueueNotificationReadVersions = Readonly<Record<string, string>>;

export interface AiQueueNotificationCursor {
  initialized: boolean;
  readVersions: AiQueueNotificationReadVersions;
}

export const EMPTY_AI_QUEUE_NOTIFICATION_CURSOR: AiQueueNotificationCursor = {
  initialized: false,
  readVersions: {}
};

export interface AiQueueNotificationState {
  cursor: AiQueueNotificationCursor;
  unreadCount: number;
  unreadJobIds: string[];
}

function notificationVersion(job: AiJob): string | null {
  if (
    job.status !== "awaiting_review" &&
    job.status !== "failed" &&
    job.status !== "applied"
  ) return null;
  return `${job.attemptCount}:${job.status}:${job.finishedAt ?? "unfinished"}`;
}

export function updateAiQueueNotificationState(
  previousCursor: AiQueueNotificationCursor,
  jobs: AiJob[],
  queueVisible: boolean,
  viewedJobIds: ReadonlySet<string> = new Set()
): AiQueueNotificationState {
  const existingJobIds = new Set(jobs.map((job) => job.id));
  const readVersions: Record<string, string> = {};
  for (const [jobId, version] of Object.entries(previousCursor.readVersions)) {
    if (existingJobIds.has(jobId)) readVersions[jobId] = version;
  }

  let unreadCount = 0;
  const unreadJobIds: string[] = [];
  for (const job of jobs) {
    const version = notificationVersion(job);
    if (!version) continue;
    const historicalCompletion = !previousCursor.initialized && job.status === "applied";
    if (queueVisible || historicalCompletion || viewedJobIds.has(job.id)) {
      readVersions[job.id] = version;
    } else if (readVersions[job.id] !== version) {
      unreadCount += 1;
      unreadJobIds.push(job.id);
    }
  }

  return {
    cursor: { initialized: true, readVersions },
    unreadCount,
    unreadJobIds
  };
}
