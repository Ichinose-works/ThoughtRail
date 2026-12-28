import { describe, expect, it } from "vitest";
import type { AiJob } from "../types";
import {
  AI_PROMPT_SPECS,
  aiPromptSnapshot,
  aiPromptSnapshotFromJob,
  normalizeAiTaskInstructions
} from "./aiPrompts";

function queuedJob(options: Record<string, unknown>, kind: AiJob["kind"]): AiJob {
  return {
    id: "job",
    batchId: "batch",
    documentId: "document",
    documentTitle: "标题",
    documentRank: 0,
    taskRank: 0,
    kind,
    status: "queued",
    provider: "ollama",
    model: "model",
    options,
    sourceContentHash: null,
    sourceUpdatedAt: null,
    sourceTitle: null,
    result: null,
    error: null,
    attemptCount: 0,
    createdAt: 1,
    startedAt: null,
    finishedAt: null,
    batchExecutionMode: "continuous"
  };
}

describe("AI prompt layering", () => {
  it("migrates legacy polish preferences without exposing the core contract", () => {
    const instructions = normalizeAiTaskInstructions(null, "保留短句");
    expect(instructions.polish).toBe("保留短句");
    expect(instructions.title).toBe(AI_PROMPT_SPECS.title.defaultInstruction);
  });

  it("keeps the enqueued core version and instruction independent from later settings", () => {
    const stored = aiPromptSnapshot("title", "强调地点");
    const job = queuedJob({ promptSnapshot: stored }, "title");
    expect(aiPromptSnapshotFromJob(job)).toEqual(stored);
    expect(aiPromptSnapshotFromJob(job).taskInstruction).not.toBe(
      AI_PROMPT_SPECS.title.defaultInstruction
    );
  });

  it("recovers the old polish snapshot without requiring a preview-only representation", () => {
    expect(aiPromptSnapshotFromJob(
      queuedJob({ personalPrompt: "保留口语" }, "polish")
    )).toEqual({
      coreVersion: "polish-core-v1",
      taskInstruction: "保留口语"
    });
  });
});
