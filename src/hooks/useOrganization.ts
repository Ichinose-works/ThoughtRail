import { useCallback, useEffect, useRef, useState } from "react";
import { listenOrganizationStatus, organizeLibrary, watchOrganization, type OrganizationRequest, type OrganizationStatus } from "../services/organization";
import { WINDOW_CONCEALED_EVENT, watchWindowConcealment, windowConcealed } from "../services/windowVisibility";

/** A window whose library could not be watched tries again after this delay. */
export const ORGANIZATION_WATCH_RETRY_MS = 5000;

/**
 * Lets a report reuse a whole-library read that started after it arrived, such as the
 * one a restored window starts itself, instead of reading the library a second time.
 */
export interface OrganizationSyncSince { mark: () => number; sync: (mark: number) => Promise<unknown> }

/**
 * One backend watcher per library reports external organization, within about two
 * seconds, to every window of that library; windows no longer poll the database.
 * A hidden or minimized window keeps only the latest report and refreshes once it
 * is shown again.
 */
export function useOrganization(binding: string | undefined, sync: () => Promise<unknown>, onError: (message: string) => void,
  since?: OrganizationSyncSince) {
  const [status, setStatus] = useState<OrganizationStatus>({ foldersFirst: false, generation: 0 });
  const latest = useRef({ sync, onError, since }); latest.current = { sync, onError, since };
  const bindingRef = useRef(binding); bindingRef.current = binding;
  const generation = useRef<number | null>(null);
  useEffect(() => {
    if (!binding) return;
    const libraryId = binding.slice(0, binding.lastIndexOf(":"));
    let cancelled = false, running = false, retry: number | undefined;
    let pending: OrganizationStatus | null = null;
    let pendingMark: number | undefined;
    let unlisten: (() => void) | undefined;
    generation.current = null;
    const apply = async () => {
      if (running || cancelled || !pending || windowConcealed()) return;
      const next = pending, mark = pendingMark;
      pending = null;
      running = true;
      try {
        if (generation.current !== null && next.generation < generation.current) return;
        // Also refresh once on binding: the first status may follow an external
        // commit that happened after the window's initial document snapshot.
        if (generation.current !== next.generation) {
          const { sync: syncNow, since: reuse } = latest.current;
          await (reuse && mark !== undefined ? reuse.sync(mark) : syncNow());
        }
        if (cancelled || generation.current !== null && next.generation < generation.current) return;
        generation.current = next.generation;
        setStatus(current => current.generation === next.generation && current.foldersFirst === next.foldersFirst ? current : next);
      } catch (error) { if (!cancelled) latest.current.onError(`无法同步外部整理：${String(error)}`); }
      finally {
        running = false;
        if (pending) void apply();
      }
    };
    const receive = (next: OrganizationStatus) => {
      if (!pending || next.generation >= pending.generation) { pending = next; pendingMark = latest.current.since?.mark(); }
      void apply();
    };
    const watch = async () => {
      try {
        const current = await watchOrganization();
        if (!cancelled) receive(current);
      } catch (error) {
        if (cancelled) return;
        latest.current.onError(`无法同步外部整理：${String(error)}`);
        retry = window.setTimeout(() => void watch(), ORGANIZATION_WATCH_RETRY_MS);
      }
    };
    const wake = () => void apply();
    void watchWindowConcealment();
    // Listen before asking for the current status so no change falls between them.
    void listenOrganizationStatus(event => {
      if (cancelled || event.libraryId !== libraryId) return;
      if (event.error) latest.current.onError(`无法同步外部整理：${event.error}`);
      if (event.status) receive(event.status);
    }).then(release => {
      if (cancelled) { release(); return; }
      unlisten = release;
      void watch();
    }, error => { if (!cancelled) latest.current.onError(`无法同步外部整理：${String(error)}`); });
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    document.addEventListener(WINDOW_CONCEALED_EVENT, wake);
    return () => {
      cancelled = true; unlisten?.(); window.clearTimeout(retry);
      window.removeEventListener("focus", wake); document.removeEventListener("visibilitychange", wake);
      document.removeEventListener(WINDOW_CONCEALED_EVENT, wake);
    };
  }, [binding]);
  const perform = useCallback(async (request: OrganizationRequest) => {
    const originBinding = bindingRef.current;
    const receipt = await organizeLibrary(request);
    if (originBinding !== bindingRef.current) throw new Error("原库整理已完成，窗口已切换库，请回到原库查看结果。");
    try { await latest.current.sync(); } catch (error) { latest.current.onError(`整理已完成，但刷新失败：${String(error)}`); }
    if (originBinding !== bindingRef.current) throw new Error("原库整理已完成，窗口已切换库，请回到原库查看结果。");
    if (generation.current === null || receipt.status.generation >= generation.current) {
      generation.current = receipt.status.generation;
      setStatus(receipt.status);
    }
    return receipt;
  }, []);
  return { foldersFirst: status.foldersFirst, perform };
}
