// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWindowSizeMemory } from "./useWindowSizeMemory";
const mocks = vi.hoisted(() => ({
  callbacks: new Set<() => void>(), cleanups: [] as ReturnType<typeof vi.fn>[],
  session: { initialize: vi.fn(), changed: vi.fn(), capture: vi.fn(), closeWindow: vi.fn() }
}));
vi.mock("../services/windowPresentation", () => ({ currentWindowSizeSession: () => mocks.session }));
vi.mock("@tauri-apps/api/window", () => {
  const listen = async (callback: () => void) => {
    mocks.callbacks.add(callback);
    const cleanup = vi.fn(() => mocks.callbacks.delete(callback));
    mocks.cleanups.push(cleanup); return cleanup;
  };
  return { getCurrentWindow: () => ({ onResized: listen, onMoved: listen, onScaleChanged: listen, onFocusChanged: listen }) };
});
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.useFakeTimers();
  mocks.callbacks.clear(); mocks.cleanups.length = 0; vi.clearAllMocks();
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it("cleans late StrictMode subscriptions and pending geometry timers on remount", async () => {
  function Probe() { useWindowSizeMemory(); return null; }
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  expect(mocks.cleanups).toHaveLength(8);
  expect(mocks.cleanups.slice(0, 4).every((cleanup) => cleanup.mock.calls.length === 1)).toBe(true);
  // The active native subscriptions share one callback; exercise a native move/resize burst.
  const callback = [...mocks.callbacks][0]; callback(); callback();
  await act(async () => { vi.advanceTimersByTime(279); }); expect(mocks.session.capture).not.toHaveBeenCalled();
  await act(async () => { vi.advanceTimersByTime(1); }); expect(mocks.session.capture).toHaveBeenCalledTimes(1);
  callback(); await act(async () => root.render(null));
  vi.advanceTimersByTime(1000); expect(mocks.session.capture).toHaveBeenCalledTimes(1);
  expect(mocks.cleanups.every((cleanup) => cleanup.mock.calls.length === 1)).toBe(true);
});
