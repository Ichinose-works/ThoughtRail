import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ProfilerOnRenderCallback } from "react";

// Only injected by scripts/m12-profile.config.ts into the independent native fixture.
// No document text, IPC arguments, or returned data are recorded.
const label = getCurrentWindow().label;
const rows: Array<{ window: string; ts: number; event: string; ms: number; detail: string }> = [];
let lastEditorKeyAt: number | null = null;
export function profileEvent(event: string, ms = 0, detail = "") {
  rows.push({ window: label, ts: performance.timeOrigin + performance.now(), event, ms, detail });
}
export const measuredInvoke: typeof invoke = async (command, ...args) => {
  const start = performance.now();
  try { return await invoke(command, ...args); }
  finally { profileEvent("ipc", performance.now() - start, command); }
};
export const profileRender: ProfilerOnRenderCallback = (_id, phase, actualDuration) => {
  profileEvent("react-render", actualDuration, phase);
};
export function profileEditorUpdate() {
  profileEvent("editor-update");
  if (lastEditorKeyAt !== null) {
    profileEvent("key-to-editor", performance.now() - lastEditorKeyAt);
    lastEditorKeyAt = null;
  }
}
document.addEventListener("beforeinput", event => {
  if (!(event.target instanceof Element) || !event.target.closest(".cm-content")) return;
  const start = performance.now();
  profileEvent("input-arrival", Math.max(0, start - event.timeStamp));
  requestAnimationFrame(() => profileEvent("input-frame", performance.now() - start));
}, true);
document.addEventListener("keydown", event => {
  if (!(event.target instanceof Element) || !event.target.closest(".cm-content")) return;
  if (event.ctrlKey || event.altKey || event.key.length !== 1) return;
  const start = performance.now();
  lastEditorKeyAt = start;
  profileEvent("key-arrival", Math.max(0, start - event.timeStamp));
  requestAnimationFrame(() => profileEvent("key-frame", performance.now() - start));
}, true);
const timer = setInterval(() => {
  if (rows.length) void fetch("/__m12_profile", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(rows.splice(0, 2000))
  }).catch(() => undefined);
}, 250);
import.meta.hot?.dispose(() => clearInterval(timer));
