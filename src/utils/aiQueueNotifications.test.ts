import { describe, expect, it } from "vitest";
import type { AiJob, AiJobStatus } from "../types";
import {
  EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
  updateAiQueueNotificationState
} from "./aiQueueNotifications";

function job(
  id: string,
  status: AiJobStatus,
  attemptCount = 1,
  finishedAt: number | null = 100
): AiJob {
  return {
    id,
    batchId: "batch-1",
    documentId: `document-${id}`,
    documentTitle: id,
    documentRank: 0,
    taskRank: 0,
    kind: "title",
    status,
    provider: "ollama",
    model: "model",
    options: {},
    sourceContentHash: null,
    sourceUpdatedAt: null,
    sourceTitle: null,
    result: null,
    error: status === "failed" ? "失败" : null,
    attemptCount,
    createdAt: 1,
    startedAt: 2,
    finishedAt,
    batchExecutionMode: "continuous"
  };
}

describe("AI queue unread notifications", () => {
  it("counts only generated results waiting for review and failures", () => {
    const state = updateAiQueueNotificationState(EMPTY_AI_QUEUE_NOTIFICATION_CURSOR, [
      job("queued", "queued", 0, null),
      job("running", "running", 1, null),
      job("review", "awaiting_review"),
      job("failed", "failed"),
      job("applied", "applied"),
      job("rejected", "rejected"),
      job("skipped", "skipped")
    ], false);

    expect(state.unreadCount).toBe(2);
  });

  it("marks the current result versions read only while this window shows the queue", () => {
    const jobs = [job("review", "awaiting_review"), job("failed", "failed")];
    const firstWindowRead = updateAiQueueNotificationState(
      EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
      jobs,
      true
    );
    const secondWindowUnread = updateAiQueueNotificationState(
      EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
      jobs,
      false
    );

    expect(firstWindowRead.unreadCount).toBe(0);
    expect(updateAiQueueNotificationState(firstWindowRead.cursor, jobs, false).unreadCount).toBe(0);
    expect(secondWindowUnread.unreadCount).toBe(2);
  });

  it("notifies again when a retried task fails in a new attempt", () => {
    const firstFailure = job("failed", "failed", 1, 100);
    const read = updateAiQueueNotificationState(
      EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
      [firstFailure],
      true
    );
    const retriedFailure = job("failed", "failed", 2, 200);

    expect(updateAiQueueNotificationState(
      read.cursor,
      [retriedFailure],
      false
    ).unreadCount).toBe(1);
  });

  it("ignores old applied history but notifies when another window applies a new result", () => {
    const historical = job("old", "applied", 1, 100);
    const initialized = updateAiQueueNotificationState(
      EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
      [historical],
      false
    );
    const newlyApplied = job("new", "applied", 1, 200);

    expect(initialized.unreadCount).toBe(0);
    expect(updateAiQueueNotificationState(
      initialized.cursor,
      [historical, newlyApplied],
      false
    ).unreadCount).toBe(1);
  });

  it("forgets read versions after queue history is deleted", () => {
    const read = updateAiQueueNotificationState(
      EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
      [job("failed", "failed")],
      true
    );
    const cleared = updateAiQueueNotificationState(read.cursor, [], false);

    expect(cleared.cursor.readVersions).toEqual({});
    expect(cleared.unreadCount).toBe(0);
  });
});
