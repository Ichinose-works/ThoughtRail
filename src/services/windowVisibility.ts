import { getCurrentWindow } from "@tauri-apps/api/window";

/** Dispatched on `document` when the window is minimized or shown again. */
export const WINDOW_CONCEALED_EVENT = "thoughtrail-window-concealed";
/** Lets a resize drag or a minimize animation settle before asking the window once. */
export const MINIMIZE_CHECK_DELAY_MS = 150;

let minimized = false;
let watching: Promise<void> | null = null;
let pending: ReturnType<typeof setTimeout> | undefined;
let reads = 0;

function publish(next: boolean) {
  if (next === minimized) return;
  minimized = next;
  document.dispatchEvent(new Event(WINDOW_CONCEALED_EVENT));
}

async function readMinimized() {
  const read = ++reads;
  try {
    const next = await getCurrentWindow().isMinimized();
    if (read === reads) publish(next);
  } catch { /* Keep the last known state. */ }
}

function scheduleRead() {
  clearTimeout(pending);
  pending = setTimeout(() => void readMinimized(), MINIMIZE_CHECK_DELAY_MS);
}

function shown() {
  clearTimeout(pending);
  reads++;
  publish(false);
}

/**
 * WebView2 keeps `visibilityState` "visible" while its window is minimized.
 * Minimizing blurs the window and arrives as a native resize, so the window is
 * asked once after either settles; gaining focus means it is shown again.
 */
export function watchWindowConcealment() {
  watching ??= (async () => {
    await getCurrentWindow().onResized(scheduleRead);
    window.addEventListener("blur", scheduleRead);
    window.addEventListener("focus", shown);
    await readMinimized();
  })().catch(() => { watching = null; });
  return watching;
}

/** True while the page is hidden or its window is minimized. */
export const windowConcealed = () => document.visibilityState === "hidden" || minimized;

/** Test hook: forget the watch and the last reading between isolated cases. */
export function resetWindowConcealmentForTests() {
  clearTimeout(pending);
  window.removeEventListener("blur", scheduleRead);
  window.removeEventListener("focus", shown);
  minimized = false; watching = null; pending = undefined; reads = 0;
}
