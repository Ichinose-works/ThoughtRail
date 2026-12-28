import { useCallback, useEffect } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { currentWindowSizeSession } from "../services/windowPresentation";

export function useWindowSizeMemory() {
  const session = currentWindowSizeSession();
  useEffect(() => {
    let disposed = false;
    let timer: number | null = null;
    const unlisteners: (() => void)[] = [];
    const appWindow = getCurrentWindow();
    const changed = () => {
      session.changed();
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => { timer = null; void session.capture(); }, 280);
    };
    void session.initialize();
    for (const listen of [appWindow.onResized.bind(appWindow), appWindow.onMoved.bind(appWindow),
      appWindow.onScaleChanged.bind(appWindow), appWindow.onFocusChanged.bind(appWindow)]) {
      void listen(changed).then((unlisten) => {
        if (disposed) unlisten(); else unlisteners.push(unlisten);
      }).catch(() => { /* unavailable native events do not block startup */ });
    }
    return () => {
      disposed = true;
      if (timer !== null) window.clearTimeout(timer);
      unlisteners.forEach((unlisten) => unlisten());
    };
  }, [session]);
  return useCallback((destroy: () => Promise<void>) => session.closeWindow(destroy), [session]);
}
