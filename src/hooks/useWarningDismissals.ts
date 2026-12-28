import { useCallback, useEffect, useState } from "react";

export interface AppWarning { id: string; title: string; message: string; section: "ai" | "backup" }
const STORAGE_KEY = "thoughtrail.warning-dismissals.v1";
const CHANGED = "thoughtrail-warning-dismissals-changed";
function read(fallback: Record<string, string> = {}): Record<string, string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "{}");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, message]) => typeof message === "string").slice(-100));
  } catch { return fallback; }
}

/** Acknowledge a specific reason, without changing the underlying error or task. */
export function useWarningDismissals() {
  const [dismissed, setDismissed] = useState(read);
  useEffect(() => {
    const sync = () => setDismissed(read());
    const storage = (event: StorageEvent) => { if (event.key === STORAGE_KEY || event.key === null) sync(); };
    window.addEventListener("storage", storage);
    window.addEventListener(CHANGED, sync);
    return () => { window.removeEventListener("storage", storage); window.removeEventListener(CHANGED, sync); };
  }, []);
  const update = useCallback((warning: AppWarning, hide: boolean) => {
    const next = { ...read(dismissed) };
    delete next[warning.id];
    if (hide) next[warning.id] = warning.message;
    const bounded = Object.fromEntries(Object.entries(next).slice(-100));
    setDismissed(bounded);
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(bounded));
      window.dispatchEvent(new Event(CHANGED));
    } catch { /* Keep the acknowledgement for this window when storage is unavailable. */ }
  }, [dismissed]);
  return { isDismissed: (warning: AppWarning) => dismissed[warning.id] === warning.message,
    dismiss: (warning: AppWarning) => update(warning, true), restore: (warning: AppWarning) => update(warning, false) };
}
