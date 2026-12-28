import { describe, expect, it } from "vitest";
import type { AiJob, OllamaSettings } from "../types";
import {
  bulkApplicableAiJobs,
  buildAiReviewGateIndex,
  buildAiJobTasks,
  hasClaimableQueuedAiJob,
  isAiJobWaitingForReview,
  isAiJobWaitingForReviewWithIndex,
  nextClaimableQueuedAiJob,
  normalizeAiBatchPreferences,
  normalizeAiQueueViewOrder,
  organizationResultFromAiJob,
  sortAiQueueJobsForView,
  titleCandidateFromAiJob
} from "./aiQueue";

const settings: OllamaSettings = {
  baseUrl: "http://127.0.0.1:11434",
  titleProvider: "ollama",
  titleModel: "title:4b",
  polishProvider: "ollama",
  polishModel: "polish:9b",
  organizationProvider: "ollama",
  organizationModel: "tags:4b",
  titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
  polishControls: { reasoningEffort: "low", outputVerbosity: "automatic" },
  organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
  embeddingModel: "embed:0.6b",
  semanticSearchEnabled: true,
  polishStrength: "minimal",
  taskInstructions: {
    title: "标题指令",
    polish: "只改病句",
    organization: "整理指令"
  },
  protectedTerms: "ThoughtRail"
};

function job(result: Record<string, unknown>, kind: AiJob["kind"]): AiJob {
  return {
    id: "job",
    batchId: "batch",
    documentId: "document",
    documentTitle: "标题",
    documentRank: 0,
    taskRank: 0,
    kind,
    status: "awaiting_review",
    provider: "ollama",
    model: "model",
    options: {},
    sourceContentHash: "hash",
    sourceUpdatedAt: 1,
    sourceTitle: "标题",
    result,
    error: null,
    attemptCount: 1,
    createdAt: 1,
    startedAt: 1,
    finishedAt: 2,
    batchExecutionMode: "review_gated"
  };
}

describe("AI queue helpers", () => {
  it("keeps safe task defaults and snapshots each task model and polish options", () => {
    expect(normalizeAiBatchPreferences({ title: false })).toEqual({
      title: false,
      polish: false,
      organization: true,
      executionMode: "review_gated"
    });
    expect(buildAiJobTasks({
      title: true,
      polish: true,
      organization: true,
      executionMode: "review_gated"
    }, settings)).toEqual([
      {
        kind: "polish",
        provider: "ollama",
        model: "polish:9b",
        options: {
          strength: "minimal",
          generationControls: { reasoningEffort: "low", outputVerbosity: "automatic" },
          promptSnapshot: {
            coreVersion: "polish-core-v1",
            taskInstruction: "只改病句"
          }
        }
      },
      {
        kind: "title",
        provider: "ollama",
        model: "title:4b",
        options: {
          generationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          promptSnapshot: { coreVersion: "title-core-v1", taskInstruction: "标题指令" }
        }
      },
      {
        kind: "organization",
        provider: "ollama",
        model: "tags:4b",
        options: {
          generationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
          promptSnapshot: {
            coreVersion: "organization-core-v1",
            taskInstruction: "整理指令"
          }
        }
      }
    ]);
  });

  it("snapshots independent cloud providers into persistent queue tasks", () => {
    const cloudSettings: OllamaSettings = {
      ...settings,
      titleProvider: "openai",
      titleModel: "gpt-5-mini",
      polishProvider: "claude",
      polishModel: "claude-sonnet-4-5",
      organizationProvider: "gemini",
      organizationModel: "gemini-2.5-flash"
    };
    expect(buildAiJobTasks({
      title: true,
      polish: true,
      organization: true,
      executionMode: "continuous"
    }, cloudSettings).map(({ kind, provider, model }) => ({ kind, provider, model }))).toEqual([
      { kind: "title", provider: "openai", model: "gpt-5-mini" },
      { kind: "polish", provider: "claude", model: "claude-sonnet-4-5" },
      { kind: "organization", provider: "gemini", model: "gemini-2.5-flash" }
    ]);
  });

  it("rejects malformed persisted results instead of casting them into dialogs", () => {
    expect(titleCandidateFromAiJob(job({ candidate: { title: "缺字段" } }, "title"))).toBeNull();
    expect(organizationResultFromAiJob(job({ proposal: {}, preparation: {} }, "organization"))).toBeNull();
  });

  it("blocks review-gated successors until the earlier result is resolved", () => {
    const first = job({}, "polish");
    const second = {
      ...job({}, "title"),
      id: "second",
      taskRank: 1,
      status: "queued" as const
    };
    expect(isAiJobWaitingForReview(second, [first, second])).toBe(true);
    expect(hasClaimableQueuedAiJob([first, second])).toBe(false);
    const resolvedFirst = { ...first, status: "rejected" as const };
    expect(isAiJobWaitingForReview(second, [resolvedFirst, second])).toBe(false);
    expect(hasClaimableQueuedAiJob([resolvedFirst, second])).toBe(true);
  });

  it("reuses a linear review dependency index across queue rows", () => {
    const first = job({}, "polish");
    const second = {
      ...job({}, "title"),
      id: "second",
      taskRank: 1,
      status: "queued" as const
    };
    const later = {
      ...job({}, "organization"),
      id: "later",
      taskRank: 2,
      status: "queued" as const
    };
    const otherDocument = {
      ...second,
      id: "other-document",
      documentId: "other-document",
      documentRank: 1
    };
    const jobs = [first, second, later, otherDocument];
    const reviewGateIndex = buildAiReviewGateIndex(jobs);

    expect(isAiJobWaitingForReviewWithIndex(second, reviewGateIndex)).toBe(true);
    expect(isAiJobWaitingForReviewWithIndex(later, reviewGateIndex)).toBe(true);
    expect(isAiJobWaitingForReviewWithIndex(otherDocument, reviewGateIndex)).toBe(false);
  });

  it("keeps another document claimable while the first document waits for review", () => {
    const first = job({}, "polish");
    const blockedFirstTitle = {
      ...job({}, "title"),
      id: "first-title",
      taskRank: 1,
      status: "queued" as const
    };
    const secondPolish = {
      ...job({}, "polish"),
      id: "second-polish",
      documentId: "second-document",
      documentRank: 1,
      status: "queued" as const
    };
    const jobs = [first, blockedFirstTitle, secondPolish];

    expect(isAiJobWaitingForReview(blockedFirstTitle, jobs)).toBe(true);
    expect(isAiJobWaitingForReview(secondPolish, jobs)).toBe(false);
    expect(nextClaimableQueuedAiJob(jobs)?.id).toBe("second-polish");
    expect(hasClaimableQueuedAiJob(jobs)).toBe(true);
  });

  it("orders safe bulk metadata application before title and excludes polish", () => {
    const title = job({
      candidate: {
        title: "新标题",
        reason: "概括",
        confidence: 0.9,
        model: "model",
        elapsedMs: 1,
        inputTruncated: false
      }
    }, "title");
    const organization = {
      ...job({
        proposal: {
          documentType: "灵感碎片",
          seriesName: null,
          tags: ["雨夜"],
          reason: "主题",
          confidence: 0.8,
          model: "model"
        },
        preparation: {
          snapshotToken: "a".repeat(64),
          document: { id: "document", body: "正文" }
        }
      }, "organization"),
      id: "organization",
      batchId: "later-batch",
      taskRank: 2,
      createdAt: 2
    };
    const polish = { ...job({}, "polish"), id: "polish", taskRank: 1 };
    expect(bulkApplicableAiJobs([title, polish, organization]).map((item) => item.id)).toEqual([
      "organization",
      "job"
    ]);
  });

  it("reverses batch display direction without changing document or task execution order", () => {
    const oldFirst = { ...job({}, "title"), id: "old-first", batchId: "batch-old", createdAt: 1 };
    const oldSecond = {
      ...oldFirst,
      id: "old-second",
      documentId: "second-document",
      documentRank: 1
    };
    const newer = { ...job({}, "title"), id: "new", batchId: "batch-new", createdAt: 2 };
    expect(sortAiQueueJobsForView([oldSecond, newer, oldFirst], "newest").map(({ id }) => id))
      .toEqual(["new", "old-first", "old-second"]);
    expect(sortAiQueueJobsForView([oldSecond, newer, oldFirst], "oldest").map(({ id }) => id))
      .toEqual(["old-first", "old-second", "new"]);
    expect(normalizeAiQueueViewOrder("unexpected")).toBe("newest");
  });
});
