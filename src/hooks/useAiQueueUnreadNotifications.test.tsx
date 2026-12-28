// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AiJob } from "../types";
import {
  AiQueueNotificationSession,
  MAX_AI_QUEUE_READ_ENTRIES,
  MAX_AI_QUEUE_READ_STORAGE_LENGTH,
  aiQueueReadStorageKey,
  decodeAiQueueReadBaseline,
  loadAiQueueReadBaseline
} from "../utils/aiQueueNotificationStorage";
import { useAiQueueUnreadNotifications } from "./useAiQueueUnreadNotifications";

const LIBRARY_A = "11111111-1111-4111-8111-111111111111";
const LIBRARY_B = "22222222-2222-4222-8222-222222222222";
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`;
function job(number: number, overrides: Partial<AiJob> = {}): AiJob {
  return {
    id: id(number), batchId: id(900), documentId: id(901), documentTitle: "测试想法",
    documentRank: 0, taskRank: 0, kind: "title", status: "failed",
    provider: "ollama", model: "test-model", options: {}, sourceContentHash: null,
    sourceUpdatedAt: null, sourceTitle: null, result: null, error: "测试失败",
    attemptCount: 1, createdAt: 1, startedAt: 2, finishedAt: 100,
    batchExecutionMode: "continuous", ...overrides
  };
}

const roots = new Set<Root>();
// Emulate the browser's exclusive lock primitive, not notification state or React.
const lockTails = new Map<string, Promise<unknown>>();
const requestLock = vi.fn((name: string, _options: unknown, write: () => unknown) => {
  const pending = (lockTails.get(name) ?? Promise.resolve()).then(write);
  lockTails.set(name, pending.catch(() => undefined));
  return pending;
});

beforeEach(() => {
  window.localStorage.clear();
  lockTails.clear();
  requestLock.mockClear();
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: requestLock } });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await act(async () => {
    for (const root of roots) root.unmount();
  });
  roots.clear();
  await Promise.all([...lockTails.values()]);
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

interface WindowProps {
  jobs: AiJob[];
  visible: boolean;
  ready: boolean;
  libraryId: string | null;
}
async function mountWindow(initial: Partial<WindowProps> = {}, strict = false) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  let props: WindowProps = { jobs: [job(1)], visible: false, ready: true, libraryId: LIBRARY_A, ...initial };
  let output!: ReturnType<typeof useAiQueueUnreadNotifications>;
  function Probe(current: WindowProps) {
    output = useAiQueueUnreadNotifications(current.jobs, current.visible, current.ready, current.libraryId);
    return <output>{output.unreadCount}</output>;
  }
  async function render(update: Partial<WindowProps> = {}) {
    props = { ...props, ...update };
    await act(async () => {
      const content = <Probe {...props} />;
      root.render(strict ? <StrictMode>{content}</StrictMode> : content);
    });
    await output.flushReadBaseline();
  }
  await render();
  return {
    render,
    acknowledge: async (jobId: string) => {
      await act(async () => { output.acknowledgeJob(jobId); await output.flushReadBaseline(); });
    },
    count: () => Number(container.textContent),
    close: async () => {
      await output.flushReadBaseline();
      await act(async () => root.unmount());
      roots.delete(root);
    }
  };
}

describe("persistent AI unread notifications in real React windows", () => {
  it("synchronizes one task detail to existing windows without clearing another document", async () => {
    const jobs = [job(1), job(2, { documentId: id(902) })];
    const a = await mountWindow({ jobs }, true);
    const b = await mountWindow({ jobs }, true);
    await a.acknowledge(id(1));
    expect([a.count(), b.count()]).toEqual([1, 1]);
    expect((await mountWindow({ jobs })).count()).toBe(1);
    await a.render({ jobs: [{ ...jobs[0], attemptCount: 2, finishedAt: 200 }, jobs[1]] });
    expect(a.count()).toBe(2);
  });

  it("does not restore viewed failures and candidates after closing all windows and restarting", async () => {
    const jobs = [job(1), job(2, { status: "awaiting_review" })];
    const first = await mountWindow({ jobs });
    expect(first.count()).toBe(2);
    await first.render({ visible: true });
    expect(first.count()).toBe(0);
    await first.close();
    const restarted = await mountWindow({ jobs });
    expect(restarted.count()).toBe(0);
  });

  it("clears B after A views and lets a new C inherit the saved baseline", async () => {
    const a = await mountWindow();
    const b = await mountWindow();
    expect([a.count(), b.count()]).toEqual([1, 1]);
    await a.render({ visible: true });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", {
      key: aiQueueReadStorageKey(LIBRARY_A),
      newValue: localStorage.getItem(aiQueueReadStorageKey(LIBRARY_A))
    })); });
    await b.render({ jobs: [job(1)] });
    expect([a.count(), b.count()]).toEqual([0, 0]);
    const c = await mountWindow();
    expect(c.count()).toBe(0);
    await b.close();
    await a.close();
    await c.close();
    expect((await mountWindow()).count()).toBe(0);
  });

  it("receives shared reads even before B's initial queue request resolves", async () => {
    const a = await mountWindow();
    const b = await mountWindow({ jobs: [], ready: false });
    await a.render({ visible: true });
    await b.render({ jobs: [job(1)], ready: true });
    expect(b.count()).toBe(0);
  });

  it("never lets delayed old read events acknowledge a newer result, including another library", async () => {
    const a = await mountWindow(), b = await mountWindow();
    await a.acknowledge(id(1));
    const old = localStorage.getItem(aiQueueReadStorageKey(LIBRARY_A));
    await b.render({ jobs: [job(1, { attemptCount: 2, finishedAt: 200 })] });
    expect(b.count()).toBe(1);
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: aiQueueReadStorageKey(LIBRARY_A), newValue: old })); });
    expect(b.count()).toBe(1);
    await b.acknowledge(id(1));
    expect(b.count()).toBe(0);
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: aiQueueReadStorageKey(LIBRARY_A), newValue: old })); });
    expect(b.count()).toBe(0);
    const other = await mountWindow({ libraryId: LIBRARY_B, jobs: [job(1, { attemptCount: 2, finishedAt: 200 })] });
    expect(other.count()).toBe(1);
  });

  it("notifies a retry's new failure after restart even if the clock goes backwards", async () => {
    const viewed = await mountWindow({ visible: true });
    await viewed.close();
    const retried = await mountWindow({ jobs: [job(1, { attemptCount: 2, finishedAt: 50 })] });
    expect(retried.count()).toBe(1);
    await retried.render({ visible: true });
    await retried.close();
    expect((await mountWindow({ jobs: [job(1, { attemptCount: 2, finishedAt: 50 })] })).count()).toBe(0);
  });

  it("notifies new candidates and completions, including those created while closed", async () => {
    const first = await mountWindow({ jobs: [], visible: true });
    await first.close();
    const jobs = [job(1, { status: "awaiting_review" }), job(2, { status: "applied" })];
    const next = await mountWindow({ jobs });
    expect(next.count()).toBe(2);
    await next.render({ visible: true });
    await next.render({ visible: false, jobs: [
      job(1, { status: "applied" }), // Same attempt and completion time, different state.
      job(2, { status: "applied", finishedAt: 200 }) // Different completion version.
    ] });
    expect(next.count()).toBe(2);
  });

  it("never mixes the same job UUID between libraries or during a library switch", async () => {
    const a = await mountWindow({ visible: true });
    const b = await mountWindow({ libraryId: LIBRARY_B });
    expect([a.count(), b.count()]).toEqual([0, 1]);
    await a.render({ libraryId: LIBRARY_B, visible: false });
    expect(a.count()).toBe(1);
    await a.render({ libraryId: LIBRARY_A });
    expect(a.count()).toBe(0);
  });

  it("cleans removed history even in a window that never read that job", async () => {
    const a = await mountWindow();
    const b = await mountWindow({ visible: true });
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toHaveProperty(id(1));
    await a.render({ jobs: [] });
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toEqual({});
    expect(a.count()).toBe(0);
    await b.render({ jobs: [] });
    expect(b.count()).toBe(0);
  });

  it("does not prune on loading/error placeholders and prunes only after a successful empty read", async () => {
    const first = await mountWindow({ visible: true });
    await first.close();
    const waiting = await mountWindow({ jobs: [], ready: false });
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toHaveProperty(id(1));
    await waiting.render({ jobs: [], ready: false });
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toHaveProperty(id(1));
    await waiting.render({ jobs: [], ready: true });
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toEqual({});
  });

  it("keeps counts idempotent during StrictMode effect replay, rerenders and remounts", async () => {
    const jobs = [job(1), job(2, { status: "awaiting_review" })];
    const first = await mountWindow({ jobs }, true);
    expect(first.count()).toBe(2);
    await first.render({ jobs: [...jobs] });
    expect(first.count()).toBe(2);
    await first.render({ visible: true });
    await first.close();
    const remounted = await mountWindow({ jobs }, true);
    expect(remounted.count()).toBe(0);
    await remounted.render({ jobs: [...jobs, job(3)] });
    expect(remounted.count()).toBe(1);
    await remounted.render({ jobs: [...jobs, job(3)] });
    expect(remounted.count()).toBe(1);
  });

  it("preserves first-install compatibility for old applied history only", async () => {
    const initial = await mountWindow({ jobs: [job(1, { status: "applied" }), job(2)] });
    expect(initial.count()).toBe(1);
    await initial.close();
    const restarted = await mountWindow({ jobs: [job(1, { status: "applied" }), job(2)] });
    expect(restarted.count()).toBe(1);
  });

  it("keeps live notifications working if persistent storage cannot be read or written", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("read blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const app = await mountWindow();
    expect(app.count()).toBe(1);
    await app.render({ visible: true });
    expect(app.count()).toBe(0);
    await app.render({ visible: false, jobs: [job(1, { attemptCount: 2 })] });
    expect(app.count()).toBe(1);
  });
});

describe("AI read baseline merge and bounded decoding", () => {
  it("merges concurrent window deltas and prevents late old versions from rolling back progress", async () => {
    const a = new AiQueueNotificationSession(LIBRARY_A);
    const b = new AiQueueNotificationSession(LIBRARY_A);
    a.update([job(1, { attemptCount: 2 })], true);
    b.update([job(2)], true);
    await Promise.all([a.flush(), b.flush()]);
    const stale = new AiQueueNotificationSession(LIBRARY_A);
    stale.update([job(1), job(2)], true);
    await stale.flush();
    const baseline = loadAiQueueReadBaseline(LIBRARY_A);
    expect(baseline.readVersions).toEqual({ [id(1)]: "2:failed:100", [id(2)]: "1:failed:100" });
    expect(new AiQueueNotificationSession(LIBRARY_A).update([job(1, { attemptCount: 2 }), job(2)], false)).toBe(0);
    expect(requestLock).toHaveBeenCalledWith(aiQueueReadStorageKey(LIBRARY_A), expect.any(Object), expect.any(Function));
  });

  it("does not erase a newly read job absent from an older window snapshot", async () => {
    const stale = new AiQueueNotificationSession(LIBRARY_A);
    stale.update([], false);
    await stale.flush();
    const current = new AiQueueNotificationSession(LIBRARY_A);
    current.update([job(1)], true);
    await current.flush();
    stale.update([], false);
    await stale.flush();
    expect(loadAiQueueReadBaseline(LIBRARY_A).readVersions).toHaveProperty(id(1));
  });

  it.each([
    "{", "null", "[]", "{}",
    JSON.stringify({ version: 0, libraryId: LIBRARY_A, readVersions: {} }),
    JSON.stringify({ version: 2, libraryId: LIBRARY_A, readVersions: {} }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_B, readVersions: {} }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_A, readVersions: [] }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_A, readVersions: { [id(1)]: "1:running:100" } }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_A, readVersions: { [id(1)]: 123 } }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_A, readVersions: { invalid: "1:failed:100" } }),
    `{"version":1,"libraryId":"${LIBRARY_A}","readVersions":{"__proto__":"1:failed:100"}}`
  ])("falls back safely for malformed or incompatible data %#", async (raw) => {
    localStorage.setItem(aiQueueReadStorageKey(LIBRARY_A), raw);
    const app = await mountWindow();
    expect(app.count()).toBe(1);
    await app.render({ visible: true });
    await app.close();
    expect((await mountWindow()).count()).toBe(0);
  });

  it("rejects oversized payloads and excessive cursor counts", () => {
    expect(decodeAiQueueReadBaseline(" ".repeat(MAX_AI_QUEUE_READ_STORAGE_LENGTH + 1), LIBRARY_A).initialized).toBe(false);
    const raw = JSON.stringify({ version: 1, libraryId: LIBRARY_A, readVersions:
      Object.fromEntries(Array.from({ length: MAX_AI_QUEUE_READ_ENTRIES + 1 }, (_, index) => [id(index), "1:failed:100"])) });
    expect(decodeAiQueueReadBaseline(raw, LIBRARY_A).initialized).toBe(false);
  });

  it("bounds saved data and never serializes job contents or candidates", async () => {
    const app = new AiQueueNotificationSession(LIBRARY_A);
    const jobs = Array.from({ length: MAX_AI_QUEUE_READ_ENTRIES + 1 }, (_, index) => job(index, {
      finishedAt: index, result: { title: "private candidate" }, documentTitle: "private title"
    }));
    app.update(jobs, true);
    await app.flush();
    const raw = localStorage.getItem(aiQueueReadStorageKey(LIBRARY_A))!;
    expect(Object.keys(loadAiQueueReadBaseline(LIBRARY_A).readVersions)).toHaveLength(MAX_AI_QUEUE_READ_ENTRIES);
    expect(raw.length).toBeLessThan(MAX_AI_QUEUE_READ_STORAGE_LENGTH);
    expect(raw).not.toContain("private");
    expect(new AiQueueNotificationSession(LIBRARY_A).update(jobs, false)).toBe(1);
  });

  it("handles the localStorage getter throwing and unavailable locks without blocking", async () => {
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("disabled"); });
    Object.defineProperty(navigator, "locks", { configurable: true, value: undefined });
    const app = new AiQueueNotificationSession(LIBRARY_A);
    expect(app.update([job(1)], false)).toBe(1);
    expect(app.update([job(1)], true)).toBe(0);
    await expect(app.flush()).resolves.toBeUndefined();
  });

  it("does not block close if lock acquisition rejects or times out", async () => {
    requestLock.mockRejectedValueOnce(new Error("lock timeout"));
    const app = new AiQueueNotificationSession(LIBRARY_A);
    expect(app.update([job(1)], true)).toBe(0);
    await expect(app.flush()).resolves.toBeUndefined();
  });
});
