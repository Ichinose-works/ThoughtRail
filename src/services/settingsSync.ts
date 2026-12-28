// A change token only. Other windows read the authoritative value in their own library.
export function signalSettingChange(key: string) {
  try { window.localStorage.setItem(key, crypto.randomUUID()); } catch { /* Preference storage may be unavailable. */ }
}

export function observeSettingChange(key: string, refresh: () => void) {
  const listener = (event: StorageEvent) => { if (event.key === key) refresh(); };
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}
