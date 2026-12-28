// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  resized: [] as Array<() => void>,
  minimized: false as boolean | Promise<boolean>,
  reads: 0
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    onResized: async (handler: () => void) => { native.resized.push(handler); return () => {}; },
    isMinimized: async () => { native.reads++; return native.minimized; }
  })
}));

import {
  MINIMIZE_CHECK_DELAY_MS, resetWindowConcealmentForTests, WINDOW_CONCEALED_EVENT, watchWindowConcealment, windowConcealed
} from "./windowVisibility";

describe("window concealment", () => {
  const changes = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers();
    native.resized.length = 0; native.minimized = false; native.reads = 0;
    document.addEventListener(WINDOW_CONCEALED_EVENT, changes);
  });
  afterEach(() => {
    document.removeEventListener(WINDOW_CONCEALED_EVENT, changes);
    changes.mockReset();
    resetWindowConcealmentForTests();
    vi.useRealTimers();
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it("notices a minimized window although the page still reports visible, and focus shows it again", async () => {
    await watchWindowConcealment();
    expect(windowConcealed()).toBe(false);
    native.minimized = true;
    native.resized[0]();
    native.resized[0]();
    await vi.advanceTimersByTimeAsync(MINIMIZE_CHECK_DELAY_MS);
    expect(document.visibilityState).toBe("visible");
    expect(windowConcealed()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);
    // A resize drag settles into one native read, not one per event.
    expect(native.reads).toBe(2);

    native.minimized = false;
    window.dispatchEvent(new Event("focus"));
    expect(windowConcealed()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it("checks after the window loses focus and ignores a reading that focus has overtaken", async () => {
    await watchWindowConcealment();
    let answer!: (value: boolean) => void;
    native.minimized = new Promise<boolean>(resolve => { answer = resolve; });
    window.dispatchEvent(new Event("blur"));
    await vi.advanceTimersByTimeAsync(MINIMIZE_CHECK_DELAY_MS);
    window.dispatchEvent(new Event("focus"));
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(windowConcealed()).toBe(false);
    expect(changes).not.toHaveBeenCalled();
  });

  it("treats a hidden page as concealed", () => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    expect(windowConcealed()).toBe(true);
  });
});
