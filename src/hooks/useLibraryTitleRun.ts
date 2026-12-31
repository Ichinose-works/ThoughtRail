import { useCallback, useEffect, useRef, useState } from "react";
import { invoke, sourceMessage } from "../services/ipc";
import { cancelAiTask, listOllamaModels } from "../services/ai";
import { getVaultDocument } from "../services/vault";
import { broadcastVaultChange } from "../services/windowing";
import type { OllamaModel, OllamaSettings, ThoughtDocument } from "../types";
import { canProposeTitle } from "../utils/proposedTitleEligibility";
import { libraryTitleRunActive, libraryTitleRunLockName, markLocalLibraryTitleRun } from "../utils/libraryTitleRunLock";
import { localTitle, localTitleEndpoint, localTitleModel, PROPOSED_TITLE_LOCK } from "./useProposedTitles";
import { untranslated } from "../i18n/runtime";

/** Written titles are announced and reloaded at most this often, or once this many are waiting. */
export const LIBRARY_TITLE_FLUSH_MS = 2000;
export const LIBRARY_TITLE_FLUSH_BATCH = 5;
const BUSY_POLL_MS = 1000;
const HEALTH_TIMEOUT_MS = 10000;
const ANOTHER_WINDOW = "本库已有全库拟题在另一个窗口进行，可在那个窗口暂停或停止";

/** Simulated title generator, used only in manual acceptance. */
export type SampleLibraryTitle = (doc: ThoughtDocument, signal: AbortSignal) => Promise<string>;

export interface LibraryTitleRunView {
  status: "running" | "paused";
  total: number;
  titled: number;
  /** Skipped and failed documents. */
  skipped: number;
  waiting: boolean;
  simulated: boolean;
  message?: string;
}

/** Summary kept after a run that wrote titles, until the author closes it. */
export interface LibraryTitleRunResult {
  summary: string;
  titled: number;
}

interface Options {
  libraryId?: string;
  documents: ThoughtDocument[];
  settings: OllamaSettings;
  models: OllamaModel[];
  busy: boolean;
  refresh: () => Promise<unknown>;
  notify: (message: string | null, persistent?: boolean) => void;
  reportError: (message: string) => void;
}

interface Run {
  library: string;
  queue: string[];
  total: number;
  titled: number;
  skipped: number;
  failed: number;
  lastError?: string;
  status: "running" | "paused";
  resuming: boolean;
  stopped: boolean;
  waiting: boolean;
  message?: string;
  model?: string;
  sample?: SampleLibraryTitle;
  step?: AbortController;
  wake?: () => void;
  pending: Set<string>;
  lastFlush: number;
  flushTimer?: number;
  flushing: Promise<void>;
}

/** Visible untitled documents that can receive a proposal, most recently modified first. */
export function libraryTitleTargets(documents: readonly ThoughtDocument[]) {
  return documents.filter(doc => doc.draftVisible !== false && canProposeTitle(doc))
    .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
    .map(doc => doc.id);
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const abortError = () => new DOMException("已暂停", "AbortError");

function withTimeout<T>(promise: Promise<T>, ms: number) {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("连接超时")), ms);
    promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
  });
}

function sleep(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const stop = () => { clearTimeout(timer); reject(abortError()); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Rejects as soon as the signal aborts; the original promise settles on its own. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal) {
  promise.catch(() => undefined);
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const stop = () => reject(abortError());
    signal.addEventListener("abort", stop, { once: true });
    promise.then(
      value => { signal.removeEventListener("abort", stop); resolve(value); },
      error => { signal.removeEventListener("abort", stop); reject(error); }
    );
  });
}

/** Cancels the native request; it may not be registered yet, so retry until it ends. */
async function cancelLocalRequest(taskId: string, request: Promise<unknown>) {
  let settled = false;
  request.then(() => { settled = true; }, () => { settled = true; });
  for (let attempt = 0; attempt < 20 && !settled; attempt++) {
    if (await cancelAiTask(taskId).catch(() => false)) return;
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

/** Checks the local Ollama service and title model before a run starts or continues. */
export async function prepareLocalTitleModel(settings: OllamaSettings) {
  let endpoint: string;
  try { endpoint = localTitleEndpoint(settings); }
  catch { throw new Error("为全库拟题需要本机 Ollama 地址（例如 http://localhost:11434），请在 AI 设置中检查。"); }
  let models: OllamaModel[];
  try { models = await withTimeout(listOllamaModels(endpoint), HEALTH_TIMEOUT_MS); }
  catch (error) { throw new Error(`无法连接本机 Ollama（${errorText(error)}）。请确认 Ollama 已启动后再试。`); }
  const model = localTitleModel(settings, models);
  if (!model) throw new Error("本机 Ollama 没有可用的文字模型，请先在 AI 设置中选择或下载模型。");
  if (!models.some(item => item.name === model)) throw new Error(`本机 Ollama 中找不到拟题模型 ${model}，请在 AI 设置中重新选择。`);
  return model;
}

/**
 * Proposes titles for every untitled document of the library, one at a time.
 * Pausing interrupts the current request; continuing processes what remains.
 * One run per library: the run lock is held until it finishes or stops.
 */
/**
 * Switching library remounts the window's editor, ending the run with the old instance.
 * Its summary is handed to the instance that follows, which shows it as a plain notice.
 */
const carried: { listener: ((message: string) => void) | null; pending: string | null } = { listener: null, pending: null };
function carryNotice(message: string) {
  if (carried.listener) carried.listener(message); else carried.pending = message;
}

export function useLibraryTitleRun(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const alive = useRef(true);
  const runRef = useRef<Run | null>(null);
  const starting = useRef(false);
  const [view, setView] = useState<LibraryTitleRunView | null>(null);
  const [result, setResult] = useState<LibraryTitleRunResult | null>(null);

  const publish = useCallback(() => {
    const run = runRef.current;
    if (!alive.current) return;
    setView(run ? {
      status: run.status, total: run.total, titled: run.titled, skipped: run.skipped + run.failed,
      waiting: run.waiting, simulated: !!run.sample, message: run.message
    } : null);
  }, []);

  /** Announces written titles to other windows and reloads this one, throttled. */
  const flush = useCallback((run: Run, force = false): Promise<void> => {
    if (!run.pending.size) return run.flushing;
    const wait = run.lastFlush + LIBRARY_TITLE_FLUSH_MS - Date.now();
    if (!force && run.pending.size < LIBRARY_TITLE_FLUSH_BATCH && wait > 0) {
      run.flushTimer ??= window.setTimeout(() => { run.flushTimer = undefined; void flush(run, true); }, wait);
      return run.flushing;
    }
    window.clearTimeout(run.flushTimer);
    run.flushTimer = undefined;
    const ids = [...run.pending];
    run.pending.clear();
    run.lastFlush = Date.now();
    run.flushing = run.flushing.then(async () => {
      if (latest.current.libraryId !== run.library) return;
      await broadcastVaultChange(ids.length === 1 ? ids[0] : null, "title");
      if (alive.current) await latest.current.refresh();
    }).catch(() => undefined);
    return run.flushing;
  }, []);

  const proposeOne = useCallback(async (run: Run, id: string, signal: AbortSignal) => {
    while (latest.current.busy) {
      if (!run.waiting) { run.waiting = true; publish(); }
      await sleep(BUSY_POLL_MS, signal);
    }
    if (run.waiting) { run.waiting = false; publish(); }
    const step = async () => {
      const state = latest.current;
      const doc = await getVaultDocument(id).catch(() => null);
      const current = state.documents.find(item => item.id === id);
      if (!doc || doc.draftVisible === false || !canProposeTitle(doc) || !current || current.body !== doc.body) return false;
      // A pause while reading the document must not start a request it could no longer cancel.
      if (signal.aborted) throw abortError();
      const taskId = crypto.randomUUID();
      const request = run.sample ? run.sample(doc, signal)
        : localTitle(state.settings, state.models, run.library, doc, { taskId, model: run.model });
      if (!run.sample) signal.addEventListener("abort", () => void cancelLocalRequest(taskId, request), { once: true });
      const title = await untilAborted(request, signal);
      const pending = latest.current.documents.find(item => item.id === id);
      if (!pending || !canProposeTitle(pending) || pending.body !== doc.body) return false;
      if (signal.aborted) throw abortError();
      const saved = await invoke<boolean>("store_proposed_title", { documentId: id, body: doc.body, title, libraryId: run.library });
      if (saved) { run.pending.add(id); void flush(run); }
      return saved;
    };
    return navigator.locks ? navigator.locks.request(PROPOSED_TITLE_LOCK, { signal }, step) : step();
  }, [flush, publish]);

  const process = useCallback(async (run: Run) => {
    let failed: string[] = [];
    while (!run.stopped) {
      if (run.status === "paused") {
        await new Promise<void>(resolve => { run.wake = resolve; });
        run.wake = undefined;
        continue;
      }
      const id = run.queue[0];
      if (!id) break;
      const step = new AbortController();
      run.step = step;
      try {
        const saved = await proposeOne(run, id, step.signal);
        run.queue.shift();
        run.failed += failed.length;
        failed = [];
        if (saved) run.titled++; else run.skipped++;
      } catch (error) {
        if (step.signal.aborted) continue; // Paused or stopped: the document is redone on continue.
        const message = errorText(error);
        if (sourceMessage(error).includes(untranslated("已有正式 AI 任务"))) {
          // A queued AI task started after the busy check; wait for it like any other.
          await sleep(BUSY_POLL_MS, step.signal).catch(() => undefined);
          continue;
        }
        run.queue.shift();
        failed.push(id);
        run.lastError = message;
        if (failed.length >= 2) {
          run.queue.unshift(...failed);
          failed = [];
          run.status = "paused";
          run.message = `连续两篇拟题失败：${message}。可检查本机 Ollama 后继续。`;
          void flush(run, true);
        }
      } finally {
        run.step = undefined;
        run.waiting = false;
        publish();
      }
    }
    run.failed += failed.length;
  }, [proposeOne, flush, publish]);

  const start = useCallback(async (sample?: SampleLibraryTitle) => {
    const { libraryId: library, documents } = latest.current;
    if (!library || starting.current) return;
    if (runRef.current) { latest.current.notify("全库拟题正在进行，进度见编辑区右下角"); return; }
    starting.current = true;
    let run: Run;
    try {
      if (await libraryTitleRunActive(library)) { latest.current.notify(ANOTHER_WINDOW); return; }
      const queue = libraryTitleTargets(documents);
      if (!queue.length) { latest.current.notify("全库没有需要拟题的未命名文档"); return; }
      const simulated = import.meta.env.MODE === "manual-acceptance" ? sample : undefined;
      let model: string | undefined;
      if (!simulated) {
        latest.current.notify("正在检查本机 Ollama…", true);
        try { model = await prepareLocalTitleModel(latest.current.settings); }
        catch (error) { latest.current.notify(null); latest.current.reportError(errorText(error)); return; }
        latest.current.notify(null);
      }
      if (!alive.current || latest.current.libraryId !== library) return;
      run = {
        library, queue, total: queue.length, titled: 0, skipped: 0, failed: 0, status: "running", resuming: false,
        stopped: false, waiting: false, model, sample: simulated, pending: new Set(), lastFlush: 0, flushing: Promise.resolve()
      };
    } finally {
      starting.current = false;
    }
    const begin = async () => {
      runRef.current = run;
      setResult(null);
      markLocalLibraryTitleRun(library, true);
      publish();
      try { await process(run); }
      finally {
        window.clearTimeout(run.flushTimer);
        await flush(run, true);
        markLocalLibraryTitleRun(library, false);
        if (runRef.current === run) { runRef.current = null; publish(); }
      }
      const counts = [`已拟 ${run.titled} 篇`, run.skipped && `跳过 ${run.skipped} 篇`,
        run.failed && `${run.failed} 篇失败（${run.lastError}）`].filter(Boolean).join("，");
      const switched = !alive.current || latest.current.libraryId !== run.library;
      const summary = switched ? `已切换库，上一库的全库拟题已停止：${counts}`
        : `${run.stopped ? "已停止全库拟题" : "全库拟题完成"}：${counts}`;
      // Written titles get a card that leads to displaying and adopting them.
      if (!alive.current) carryNotice(summary);
      else if (run.titled > 0 && !switched) setResult({ summary, titled: run.titled });
      else latest.current.notify(summary);
      return true;
    };
    const started = navigator.locks
      ? await navigator.locks.request(libraryTitleRunLockName(library), { ifAvailable: true }, lock => lock ? begin() : false)
      : await begin();
    if (!started) latest.current.notify(ANOTHER_WINDOW);
  }, [process, flush, publish]);

  const pause = useCallback(() => {
    const run = runRef.current;
    if (!run || run.stopped || run.status !== "running") return;
    run.status = "paused";
    run.waiting = false;
    run.message = undefined;
    run.step?.abort();
    void flush(run, true);
    publish();
  }, [flush, publish]);

  const resume = useCallback(async () => {
    const run = runRef.current;
    if (!run || run.stopped || run.status !== "paused" || run.resuming) return;
    if (!run.sample) {
      run.resuming = true;
      run.message = "正在检查本机 Ollama…";
      publish();
      try {
        run.model = await prepareLocalTitleModel(latest.current.settings);
        run.message = undefined;
      } catch (error) {
        run.message = errorText(error);
        return;
      } finally {
        run.resuming = false;
        publish();
      }
    }
    if (run.stopped || runRef.current !== run) return;
    run.message = undefined;
    run.status = "running";
    publish();
    run.wake?.();
  }, [publish]);

  const stop = useCallback(() => {
    const run = runRef.current;
    if (!run || run.stopped) return;
    run.stopped = true;
    run.step?.abort();
    run.wake?.();
  }, []);

  useEffect(() => {
    if (runRef.current && runRef.current.library !== options.libraryId) stop();
    setResult(null);
  }, [options.libraryId, stop]);

  const dismissResult = useCallback(() => setResult(null), []);

  useEffect(() => {
    alive.current = true;
    const deliver = (message: string) => latest.current.notify(message);
    carried.listener = deliver;
    if (carried.pending) { const message = carried.pending; carried.pending = null; deliver(message); }
    return () => {
      alive.current = false;
      if (carried.listener === deliver) carried.listener = null;
      stop();
    };
  }, [stop]);

  return { view, result, dismissResult, start, pause, resume, stop };
}
