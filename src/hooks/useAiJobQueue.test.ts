// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import * as vault from "../services/vault";
import * as windowing from "../services/windowing";
import { isAiJobAttemptStillRunning, useAiJobQueue } from "./useAiJobQueue";
import type { AiJob } from "../types";

describe("AI queue window-close attempt checks", () => {
  const ownedAttempt = { id: "job-id", attemptCount: 2 };

  it("blocks closing only while this window's exact attempt is still running", () => {
    expect(isAiJobAttemptStillRunning({
      ...ownedAttempt,
      status: "running"
    }, ownedAttempt)).toBe(true);
  });

  it("treats a newer running attempt as proof that this window's attempt stopped", () => {
    expect(isAiJobAttemptStillRunning({
      id: ownedAttempt.id,
      attemptCount: 3,
      status: "running"
    }, ownedAttempt)).toBe(false);
  });

  it("treats a resolved or missing job as stopped", () => {
    expect(isAiJobAttemptStillRunning({
      ...ownedAttempt,
      status: "failed"
    }, ownedAttempt)).toBe(false);
    expect(isAiJobAttemptStillRunning(undefined, ownedAttempt)).toBe(false);
  });
});

it.each([false, true])("does not restore or block the runner after another window deletes an active task (failure=%s)", async failure => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const job: AiJob = { id:"job", batchId:"batch", documentId:"doc", documentTitle:"测试", documentRank:0, taskRank:0,
    kind:"title", status:"queued", provider:"ollama", model:"test", options:{}, sourceContentHash:null,
    sourceTitle:null, sourceUpdatedAt:null, result:null, error:null, attemptCount:0, createdAt:1, startedAt:null,
    finishedAt:null, batchExecutionMode:"continuous" };
  let jobs = [job], resolve!: (result: Record<string, unknown>) => void, reject!: (error: Error) => void;
  const execute = vi.fn(() => new Promise<Record<string, unknown>>((done, fail) => { resolve=done; reject=fail; }));
  vi.spyOn(vault,"recoverInterruptedVaultAiJobs").mockResolvedValue(0);
  vi.spyOn(vault,"listVaultAiQueue").mockImplementation(async()=>({paused:false,jobs}));
  vi.spyOn(vault,"claimNextVaultAiJob").mockImplementation(async()=>{
    jobs=[{...job,status:"running",attemptCount:1}]; return {job:jobs[0],document:{id:"doc",body:"正文"}} as Awaited<ReturnType<typeof vault.claimNextVaultAiJob>>;
  });
  const complete=vi.spyOn(vault,"completeVaultAiJob"), fail=vi.spyOn(vault,"failVaultAiJob");
  vi.spyOn(windowing,"listenForVaultChanges").mockResolvedValue(()=>{});
  vi.spyOn(windowing,"broadcastVaultChange").mockResolvedValue();
  let queue!: ReturnType<typeof useAiJobQueue>;
  const root=createRoot(document.createElement("div"));
  function Probe(){queue=useAiJobQueue({enabled:true,canRun:true,canRunJob:()=>true,beforeClaim:async()=>true,execute});return null;}
  try {
    await act(async()=>root.render(createElement(Probe))); expect(execute).toHaveBeenCalledTimes(1);
    jobs=[]; await act(async()=>{await queue.refresh();});
    await act(async()=>{ if(failure) reject(new Error("任务已取消")); else resolve({candidate:{title:"迟到结果"}}); });
    expect(complete).not.toHaveBeenCalled(); expect(fail).not.toHaveBeenCalled();
    expect(queue.jobs).toEqual([]); expect(queue.error).toBeNull(); expect(queue.processing).toBe(false);
  } finally { await act(async()=>root.unmount()); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it("only exposes a usable notification snapshot after a successful queue read", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(vault, "recoverInterruptedVaultAiJobs").mockResolvedValue(0);
  const list = vi.spyOn(vault, "listVaultAiQueue").mockRejectedValue(new Error("read failed"));
  vi.spyOn(windowing, "listenForVaultChanges").mockResolvedValue(() => undefined);
  const root = createRoot(document.createElement("div"));
  let queue!: ReturnType<typeof useAiJobQueue>;
  function Probe({ enabled }: { enabled: boolean }) {
    queue = useAiJobQueue({
      enabled, libraryBindingKey: "library:1", canRun: false,
      canRunJob: () => false, beforeClaim: async () => true, execute: async () => ({})
    });
    return null;
  }
  try {
    await act(async () => root.render(createElement(Probe, { enabled: false })));
    expect(queue.loading).toBe(false);
    expect(queue.hasSnapshot).toBe(false);
    await act(async () => root.render(createElement(Probe, { enabled: true })));
    expect(queue.loading).toBe(false);
    expect(queue.error).toContain("read failed");
    expect(queue.hasSnapshot).toBe(false);
    list.mockResolvedValue({ paused: false, jobs: [] });
    await act(async () => { await queue.refresh(); });
    expect(queue.hasSnapshot).toBe(true);
    expect(queue.jobs).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it("hides queued document previews immediately and rejects stale snapshots in the bound library", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const job: AiJob = {
    id: "job", batchId: "batch", documentId: "doc", documentTitle: "合成队列标题", documentRank: 0,
    taskRank: 0, kind: "title", status: "awaiting_review", provider: "ollama", model: "test",
    options: {}, sourceContentHash: null, sourceTitle: null, sourceUpdatedAt: null,
    result: { title: "合成候选" }, error: null, attemptCount: 1, createdAt: 0, startedAt: 1,
    finishedAt: 2, batchExecutionMode: "continuous",
  };
  vi.spyOn(vault, "recoverInterruptedVaultAiJobs").mockResolvedValue(0);
  vi.spyOn(vault, "listVaultAiQueue").mockResolvedValue({ paused: false, jobs: [job] });
  vi.spyOn(windowing, "listenForVaultChanges").mockResolvedValue(() => {});
  const root = createRoot(document.createElement("div"));
  let queue!: ReturnType<typeof useAiJobQueue>;
  function Probe() {
    queue = useAiJobQueue({ enabled: true, libraryBindingKey: "fixture:1", canRun: false,
      canRunJob: () => false, beforeClaim: async () => true, execute: async () => ({}) });
    return null;
  }
  const change = (libraryId: string, hidden: boolean) => window.dispatchEvent(new CustomEvent(
    "thoughtrail:privacy-changed", { detail: { libraryId, documentId: job.documentId, hidden } },
  ));
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { change("other", true); });
    expect(queue.jobs).toEqual([job]);
    await act(async () => { change("fixture", true); });
    expect(queue.jobs).toEqual([]);
    await act(async () => { await queue.refresh(); });
    expect(queue.jobs).toEqual([]);
    await act(async () => { change("fixture", false); });
    expect(queue.jobs).toEqual([job]);
  } finally {
    await act(async () => root.unmount());
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
