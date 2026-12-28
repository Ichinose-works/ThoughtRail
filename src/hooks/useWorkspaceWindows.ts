import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { isTauriRuntime } from "../services/vault";
import {
  applyWorkspaceAction, finishWorkspaceRequest, takeWorkspaceRequest, workspaceOverview, workspacePins,
  type WorkspaceAction, type WorkspaceOverview
} from "../services/workspaceOrganizer";
import type { WindowLibraryContext } from "../services/windowing";
import type { DocumentViewState } from "../types";

interface WorkspaceCallbacks {
  openDocument: (id: string, viewState?: DocumentViewState) => Promise<boolean>;
  applyLayout: (requestId: string) => Promise<void>;
  flushSession: () => Promise<void>;
  reportError: (message: string) => void;
}

export function useWorkspaceWindows(context: WindowLibraryContext | null, callbacks: WorkspaceCallbacks) {
  const [opened, setOpened] = useState(false);
  const [overview, setOverview] = useState<WorkspaceOverview | null>(null);
  const [pins, setPins] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const current = useRef(callbacks);
  current.current = callbacks;
  const libraryId = context?.libraryId;
  const generation = context?.bindingGeneration;
  const refreshRef = useRef<() => Promise<void>>(async () => {});
  const available = Boolean(libraryId && isTauriRuntime());

  useEffect(() => {
    if (!available || !libraryId) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let draining = false;
    let signaled = false;
    async function drain() {
      if (disposed) return;
      signaled = true;
      if (draining) return;
      draining = true;
      try {
        do {
          signaled = false;
          const request = await takeWorkspaceRequest();
          if (!request) continue;
          let failure: string | null = null;
          try {
            if (disposed || request.libraryId !== libraryId) throw new Error("窗口已切换想法库。");
            if (request.kind === "layout") {
              await current.current.applyLayout(request.requestId);
              return; // The accepted layout reloads this WebView and acknowledges natively.
            }
            if (request.kind === "snapshot") {
              await current.current.flushSession();
            } else if (request.kind === "document") {
              if (!(await current.current.openDocument(request.documentId, request.viewState))) {
                throw new Error("文档已不可用，或当前输入尚未保存。");
              }
              setOpened(false);
            }
          } catch (reason) {
            failure = String(reason);
          }
          await finishWorkspaceRequest(request.requestId, failure);
          signaled = true; // Additional requests may have arrived before the listener was installed.
        } while (!disposed && signaled);
      } catch (reason) {
        if (!disposed) current.current.reportError(`窗口切换未完成：${String(reason)}`);
      } finally {
        draining = false;
      }
    }
    void listen("thoughtrail-workspace-request", () => void drain()).then(stop => {
      if (disposed) { stop(); return; }
      unlisten = stop;
      void drain();
    }).catch(reason => { if (!disposed) current.current.reportError(String(reason)); });
    return () => { disposed = true; unlisten?.(); };
  }, [available, generation, libraryId]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    let revision = 0;
    let loading = false;
    let refreshAgain = false;
    setOverview(null);
    setPins([]);
    setError(null);
    setActionError(null);
    if (!available) return;

    async function refresh() {
      if (disposed) return;
      if (loading) { refreshAgain = true; return; }
      loading = true;
      try {
        do {
          refreshAgain = false;
          const attempt = revision;
          try {
            if (opened) {
              const data = await workspaceOverview();
              if (!disposed && attempt === revision) {
                setOverview(data);
                setPins(data.pins.map(doc => doc.id));
              }
            } else {
              const ids = await workspacePins();
              if (!disposed && attempt === revision) setPins(ids);
            }
            if (!disposed && attempt === revision) setError(null);
          } catch (reason) {
            if (!disposed && attempt === revision) setError(String(reason));
          }
        } while (!disposed && refreshAgain);
      } finally { loading = false; }
    }
    function invalidate() {
      // Remove even a previously valid title while its current visibility is checked.
      revision++;
      setOverview(null);
      setPins([]);
      void refresh();
    }
    refreshRef.current = refresh;
    void refresh();
    void listen<{ invalidate?: boolean; windows?: boolean } | null>("thoughtrail-workspaces-changed", event => {
      if (event.payload?.invalidate) invalidate();
      else if (opened || !event.payload?.windows) void refresh();
    }).then(stop => {
      if (disposed) stop(); else unlisten = stop;
    }).catch(reason => { if (!disposed) setError(String(reason)); });
    window.addEventListener("thoughtrail:privacy-changed", invalidate);
    window.addEventListener("focus", refresh);
    const timer = opened ? window.setInterval(refresh, 4000) : undefined;
    return () => {
      disposed = true;
      refreshRef.current = async () => {};
      unlisten?.();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("thoughtrail:privacy-changed", invalidate);
    };
  }, [available, generation, libraryId, opened]);

  const act = useCallback(async (input: WorkspaceAction): Promise<boolean> => {
    if (!available || generation === undefined || running.current) return false;
    running.current = true;
    setBusy(true);
    setActionError(null);
    try {
      if (["createLayout", "updateLayout", "park"].includes(input.action)) await current.current.flushSession();
      await applyWorkspaceAction(input, generation);
      await refreshRef.current();
      return true;
    } catch (reason) {
      // Group restore can succeed for some members. Re-read those states before reporting the error.
      await refreshRef.current();
      setActionError(String(reason));
      if (!opened) current.current.reportError(String(reason));
      return false;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }, [available, generation, opened]);
  return { available, opened, setOpened, overview, pins, busy, error: actionError ?? error, act };
}
