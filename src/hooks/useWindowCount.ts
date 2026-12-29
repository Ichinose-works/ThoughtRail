import { useEffect, useState } from "react";
import { getAllWebviewWindows, getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";

/** How many windows the app has open, read again whenever this one comes forward. */
export function useWindowCount(): number {
  const [count, setCount] = useState(1);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let current = true;
    const read = () => { void getAllWebviewWindows().then(windows => { if (current) setCount(windows.length); }, () => undefined); };
    read();
    let stop: Promise<() => void> | undefined;
    try { stop = getCurrentWebviewWindow().onFocusChanged(read); stop.catch(() => undefined); } catch { /* A window without events still has the menu entry. */ }
    return () => { current = false; void stop?.then(off => off(), () => undefined); };
  }, []);
  return count;
}
