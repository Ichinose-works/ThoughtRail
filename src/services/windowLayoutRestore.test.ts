// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";

const port = vi.hoisted(() => ({
  invoke: vi.fn(), initialize: vi.fn(), show: vi.fn(), isMinimized: vi.fn(), unminimize: vi.fn(),
  isFullscreen: vi.fn(), setFullscreen: vi.fn(), isMaximized: vi.fn(), unmaximize: vi.fn(),
  maximize: vi.fn(), minimize: vi.fn(), listen: vi.fn(), isVisible: vi.fn()
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: port.invoke }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => port }));
vi.mock("./windowPresentation", () => ({ currentWindowSizeSession: () => port }));

const payload = { version: 1, sidebar: null, bodies: [], temporaryIds: [], titleDrafts: [], sidebarNameDrafts: [],
  search: { query: "", fields: "all", wholeLibrary: false }, selection: { ids: [], mode: false, flowOnly: false },
  previewId: null, dialogs: { settings: false, aiQueue: false, transfer: false } };
beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks();
  port.isMinimized.mockResolvedValue(true); port.isFullscreen.mockResolvedValue(true); port.isMaximized.mockResolvedValue(true);
  port.isVisible.mockResolvedValue(true);
});
/** Answers the restore with `record` and the later presentation call with `deferred`. */
function answer(record: unknown, deferred = false) {
  port.invoke.mockImplementation(async (command: string) =>
    command === "restore_window_session" ? record : command === "present_restored_window" ? deferred : undefined);
}

it("normalizes a reused native window before applying layout geometry, then honors explicit activation", async () => {
  const { initializeWindowSession, workspaceContentPainted } = await import("./windowSessions");
  const stop = vi.fn();
  port.listen.mockResolvedValue(stop);
  answer({ id: "w", libraryId: "test", payload: { ...payload, workspaceRestore: true,
    presentation: { minimized: true, fullscreen: false, maximized: true } } });
  await initializeWindowSession();
  const order = [port.unminimize, port.setFullscreen, port.unmaximize, port.initialize, port.maximize, port.show]
    .map(fn => fn.mock.invocationCallOrder[0]);
  expect(order.every(index => typeof index === "number")).toBe(true);
  expect(order).toEqual([...order].sort((a, b) => a - b));
  expect(port.setFullscreen).toHaveBeenCalledWith(false);
  expect(port.listen.mock.calls[0][0]).toBe("thoughtrail-explicit-window-focus");
  port.listen.mock.calls[0][1]();
  workspaceContentPainted(null);
  await Promise.resolve();
  expect(stop).toHaveBeenCalledOnce();
  expect(port.minimize).not.toHaveBeenCalled();
});

it("preserves ordinary startup behavior for records predating explicit workspaces", async () => {
  const { initializeWindowSession } = await import("./windowSessions");
  answer({ id: "w", libraryId: "test", payload });
  await initializeWindowSession();
  expect(port.initialize).toHaveBeenCalledOnce(); expect(port.show).toHaveBeenCalledOnce();
  expect(port.unminimize).not.toHaveBeenCalled(); expect(port.unmaximize).not.toHaveBeenCalled();
  expect(port.setFullscreen).not.toHaveBeenCalled(); expect(port.listen).not.toHaveBeenCalled();
});

it("leaves a restored startup window hidden for the others, then minimizes it only once shown (M37)", async () => {
  vi.useFakeTimers();
  try {
    const { initializeWindowSession, workspaceContentPainted } = await import("./windowSessions");
    port.listen.mockResolvedValue(vi.fn());
    answer({ id: "w", libraryId: "test", payload: { ...payload,
      presentation: { minimized: true, fullscreen: true, maximized: true } } }, true);
    await initializeWindowSession();
    expect(port.invoke).toHaveBeenLastCalledWith("present_restored_window", { maximized: true, fullscreen: true });
    // The backend shows, maximizes and stacks it together with the other windows.
    expect(port.show).not.toHaveBeenCalled(); expect(port.maximize).not.toHaveBeenCalled();
    expect(port.setFullscreen).not.toHaveBeenCalled();
    port.isVisible.mockResolvedValue(false);
    const body = document.createElement("div"); body.className = "workspace-empty-state";
    Object.defineProperty(body, "getBoundingClientRect", { value: () => ({ height: 10 }) });
    document.body.append(body);
    vi.spyOn(window, "requestAnimationFrame").mockImplementation(callback => { callback(0); return 1; });
    workspaceContentPainted(null);
    await vi.advanceTimersByTimeAsync(2000);
    expect(port.minimize).not.toHaveBeenCalled();
    port.isVisible.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(port.invoke).toHaveBeenCalledWith("wait_for_restored_window_frame");
    // Minimized natively without activating another window; the plain minimize is only a fallback.
    expect(port.invoke).toHaveBeenLastCalledWith("minimize_restored_window");
    expect(port.minimize).not.toHaveBeenCalled();
  } finally { vi.useRealTimers(); document.body.replaceChildren(); }
});

it("shows itself when the restore fails or the window is not part of a startup batch", async () => {
  const { initializeWindowSession } = await import("./windowSessions");
  port.invoke.mockImplementation(async (command: string) => {
    if (command === "restore_window_session") throw new Error("日志未初始化");
    throw new Error("命令不可用");
  });
  await expect(initializeWindowSession()).rejects.toThrow("日志未初始化");
  expect(port.show).toHaveBeenCalledOnce();
});
