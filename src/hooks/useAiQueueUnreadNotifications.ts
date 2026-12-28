import { useCallback, useEffect, useRef, useState } from "react";
import type { AiJob } from "../types";
import { AI_QUEUE_READ_EVENT, aiQueueReadStorageKey, AiQueueNotificationSession } from "../utils/aiQueueNotificationStorage";

export function useAiQueueUnreadNotifications(
  jobs: AiJob[],
  queueVisible: boolean,
  ready: boolean,
  libraryId: string | null
) {
  const sessionRef = useRef<AiQueueNotificationSession | null>(null);
  const [state, setState] = useState({ libraryId, unreadCount: 0, unreadJobIds: [] as string[] });
  const latest = useRef({ jobs, ready }); latest.current = { jobs, ready };
  const acknowledgeJob = useCallback((jobId: string) => {
    const session = sessionRef.current;
    if (!ready || !libraryId || session?.libraryId !== libraryId) return;
    const unreadCount = session.update(jobs, false, new Set([jobId]));
    setState({ libraryId, unreadCount, unreadJobIds: session.unreadJobIds });
  }, [jobs, ready, libraryId]);

  const flushReadBaseline = useCallback(async () => {
    await sessionRef.current?.flush();
  }, []);

  useEffect(() => {
    if (!libraryId) {
      sessionRef.current = null;
      return;
    }
    if (sessionRef.current?.libraryId !== libraryId) {
      sessionRef.current = new AiQueueNotificationSession(libraryId);
    }
    // Capture a window's own baseline even before its first queue read resolves.
    // Loading/error placeholders must never prune the persistent baseline.
    if (!ready) return;
    const unreadCount = sessionRef.current.update(jobs, queueVisible);
    const unreadJobIds = sessionRef.current.unreadJobIds;
    setState((current) => current.libraryId === libraryId && current.unreadJobIds.join() === unreadJobIds.join()
      ? current : { libraryId, unreadCount, unreadJobIds });
  }, [jobs, queueVisible, ready, libraryId]);

  useEffect(() => {
    if (!libraryId) return;
    const receive = (raw: string | null) => {
      const session = sessionRef.current;
      if (session?.libraryId !== libraryId) return;
      session.mergeBaseline(raw);
      if (!latest.current.ready) return;
      const unreadCount = session.update(latest.current.jobs, false);
      setState(current => current.libraryId === libraryId && current.unreadJobIds.join() === session.unreadJobIds.join()
        ? current : { libraryId, unreadCount, unreadJobIds: session.unreadJobIds });
    };
    const storage = (event: StorageEvent) => { if (event.key === aiQueueReadStorageKey(libraryId)) receive(event.newValue); };
    const local = (event: Event) => {
      const detail = (event as CustomEvent<{ libraryId: string; raw: string }>).detail;
      if (detail?.libraryId === libraryId) receive(detail.raw);
    };
    window.addEventListener("storage", storage);
    window.addEventListener(AI_QUEUE_READ_EVENT, local);
    return () => { window.removeEventListener("storage", storage); window.removeEventListener(AI_QUEUE_READ_EVENT, local); };
  }, [libraryId]);

  return { unreadCount: state.libraryId === libraryId ? state.unreadCount : 0,
    unreadJobIds: state.libraryId === libraryId ? state.unreadJobIds : [], acknowledgeJob, flushReadBaseline };
}
