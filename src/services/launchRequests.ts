import type { StartupWindowOptions } from "../utils/startupPresentation";
import { measuredInvoke as invoke } from "./diagnostics";
import { listen } from "@tauri-apps/api/event";

export interface LaunchRequest { id: string; arguments: string[]; error: string | null; options?: StartupWindowOptions; focusedWindow?: boolean }
const pending: LaunchRequest[] = [];
const subscribers = new Set<(request: LaunchRequest) => Promise<void>>();
let started: Promise<void> | null = null;
let draining = false;
async function deliver() {
  if (draining) return;
  draining = true;
  try {
    while (pending.length && subscribers.size) {
      const handler = subscribers.values().next().value!;
      await handler(pending.shift()!);
    }
  } finally { draining = false; }
}
/** One native listener per WebView. Pending requests survive React StrictMode/remounts. */
export function receiveLaunchRequests(handler: (request: LaunchRequest) => Promise<void>) {
  subscribers.add(handler);
  if (!started) started = (async () => {
    const read = async () => {
      pending.push(...await invoke<LaunchRequest[]>("take_launch_requests"));
      await deliver();
    };
    await listen("thoughtrail-repeat-launch", () => { void read().catch(console.error); });
    await read();
  })();
  void started.then(deliver).catch(console.error);
  return () => { subscribers.delete(handler); };
}

let startupOptions: Promise<StartupWindowOptions> | null = null;
export function startupWindowOptions() {
  return startupOptions ??= invoke<StartupWindowOptions>("startup_window_options");
}
