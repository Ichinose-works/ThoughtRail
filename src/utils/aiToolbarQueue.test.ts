import { describe, expect, it } from "vitest";
import { buildMockDocuments } from "../data/mock";
import type { AiJob } from "../types";
import { canOpenAiTask, captureQueuedPolishSelection, latestDocumentTask, queuedPolishSelection } from "./aiToolbarQueue";

describe("toolbar queue requests", () => {
  it.each(['awaiting_review', 'queued', 'running', 'failed', 'applied'])("allows viewing %s with an empty current body and another task running", status => {
    const document = { ...buildMockDocuments(1)[0], body: '' };
    const candidate = { id: 'review', documentId: document.id, kind: 'title', status, createdAt: 1 } as AiJob;
    const busy = { ...candidate, id: 'other', kind: 'polish', status: 'running' } as AiJob;
    expect(canOpenAiTask(document, latestDocumentTask([busy, candidate], document.id, 'title'), false)).toBe(true);
    expect(canOpenAiTask(document, undefined, false)).toBe(false);
    expect(canOpenAiTask(document, candidate, true)).toBe(false);
  });
  it("retains UTF-16 selection and body baseline across delayed execution and retry", async () => {
    const document = buildMockDocuments(1)[0];
    document.body = "前文🙂选区\n后文";
    document.viewState = { ...document.viewState, anchor: 7, head: 2 };
    const selection = await captureQueuedPolishSelection(document);
    const job = { options: { selection } };
    expect(await queuedPolishSelection(job, document.body)).toEqual({ selectionStart: 2, selectionEnd: 7, originalText: "🙂选区\n" });
    await expect(queuedPolishSelection(job, "新" + document.body)).rejects.toThrow("自提交后已经变化");
    await expect(queuedPolishSelection({ options: { selection: {} } }, document.body)).rejects.toThrow();
    expect(await queuedPolishSelection({ options: {} }, document.body)).toMatchObject({ originalText: document.body });
  });
  it("finds an existing active task, or the latest failure, only for the matching document and kind", () => {
    const failed = { id: "a", documentId: "doc", kind: "polish", status: "failed", createdAt: 10 } as AiJob;
    const queued = { ...failed, id: "b", status: "queued", createdAt: 1 } as AiJob;
    expect(latestDocumentTask([failed, queued], "doc", "polish")).toBe(queued);
    expect(latestDocumentTask([failed], "doc", "polish")).toBe(failed);
    expect(latestDocumentTask([failed], "other", "polish")).toBeUndefined();
    expect(latestDocumentTask([failed], "doc", "title")).toBeUndefined();
  });
});
