import { useCallback, useEffect, useRef, useState } from "react";
import {
  claimNextVaultAiJob,
  completeVaultAiJob,
  deleteVaultAiQueueHistory,
  enqueueVaultAiJobs,
  failVaultAiJob,
  listVaultAiQueue,
  recoverInterruptedVaultAiJobs,
  releaseVaultAiBatch,
  resolveVaultAiJob,
  retryVaultAiJob,
  setVaultAiQueuePaused,
  skipVaultAiJob
} from "../services/vault";
import {
  broadcastVaultChange,
  listenForVaultChanges
} from "../services/windowing";
import type {
  AiBatchExecutionMode,
  AiJob,
  AiJobTaskRequest,
  AiQueueSnapshot,
  ClaimedAiJob,
  EnqueueAiJobsReceipt
} from "../types";
import { nextClaimableQueuedAiJob } from "../utils/aiQueue";
import type { PrivateChange } from "../services/privatePanel";

interface UseAiJobQueueOptions {
  enabled: boolean;
  libraryBindingKey?: string | null;
  canRun: boolean;
  canRunJob: (job: AiJob) => boolean;
  beforeClaim: () => Promise<boolean>;
  execute: (claimed: ClaimedAiJob) => Promise<Record<string, unknown>>;
}

const EMPTY_QUEUE: AiQueueSnapshot = { paused: false, jobs: [] };

interface AiJobAttempt {
  id: string;
  attemptCount: number;
}

function aiJobAttemptKey(attempt: AiJobAttempt): string {
  return `${attempt.id}:${attempt.attemptCount}`;
}

function isSameAiJobAttempt(
  left: AiJobAttempt | null,
  right: AiJobAttempt
): boolean {
  return left?.id === right.id && left.attemptCount === right.attemptCount;
}

export function isAiJobAttemptStillRunning(
  job: Pick<AiJob, "id" | "status" | "attemptCount"> | undefined,
  attempt: AiJobAttempt
): boolean {
  return job?.id === attempt.id
    && job.status === "running"
    && job.attemptCount === attempt.attemptCount;
}

export function useAiJobQueue({
  enabled,
  libraryBindingKey = null,
  canRun,
  canRunJob,
  beforeClaim,
  execute
}: UseAiJobQueueOptions) {
  const [snapshot, setSnapshot] = useState<AiQueueSnapshot>(EMPTY_QUEUE);
  const [hasSnapshot, setHasSnapshot] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [actionBusy, setActionBusy] = useState(false);
  const [runnerBusy, setRunnerBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [runnerBlocked, setRunnerBlocked] = useState(false);
  const runnerBusyRef = useRef(false);
  const closingRef = useRef(false);
  const claimPromiseRef = useRef<ReturnType<typeof claimNextVaultAiJob> | null>(null);
  const claimedJobAttemptRef = useRef<AiJobAttempt | null>(null);
  const closeInterruptedAttemptsRef = useRef(new Set<string>());
  const cancelledAttemptsRef = useRef(new Set<string>());
  const executeRef = useRef(execute);
  const hiddenDocuments = useRef(new Set<string>());
  const beforeClaimRef = useRef(beforeClaim);
  executeRef.current = execute;
  beforeClaimRef.current = beforeClaim;

  const notifyQueueChange = useCallback(() => {
    void broadcastVaultChange(null, "aiQueue").catch((caught) => {
      console.warn("AI 队列已更新，但未能立即通知其他窗口", caught);
    });
  }, []);

  const publicSnapshot = useCallback((next: AiQueueSnapshot) => {
    if (!hiddenDocuments.current.size) return next;
    return { ...next, jobs: next.jobs.filter(job => !hiddenDocuments.current.has(job.documentId)) };
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return EMPTY_QUEUE;
    const next = publicSnapshot(await listVaultAiQueue());
    setSnapshot(next);
    setHasSnapshot(true);
    return next;
  }, [enabled, publicSnapshot]);

  useEffect(() => {
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setError(null);
      try {
        const recovered = await recoverInterruptedVaultAiJobs();
        const next = await listVaultAiQueue();
        if (!cancelled) {
          setSnapshot(publicSnapshot(next));
          setHasSnapshot(true);
          if (recovered > 0) notifyQueueChange();
        }
      } catch (caught) {
        if (!cancelled) setError(String(caught));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [enabled, notifyQueueChange, publicSnapshot]);

  useEffect(() => {
    hiddenDocuments.current.clear();
    const changed = (event: Event) => {
      const { libraryId, documentId, hidden } = (event as CustomEvent<PrivateChange>).detail;
      if (!libraryBindingKey?.startsWith(`${libraryId}:`)) return;
      if (hidden) hiddenDocuments.current.add(documentId);
      else hiddenDocuments.current.delete(documentId);
      setSnapshot(current => publicSnapshot(current));
      void refresh().catch(caught => setError(String(caught)));
    };
    window.addEventListener("thoughtrail:privacy-changed", changed);
    return () => window.removeEventListener("thoughtrail:privacy-changed", changed);
  }, [libraryBindingKey, publicSnapshot, refresh]);

  useEffect(() => {
    if (!enabled) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenForVaultChanges((payload) => {
      if (
        !disposed &&
        payload.kind === "aiQueue"
      ) {
        void refresh().catch((caught) => setError(String(caught)));
      }
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch((caught) => setError(String(caught)));
    const handleFocus = () => void refresh().catch((caught) => setError(String(caught)));
    window.addEventListener("focus", handleFocus);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", handleFocus);
    };
  }, [enabled, libraryBindingKey, refresh]);

  const nextQueuedJob = nextClaimableQueuedAiJob(snapshot.jobs);
  const hasClaimableJob = nextQueuedJob !== null;
  const hasRunningJob = snapshot.jobs.some((job) => job.status === "running");
  const nextJobConfigurationReady = nextQueuedJob ? canRunJob(nextQueuedJob) : true;

  useEffect(() => {
    if (
      !enabled ||
      loading ||
      snapshot.paused ||
      !canRun ||
      !nextJobConfigurationReady ||
      !hasClaimableJob ||
      hasRunningJob ||
      runnerBusyRef.current ||
      runnerBlocked
    ) return;
    runnerBusyRef.current = true;
    void (async () => {
      let runnerAttempt: AiJobAttempt | null = null;
      setRunnerBusy(true);
      try {
        const saved = await beforeClaimRef.current();
        if (!saved) {
          setError("仍有文档未能安全保存，AI 队列已暂缓领取下一项。修复保存后点击队列中的“重新检查”。");
          setRunnerBlocked(true);
          return;
        }
        if (closingRef.current) return;
        const claimPromise = claimNextVaultAiJob();
        claimPromiseRef.current = claimPromise;
        let claimed: ClaimedAiJob | null;
        try {
          claimed = await claimPromise;
        } finally {
          if (claimPromiseRef.current === claimPromise) claimPromiseRef.current = null;
        }
        if (!claimed) {
          await refresh();
          return;
        }
        runnerAttempt = {
          id: claimed.job.id,
          attemptCount: claimed.job.attemptCount
        };
        claimedJobAttemptRef.current = runnerAttempt;
        notifyQueueChange();
        setSnapshot((current) => ({
          ...current,
          jobs: current.jobs.map((job) => job.id === claimed.job.id ? claimed.job : job)
        }));
        try {
          if (closingRef.current) return;
          try {
            const result = await executeRef.current(claimed);
            const current = await refresh();
            if (!isAiJobAttemptStillRunning(current.jobs.find(job => job.id === claimed.job.id), claimed.job)) return;
            await completeVaultAiJob(
              claimed.job.id,
              claimed.job.attemptCount,
              result
            );
          } catch (caught) {
            const current = await refresh();
            if (isAiJobAttemptStillRunning(current.jobs.find(job => job.id === claimed.job.id), claimed.job)) await failVaultAiJob(
              claimed.job.id,
              claimed.job.attemptCount,
              String(caught),
              cancelledAttemptsRef.current.has(aiJobAttemptKey(claimed.job))
            );
          }
        } finally {
          if (isSameAiJobAttempt(claimedJobAttemptRef.current, runnerAttempt)) {
            claimedJobAttemptRef.current = null;
          }
        }
        await refresh();
        notifyQueueChange();
      } catch (caught) {
        const interruptedByWindowClose = runnerAttempt
          ? closeInterruptedAttemptsRef.current.delete(aiJobAttemptKey(runnerAttempt))
          : false;
        const current = runnerAttempt ? await refresh().catch(() => null) : null;
        const deletedOrResolved = runnerAttempt && current && !isAiJobAttemptStillRunning(current.jobs.find(job => job.id === runnerAttempt!.id), runnerAttempt);
        if (!closingRef.current && !interruptedByWindowClose && !deletedOrResolved) {
          setError(String(caught));
          setRunnerBlocked(true);
        }
      } finally {
        if (runnerAttempt) {
          closeInterruptedAttemptsRef.current.delete(aiJobAttemptKey(runnerAttempt));
          cancelledAttemptsRef.current.delete(aiJobAttemptKey(runnerAttempt));
        }
        runnerBusyRef.current = false;
        setRunnerBusy(false);
      }
    })();
  }, [
    canRun,
    enabled,
    hasClaimableJob,
    hasRunningJob,
    loading,
    nextJobConfigurationReady,
    notifyQueueChange,
    refresh,
    runnerBlocked,
    runnerBusy,
    snapshot.paused
  ]);

  const runAction = useCallback(async <T,>(action: () => Promise<T>): Promise<T> => {
    setActionBusy(true);
    setError(null);
    try {
      const result = await action();
      setRunnerBlocked(false);
      await refresh();
      notifyQueueChange();
      return result;
    } catch (caught) {
      setError(String(caught));
      throw caught;
    } finally {
      setActionBusy(false);
    }
  }, [notifyQueueChange, refresh]);

  const enqueue = useCallback(
    (
      documentIds: string[],
      tasks: AiJobTaskRequest[],
      source: "manual" | "import",
      executionMode: AiBatchExecutionMode
    ): Promise<EnqueueAiJobsReceipt> =>
      runAction(() => enqueueVaultAiJobs(documentIds, tasks, source, executionMode)),
    [runAction]
  );

  const setPaused = useCallback(
    (paused: boolean) => runAction(() => setVaultAiQueuePaused(paused)),
    [runAction]
  );

  const releaseBatch = useCallback(
    (batchId: string) => runAction(() => releaseVaultAiBatch(batchId)),
    [runAction]
  );

  const retry = useCallback(
    (jobId: string) => runAction(() => retryVaultAiJob(jobId)),
    [runAction]
  );

  const skip = useCallback(
    (jobId: string) => runAction(() => skipVaultAiJob(jobId)),
    [runAction]
  );

  const resolve = useCallback(
    (jobId: string, outcome: "applied" | "rejected") =>
      runAction(() => resolveVaultAiJob(jobId, outcome)),
    [runAction]
  );

  const deleteHistory = useCallback(
    (jobIds: string[]) => runAction(() => deleteVaultAiQueueHistory(jobIds)),
    [runAction]
  );

  const recheck = useCallback(async () => {
    setError(null);
    setRunnerBlocked(false);
    await refresh();
  }, [refresh]);

  const prepareForWindowTransition = useCallback(async (interruptionReason: string) => {
    closingRef.current = true;
    const pendingClaim = claimPromiseRef.current;
    let pendingClaimedAttempt: AiJobAttempt | null = null;
    if (pendingClaim) {
      try {
        const pendingClaimed = await pendingClaim;
        if (pendingClaimed) {
          pendingClaimedAttempt = {
            id: pendingClaimed.job.id,
            attemptCount: pendingClaimed.job.attemptCount
          };
        }
      } catch {
        // The runner reports a real claim failure through its own error path.
      }
    }
    const claimedAttempt = claimedJobAttemptRef.current ?? pendingClaimedAttempt;
    if (!claimedAttempt) return true;
    const interruptedAttemptKey = aiJobAttemptKey(claimedAttempt);
    closeInterruptedAttemptsRef.current.add(interruptedAttemptKey);
    try {
      await failVaultAiJob(
        claimedAttempt.id,
        claimedAttempt.attemptCount,
        interruptionReason
      );
    } catch (caught) {
      try {
        const latest = await listVaultAiQueue();
        const claimedJob = latest.jobs.find((job) => job.id === claimedAttempt.id);
        const thisAttemptIsStillRunning = isAiJobAttemptStillRunning(
          claimedJob,
          claimedAttempt
        );
        if (thisAttemptIsStillRunning) {
          closeInterruptedAttemptsRef.current.delete(interruptedAttemptKey);
          setError(`无法安全中止本窗口的 AI 队列任务：${String(caught)}`);
          return false;
        }
        setSnapshot(publicSnapshot(latest));
        closeInterruptedAttemptsRef.current.delete(interruptedAttemptKey);
      } catch (refreshError) {
        closeInterruptedAttemptsRef.current.delete(interruptedAttemptKey);
        setError(`无法确认本窗口的 AI 队列任务已停止：${String(refreshError)}`);
        return false;
      }
    }
    if (isSameAiJobAttempt(claimedJobAttemptRef.current, claimedAttempt)) {
      claimedJobAttemptRef.current = null;
    }
    await refresh();
    notifyQueueChange();
    return true;
  }, [notifyQueueChange, refresh]);

  const prepareForWindowClose = useCallback(
    () => prepareForWindowTransition(
      "运行该任务的 ThoughtRail 窗口已关闭；任务已安全中止，可以重试。"
    ),
    [prepareForWindowTransition]
  );

  const prepareForLibrarySwitch = useCallback(
    () => prepareForWindowTransition(
      "运行该任务的 ThoughtRail 窗口已切换想法库；任务已安全中止，可在原库中重试。"
    ),
    [prepareForWindowTransition]
  );

  const resumeAfterWindowCloseCancelled = useCallback(() => {
    closingRef.current = false;
  }, []);

  const cancelRunning = async (cancel: () => Promise<boolean>) => {
    const attempt = claimedJobAttemptRef.current;
    if (!attempt) return false;
    const key = aiJobAttemptKey(attempt);
    cancelledAttemptsRef.current.add(key);
    const cancelled = await cancel();
    if (!cancelled) cancelledAttemptsRef.current.delete(key);
    return cancelled;
  };

  return {
    ...snapshot,
    hasSnapshot,
    loading,
    actionBusy,
    runnerBusy,
    cancelRunning,
    processing: runnerBusy || hasRunningJob,
    error,
    enqueue,
    setPaused,
    releaseBatch,
    retry,
    skip,
    resolve,
    deleteHistory,
    refresh,
    recheck,
    prepareForLibrarySwitch,
    prepareForWindowClose,
    resumeAfterWindowCloseCancelled,
    clearError: () => setError(null)
  };
}
