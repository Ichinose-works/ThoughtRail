import { useEffect, useRef } from "react";
import { invoke, translatePayload } from "../services/ipc";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WindowLibraryContext } from "../services/windowing";
import type { DailyEmbeddingMaintenanceReport } from "../types";
import { isLocalEmbeddingEndpoint, localCalendarDateKey } from "../utils/embeddingMaintenance";

interface MaintenanceEvent {
  libraryId: string; bindingGeneration: number; registrationId: string;
  report: DailyEmbeddingMaintenanceReport | null; error: string | null;
}
interface Options {
  enabled: boolean; context: WindowLibraryContext | null; baseUrl: string; model: string;
  onReport: (report: DailyEmbeddingMaintenanceReport) => void; onError: (error: string) => void;
}

export function useEmbeddingMaintenance({ enabled, context, baseUrl, model, onReport, onError }: Options) {
  const callbacks = useRef({ onReport, onError });
  callbacks.current = { onReport, onError };
  const libraryId = context?.libraryId, bindingGeneration = context?.bindingGeneration;
  useEffect(() => {
    if (!enabled || !libraryId || bindingGeneration === undefined || !model.trim() || !isLocalEmbeddingEndpoint(baseUrl)) return;
    const input = { libraryId, bindingGeneration, registrationId:crypto.randomUUID(), enabled:true, baseUrl, model:model.trim(), localDate:localCalendarDateKey() };
    let disposed = false, registered = false, lastActivity = -Infinity;
    let stop: UnlistenFn | undefined;
    void listen<MaintenanceEvent>("thoughtrail-embedding-maintenance", event => {
      const value = translatePayload(event.payload);
      if (disposed || value.libraryId !== libraryId || value.bindingGeneration !== bindingGeneration || value.registrationId !== input.registrationId) return;
      if (value.error) callbacks.current.onError(value.error);
      if (value.report) callbacks.current.onReport(value.report);
    }).then(async release => {
      if (disposed) { release(); return; }
      stop = release; registered = true;
      await invoke("configure_embedding_maintenance", { input });
    }).catch(error => { if (!disposed) callbacks.current.onError(String(error)); });
    const activity = (event: Event) => {
      if (!(event.target instanceof Element) || !event.target.closest(".cm-content")) return;
      const now = performance.now();
      if (now-lastActivity < 1000) return;
      lastActivity = now;
      // Memory-only notification, at most once a second. No input text or key
      // values leave the editor, and this is independent of the save debounce.
      void invoke("notify_embedding_activity").catch(() => {});
    };
    window.addEventListener("beforeinput",activity,true);
    window.addEventListener("compositionstart",activity,true);
    return () => {
      disposed = true; stop?.();
      window.removeEventListener("beforeinput",activity,true);
      window.removeEventListener("compositionstart",activity,true);
      if (registered) void invoke("configure_embedding_maintenance", { input:{...input,enabled:false} }).catch(() => {});
    };
  },[enabled,libraryId,bindingGeneration,baseUrl,model]);
}
