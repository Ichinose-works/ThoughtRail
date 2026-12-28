import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WindowSessionPayload } from "./windowSessions";

const native = vi.hoisted(() => {
  const listeners: Array<() => void> = [];
  const listen = vi.fn(async (handler: () => void) => { listeners.push(handler); return () => {}; });
  return {
    listeners,
    capture: vi.fn(async () => ({ width: 800, height: 600, x: 10, y: 20 })),
    isMaximized: vi.fn(async () => false), isMinimized: vi.fn(async () => false), isFullscreen: vi.fn(async () => false),
    onMoved: listen, onResized: listen, onScaleChanged: listen,
    move() { for (const handler of listeners) handler(); }
  };
});
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => native }));
vi.mock("./windowPresentation", () => ({ currentWindowSizeSession: () => ({ capture: native.capture }) }));

import { captureSessionGeometry, resetSessionGeometryForTests, SESSION_GEOMETRY_REFRESH_MS } from "./windowSessions";

const payload = { version: 1 } as WindowSessionPayload;
const settle = async () => { for (let index = 0; index < 4; index++) await Promise.resolve(); };

describe("window session geometry", () => {
  beforeEach(() => {
    resetSessionGeometryForTests(); native.listeners.length = 0;
    native.capture.mockClear(); native.isMaximized.mockClear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it("reuses the last reading for periodic saves until the window moves, resizes or changes scale", async () => {
    await captureSessionGeometry(payload, { reuseGeometry: true });
    await settle();
    expect(native.capture).toHaveBeenCalledTimes(1);
    const reused = await captureSessionGeometry(payload, { reuseGeometry: true });
    expect(native.capture).toHaveBeenCalledTimes(1);
    expect(reused.placement).toMatchObject({ width: 800, x: 10 });
    expect(reused.presentation).toEqual({ maximized: false, minimized: false, fullscreen: false });

    native.capture.mockResolvedValueOnce({ width: 900, height: 600, x: 40, y: 20 });
    native.move();
    const moved = await captureSessionGeometry(payload, { reuseGeometry: true });
    expect(native.capture).toHaveBeenCalledTimes(2);
    expect(moved.placement).toMatchObject({ width: 900, x: 40 });
  });

  it("reads the window again for explicit saves and after the safety interval", async () => {
    await captureSessionGeometry(payload, { reuseGeometry: true });
    await settle();
    await captureSessionGeometry(payload);
    expect(native.capture).toHaveBeenCalledTimes(2);
    expect(native.isMaximized).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(SESSION_GEOMETRY_REFRESH_MS);
    await captureSessionGeometry(payload, { reuseGeometry: true });
    expect(native.capture).toHaveBeenCalledTimes(3);
  });

  it("does not reuse a reading before the change listeners are in place, or after a failed read", async () => {
    // Listeners are not registered yet: the first two reads both go to the window.
    native.onMoved.mockImplementationOnce(() => new Promise(() => {}));
    await captureSessionGeometry(payload, { reuseGeometry: true });
    await captureSessionGeometry(payload, { reuseGeometry: true });
    expect(native.capture).toHaveBeenCalledTimes(2);

    resetSessionGeometryForTests();
    await captureSessionGeometry(payload, { reuseGeometry: true });
    await settle();
    native.move();
    native.capture.mockRejectedValueOnce(new Error("closing"));
    await expect(captureSessionGeometry(payload, { reuseGeometry: true })).rejects.toThrow("closing");
    await captureSessionGeometry(payload, { reuseGeometry: true });
    expect(native.capture).toHaveBeenCalledTimes(5);
  });
});
