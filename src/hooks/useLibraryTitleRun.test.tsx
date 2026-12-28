// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { cancelAiTask, generateAiTitle, listOllamaModels } from "../services/ai";
import { getVaultDocument } from "../services/vault";
import { broadcastVaultChange } from "../services/windowing";
import type { OllamaModel, ThoughtDocument, TitleCandidate } from "../types";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import { libraryTitleRunActive, libraryTitleRunLockName, markLocalLibraryTitleRun } from "../utils/libraryTitleRunLock";
import { libraryTitleTargets, useLibraryTitleRun, type SampleLibraryTitle } from "./useLibraryTitleRun";
import { useProposedTitles } from "./useProposedTitles";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../services/ai", () => ({ generateAiTitle: vi.fn(), cancelAiTask: vi.fn(), listOllamaModels: vi.fn() }));
vi.mock("../services/vault", () => ({ getVaultDocument: vi.fn() }));
vi.mock("../services/windowing", () => ({ broadcastVaultChange: vi.fn() }));

const LIBRARY = "library-a";
const MODELS: OllamaModel[] = [{ name: "qwen3:4b", size: 1, parameterSize: null, quantizationLevel: null, capabilities: ["completion"] }];

function documentFixture(id: string, updatedAt: number, extra: Partial<ThoughtDocument> = {}): ThoughtDocument {
  return {
    id, title: "", titleOrigin: "temporary", body: `${id} 的正文`, folderId: "inbox", kind: "idea", tags: [],
    updatedLabel: "", sequence: 0, updatedAt, viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }, ...extra
  };
}

type Pending = { taskId: string; id: string; resolve: (title: string) => void; reject: (error: unknown) => void };

let root: Root | undefined;
let vault: Map<string, ThoughtDocument>;
let stored: [string, string][];
let requests: Pending[];
let autoTitle: boolean;
let titleFailure: string | null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vault = new Map();
  stored = [];
  requests = [];
  autoTitle = false;
  titleFailure = null;
  vi.mocked(getVaultDocument).mockImplementation(async id => {
    const doc = vault.get(id);
    if (!doc) throw new Error("文档不存在");
    return { ...doc };
  });
  vi.mocked(invoke).mockImplementation(async (command: string, args?: unknown) => {
    if (command === "store_proposed_title") {
      const { documentId, title } = args as { documentId: string; title: string };
      stored.push([documentId, title]);
      vault.set(documentId, { ...vault.get(documentId)!, proposedTitle: title });
      return true;
    }
    if (command === "system_idle_seconds") return 120;
    throw new Error(`unexpected ${command}`);
  });
  vi.mocked(listOllamaModels).mockResolvedValue(MODELS);
  vi.mocked(generateAiTitle).mockImplementation((taskId, source) => new Promise<TitleCandidate>((resolve, reject) => {
    const candidate = (title: string) => ({ title, reason: "", confidence: 1, model: "qwen3:4b", elapsedMs: 1, inputTruncated: false });
    if (titleFailure) return reject(new Error(titleFailure));
    if (autoTitle) return resolve(candidate(`标题-${source.documentId}`));
    requests.push({ taskId, id: source.documentId, resolve: title => resolve(candidate(title)), reject });
  }));
  vi.mocked(cancelAiTask).mockImplementation(async taskId => {
    const request = requests.find(item => item.taskId === taskId);
    request?.reject(new Error("AI 任务已取消，可以重新生成"));
    return !!request;
  });
  vi.mocked(broadcastVaultChange).mockResolvedValue();
});

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  Reflect.deleteProperty(navigator, "locks");
  markLocalLibraryTitleRun(LIBRARY, false);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function mountRun(documents: ThoughtDocument[], extra: { busy?: boolean; baseUrl?: string } = {}) {
  for (const doc of documents) vault.set(doc.id, doc);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const refresh = vi.fn(async () => undefined);
  const notify = vi.fn();
  const reportError = vi.fn();
  const options = { busy: !!extra.busy };
  let api!: ReturnType<typeof useLibraryTitleRun>;
  function Probe() {
    api = useLibraryTitleRun({ libraryId: LIBRARY, documents, settings: { ...DEFAULT_OLLAMA_SETTINGS, baseUrl: extra.baseUrl ?? DEFAULT_OLLAMA_SETTINGS.baseUrl },
      models: MODELS, busy: options.busy, refresh, notify, reportError });
    return null;
  }
  const render = () => act(async () => root!.render(<StrictMode><Probe /></StrictMode>));
  await render();
  return {
    get api() { return api; }, refresh, notify, reportError,
    setBusy: async (busy: boolean) => { options.busy = busy; await render(); }
  };
}

/** A Web Locks stand-in shared by every "window" of a test. */
function installLocks() {
  const held = new Map<string, Promise<void>>();
  const locks = {
    async request(name: string, options: { ifAvailable?: boolean }, callback: (lock: unknown) => unknown) {
      if (options.ifAvailable && held.has(name)) return callback(null);
      while (held.has(name)) await held.get(name);
      let release!: () => void;
      held.set(name, new Promise<void>(resolve => { release = resolve; }));
      try { return await callback({ name }); }
      finally { held.delete(name); release(); }
    },
    async query() { return { held: [...held.keys()].map(name => ({ name })) }; }
  };
  Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  return locks;
}

describe("library-wide title scope", () => {
  it("includes only visible untitled documents that can take a proposal, most recently modified first", () => {
    const documents = [
      documentFixture("old", 1),
      documentFixture("newest", 30),
      documentFixture("middle", 20),
      documentFixture("manual", 40, { titleOrigin: "manual", title: "已命名" }),
      documentFixture("locked", 41, { titleLocked: true }),
      documentFixture("proposed", 42, { proposedTitle: "已有拟题" }),
      documentFixture("blank", 43, { body: "  \n" }),
      documentFixture("trashed", 44, { status: "trashed" }),
      documentFixture("draft", 45, { isDraft: true }),
      documentFixture("hidden", 46, { draftVisible: false })
    ];
    expect(libraryTitleTargets(documents)).toEqual(["newest", "middle", "old"]);
  });
});

describe("library-wide title run", () => {
  it("titles documents in order and reports progress", async () => {
    const run = await mountRun([documentFixture("a", 1), documentFixture("b", 3), documentFixture("c", 2)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests.map(item => item.id)).toEqual(["b"]));
    expect(run.api.view).toMatchObject({ status: "running", total: 3, titled: 0 });
    await act(async () => requests[0].resolve("乙"));
    await vi.waitFor(() => expect(requests.map(item => item.id)).toEqual(["b", "c"]));
    expect(run.api.view).toMatchObject({ titled: 1, total: 3 });
    await act(async () => requests[1].resolve("丙"));
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await act(async () => requests[2].resolve("甲"));
    await act(async () => finished);
    expect(stored).toEqual([["b", "乙"], ["c", "丙"], ["a", "甲"]]);
    expect(run.api.view).toBeNull();
    expect(run.api.result).toEqual({ summary: "全库拟题完成：已拟 3 篇", titled: 3 });
    expect(run.notify).not.toHaveBeenCalledWith(expect.stringContaining("全库拟题完成"));
    expect(vi.mocked(generateAiTitle).mock.calls[0].slice(2, 4)).toEqual(["ollama", "http://127.0.0.1:11434/"]);
  });

  it("pause interrupts the current request at once; continue redoes it and the rest", async () => {
    const run = await mountRun([documentFixture("a", 2), documentFixture("b", 1)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const interrupted = requests[0];
    await act(async () => run.api.pause());
    expect(run.api.view).toMatchObject({ status: "paused", titled: 0 });
    await vi.waitFor(() => expect(cancelAiTask).toHaveBeenCalledWith(interrupted.taskId));
    // Nothing is stored or requested while paused, even if the late result arrives.
    interrupted.resolve("迟到的标题");
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(stored).toEqual([]);
    expect(requests).toHaveLength(1);

    await act(async () => run.api.resume());
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1].id).toBe("a");
    expect(requests[1].taskId).not.toBe(interrupted.taskId);
    expect(run.api.view).toMatchObject({ status: "running" });
    await act(async () => requests[1].resolve("甲"));
    await vi.waitFor(() => expect(requests).toHaveLength(3));
    await act(async () => requests[2].resolve("乙"));
    await act(async () => finished);
    expect(stored).toEqual([["a", "甲"], ["b", "乙"]]);
  });

  it("does not start a request when paused while the document is being read", async () => {
    let readDocument!: () => void;
    vi.mocked(getVaultDocument).mockImplementationOnce(id => new Promise(resolve => {
      readDocument = () => resolve({ ...vault.get(id)! });
    }));
    const run = await mountRun([documentFixture("a", 1)]);
    await act(async () => { void run.api.start(); });
    await vi.waitFor(() => expect(getVaultDocument).toHaveBeenCalledOnce());
    await act(async () => run.api.pause());
    await act(async () => readDocument());
    expect(generateAiTitle).not.toHaveBeenCalled();
    expect(run.api.view).toMatchObject({ status: "paused", titled: 0 });
    autoTitle = true;
    await act(async () => run.api.resume());
    await vi.waitFor(() => expect(run.api.view).toBeNull());
    expect(stored).toEqual([["a", "标题-a"]]);
  });

  it("stop ends the run and keeps the titles already written", async () => {
    const run = await mountRun([documentFixture("a", 3), documentFixture("b", 2), documentFixture("c", 1)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => requests[0].resolve("甲"));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    await act(async () => { run.api.stop(); await finished; });
    expect(stored).toEqual([["a", "甲"]]);
    expect(requests).toHaveLength(2);
    expect(cancelAiTask).toHaveBeenCalledWith(requests[1].taskId);
    expect(run.api.view).toBeNull();
    expect(run.api.result).toEqual({ summary: "已停止全库拟题：已拟 1 篇", titled: 1 });
    await act(async () => run.api.dismissResult());
    expect(run.api.result).toBeNull();
  });

  it("a library switch that remounts the editor hands the summary to the next instance as a plain notice", async () => {
    const run = await mountRun([documentFixture("a", 3), documentFixture("b", 2)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => requests[0].resolve("甲"));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    // The window's editor is keyed by library: switching unmounts it and mounts a new one.
    await act(async () => root!.unmount());
    const next = createRoot(document.body.appendChild(document.createElement("div")));
    const notify = vi.fn();
    function Next() {
      useLibraryTitleRun({ libraryId: "library-b", documents: [], settings: DEFAULT_OLLAMA_SETTINGS, models: MODELS, busy: false,
        refresh: async () => undefined, notify, reportError: vi.fn() });
      return null;
    }
    await act(async () => next.render(<StrictMode><Next /></StrictMode>));
    await act(async () => finished);
    expect(stored).toEqual([["a", "甲"]]);
    expect(notify).toHaveBeenCalledWith("已切换库，上一库的全库拟题已停止：已拟 1 篇");
    expect(run.notify).not.toHaveBeenCalledWith(expect.stringContaining("全库拟题"));
    await act(async () => next.unmount());
  });

  it("keeps a switched run's summary until the next instance mounts", async () => {
    const run = await mountRun([documentFixture("a", 3)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => { root!.unmount(); await finished; });
    const next = createRoot(document.body.appendChild(document.createElement("div")));
    const notify = vi.fn();
    function Next() {
      useLibraryTitleRun({ libraryId: "library-b", documents: [], settings: DEFAULT_OLLAMA_SETTINGS, models: MODELS, busy: false,
        refresh: async () => undefined, notify, reportError: vi.fn() });
      return null;
    }
    await act(async () => next.render(<Next />));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("已切换库，上一库的全库拟题已停止：已拟 0 篇");
    await act(async () => next.unmount());
  });

  it("stop also ends a paused run", async () => {
    const run = await mountRun([documentFixture("a", 2), documentFixture("b", 1)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => run.api.pause());
    await act(async () => { run.api.stop(); await finished; });
    expect(run.api.view).toBeNull();
    expect(stored).toEqual([]);
    // Nothing was written, so a plain notice replaces the result card.
    expect(run.api.result).toBeNull();
    expect(run.notify).toHaveBeenLastCalledWith("已停止全库拟题：已拟 0 篇");
  });

  it("skips documents that were titled or edited since the run started", async () => {
    const a = documentFixture("a", 3), b = documentFixture("b", 2), c = documentFixture("c", 1);
    const run = await mountRun([a, b, c]);
    vault.set("a", { ...a, titleOrigin: "manual", title: "作者刚命名" });
    vault.set("b", { ...b, body: "改过的正文" });
    autoTitle = true;
    await act(async () => run.api.start());
    expect(stored).toEqual([["c", "标题-c"]]);
    expect(run.api.result?.summary).toBe("全库拟题完成：已拟 1 篇，跳过 2 篇");
  });

  it("batches refreshes instead of reloading the library after every title", async () => {
    const documents = Array.from({ length: 7 }, (_, index) => documentFixture(`d${index}`, 100 - index));
    const run = await mountRun(documents);
    autoTitle = true;
    await act(async () => run.api.start());
    expect(stored).toHaveLength(7);
    // First title at once, then a batch of five, then the final one when the run ends.
    expect(vi.mocked(broadcastVaultChange).mock.calls).toEqual([["d0", "title"], [null, "title"], ["d6", "title"]]);
    expect(run.refresh).toHaveBeenCalledTimes(3);
  });

  it("announces a waiting title within the throttle interval", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const run = await mountRun([documentFixture("a", 3), documentFixture("b", 2), documentFixture("c", 1)]);
      let finished!: Promise<void>;
      await act(async () => { finished = run.api.start(); });
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      await act(async () => requests[0].resolve("甲"));
      await vi.waitFor(() => expect(requests).toHaveLength(2));
      await act(async () => requests[1].resolve("乙"));
      // The third request is still running; the second title waits for the interval.
      await vi.waitFor(() => expect(requests).toHaveLength(3));
      expect(broadcastVaultChange).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
      expect(vi.mocked(broadcastVaultChange).mock.calls).toEqual([["a", "title"], ["b", "title"]]);
      expect(run.refresh).toHaveBeenCalledTimes(2);
      await act(async () => { requests[2].resolve("丙"); await finished; });
      expect(vi.mocked(broadcastVaultChange).mock.calls.at(-1)).toEqual(["c", "title"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits while another AI task is running", async () => {
    const run = await mountRun([documentFixture("a", 1)], { busy: true });
    await act(async () => { void run.api.start(); });
    await vi.waitFor(() => expect(run.api.view).toMatchObject({ waiting: true }));
    expect(requests).toHaveLength(0);
    await run.setBusy(false);
    await vi.waitFor(() => expect(requests).toHaveLength(1), { timeout: 3000 });
    // The poll timer publishes outside act; wait for React to render it.
    await vi.waitFor(() => expect(run.api.view).toMatchObject({ waiting: false }));
    await act(async () => requests[0].resolve("甲"));
    await vi.waitFor(() => expect(run.api.view).toBeNull());
  });

  it("pauses with a message after two consecutive failures, then retries them on continue", async () => {
    const run = await mountRun([documentFixture("a", 3), documentFixture("b", 2), documentFixture("c", 1)]);
    titleFailure = "无法连接 Ollama：connection refused";
    await act(async () => { void run.api.start(); });
    await vi.waitFor(() => expect(run.api.view).toMatchObject({ status: "paused" }));
    expect(run.api.view?.message).toContain("连续两篇拟题失败：无法连接 Ollama");
    expect(run.api.view).toMatchObject({ titled: 0, skipped: 0 });
    titleFailure = null;
    autoTitle = true;
    await act(async () => run.api.resume());
    await vi.waitFor(() => expect(run.api.view).toBeNull());
    expect(stored.map(([id]) => id)).toEqual(["a", "b", "c"]);
  });

  it("explains an unreachable or non-local Ollama without starting", async () => {
    vi.mocked(listOllamaModels).mockRejectedValueOnce("无法连接 Ollama：error sending request");
    const run = await mountRun([documentFixture("a", 1)]);
    await act(async () => run.api.start());
    expect(run.reportError).toHaveBeenCalledWith(expect.stringContaining("无法连接本机 Ollama"));
    expect(run.api.view).toBeNull();
    expect(generateAiTitle).not.toHaveBeenCalled();

    vi.mocked(listOllamaModels).mockResolvedValueOnce([]);
    await act(async () => run.api.start());
    expect(run.reportError).toHaveBeenLastCalledWith(expect.stringContaining("没有可用的文字模型"));
  });

  it("requires a local Ollama address", async () => {
    const run = await mountRun([documentFixture("a", 1)], { baseUrl: "https://example.com" });
    await act(async () => run.api.start());
    expect(run.reportError).toHaveBeenCalledWith(expect.stringContaining("需要本机 Ollama 地址"));
    expect(listOllamaModels).not.toHaveBeenCalled();
  });

  it("says when there is nothing to title", async () => {
    const run = await mountRun([documentFixture("a", 1, { titleOrigin: "manual" })]);
    await act(async () => run.api.start());
    expect(run.notify).toHaveBeenCalledWith("全库没有需要拟题的未命名文档");
    expect(listOllamaModels).not.toHaveBeenCalled();
  });

  it("allows one run per library: another window gets a notice instead", async () => {
    const locks = installLocks();
    let releaseOther!: () => void;
    void locks.request(libraryTitleRunLockName(LIBRARY), {}, () => new Promise<void>(resolve => { releaseOther = resolve; }));
    const run = await mountRun([documentFixture("a", 1)]);
    await act(async () => run.api.start());
    expect(run.notify).toHaveBeenCalledWith(expect.stringContaining("另一个窗口进行"));
    expect(listOllamaModels).not.toHaveBeenCalled();
    expect(run.api.view).toBeNull();
    releaseOther();
  });

  it("holds the library run lock while running and paused, and releases it when stopped", async () => {
    installLocks();
    const run = await mountRun([documentFixture("a", 1)]);
    let finished!: Promise<void>;
    await act(async () => { finished = run.api.start(); });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await act(async () => run.api.pause());
    markLocalLibraryTitleRun(LIBRARY, false); // Look only at the lock another window would see.
    expect(await libraryTitleRunActive(LIBRARY)).toBe(true);
    expect(await libraryTitleRunActive()).toBe(true);
    await act(async () => { run.api.stop(); await finished; });
    expect(await libraryTitleRunActive()).toBe(false);
  });

  it("uses the simulated generator only in manual acceptance", async () => {
    const sample = vi.fn<SampleLibraryTitle>(async doc => `模拟-${doc.id}`);
    vi.stubEnv("MODE", "manual-acceptance");
    const run = await mountRun([documentFixture("a", 1)]);
    await act(async () => run.api.start(sample));
    expect(stored).toEqual([["a", "模拟-a"]]);
    expect(listOllamaModels).not.toHaveBeenCalled();
    expect(generateAiTitle).not.toHaveBeenCalled();
    expect(sample.mock.calls[0][1]).toBeInstanceOf(AbortSignal);
  });

  it("ignores a simulated generator outside manual acceptance", async () => {
    const sample = vi.fn<SampleLibraryTitle>(async () => "模拟");
    autoTitle = true;
    const run = await mountRun([documentFixture("a", 1)]);
    await act(async () => run.api.start(sample));
    expect(sample).not.toHaveBeenCalled();
    expect(stored).toEqual([["a", "标题-a"]]);
  });
});

describe("idle titling during a library-wide run", () => {
  async function mountIdle(documents: ThoughtDocument[], refresh = async () => undefined) {
    for (const doc of documents) vault.set(doc.id, doc);
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    let generate!: ReturnType<typeof useProposedTitles>;
    function Probe() {
      generate = useProposedTitles({ libraryId: LIBRARY, documents, settings: DEFAULT_OLLAMA_SETTINGS, models: MODELS,
        auto: true, busy: false, refresh });
      return null;
    }
    await act(async () => root!.render(<Probe />));
    return (...args: Parameters<typeof generate>) => generate(...args);
  }

  it("keeps single-document and folder titling unchanged: each title is announced and reloaded, even during a run", async () => {
    autoTitle = true;
    const refresh = vi.fn(async () => undefined);
    const generate = await mountIdle([documentFixture("a", 2), documentFixture("b", 1)], refresh);
    markLocalLibraryTitleRun(LIBRARY, true);
    let count = 0;
    await act(async () => { count = await generate(["a", "b"]); });
    expect(count).toBe(2);
    expect(vi.mocked(broadcastVaultChange).mock.calls).toEqual([["a", "title"], ["b", "title"]]);
    expect(refresh).toHaveBeenCalledTimes(2);
    // Automatic (idle) titling of the same documents yields instead.
    vault.set("a", { ...vault.get("a")!, proposedTitle: null });
    await act(async () => { count = await generate(["a"], true); });
    expect(count).toBe(0);
  });
  const idleChecks = () => vi.mocked(invoke).mock.calls.filter(([command]) => command === "system_idle_seconds").length;

  it("yields while a run is active in this window", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      autoTitle = true;
      await mountIdle([documentFixture("a", 1)]);
      markLocalLibraryTitleRun(LIBRARY, true);
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(idleChecks()).toBe(0);
      markLocalLibraryTitleRun(LIBRARY, false);
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(idleChecks()).toBe(1);
      await vi.waitFor(() => expect(stored).toEqual([["a", "标题-a"]]));
    } finally {
      vi.useRealTimers();
    }
  });

  it("yields while another window holds a run lock", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const locks = installLocks();
    let releaseOther!: () => void;
    void locks.request(libraryTitleRunLockName("library-b"), {}, () => new Promise<void>(resolve => { releaseOther = resolve; }));
    try {
      await mountIdle([documentFixture("a", 1)]);
      await act(async () => { await vi.advanceTimersByTimeAsync(30000); });
      expect(idleChecks()).toBe(0);
    } finally {
      releaseOther();
      vi.useRealTimers();
    }
  });
});
