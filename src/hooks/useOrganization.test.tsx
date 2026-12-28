// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { ORGANIZATION_WATCH_RETRY_MS, useOrganization } from "./useOrganization";
import { listenOrganizationStatus, organizeLibrary, watchOrganization, type OrganizationStatusEvent } from "../services/organization";
import { MINIMIZE_CHECK_DELAY_MS, resetWindowConcealmentForTests } from "../services/windowVisibility";

const nativeWindow = vi.hoisted(() => ({ minimized: false }));
const listeners = vi.hoisted(() => new Set<(event: OrganizationStatusEvent) => void>());
vi.mock("../services/organization", () => ({
  watchOrganization: vi.fn(), organizeLibrary: vi.fn(), listenOrganizationStatus: vi.fn()
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onResized: async () => () => {}, isMinimized: async () => nativeWindow.minimized })
}));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); resetWindowConcealmentForTests(); nativeWindow.minimized = false; listeners.clear(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
const emit = (event: OrganizationStatusEvent) => act(async () => { listeners.forEach(listener => listener(event)); });
async function setup(sync: () => Promise<unknown>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(listenOrganizationStatus).mockImplementation(async handler => {
    listeners.add(handler);
    return () => { listeners.delete(handler); };
  });
  const host = document.createElement("div"), root = createRoot(host), error = vi.fn();
  let current!: ReturnType<typeof useOrganization>;
  function Probe({ binding }: { binding: string }) {
    current = useOrganization(binding, sync, error);
    return <span>{String(current.foldersFirst)}</span>;
  }
  const render = async (binding: string) => act(async () => root.render(<Probe binding={binding} />));
  await render("a:1");
  return { get current() { return current; }, host, error, render, close: () => act(async () => root.unmount()) };
}

it("refreshes the initial binding and never lets an older report replace a completed operation", async () => {
  const waiting = deferred<void>(), sync = vi.fn().mockImplementationOnce(() => waiting.promise).mockResolvedValue(undefined);
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 1, foldersFirst: false });
  vi.mocked(organizeLibrary).mockResolvedValue({ revision: "new", undoId: null, status: { generation: 2, foldersFirst: true } });
  const probe = await setup(sync);
  try {
    expect(listenOrganizationStatus).toHaveBeenCalledBefore(vi.mocked(watchOrganization));
    expect(sync).toHaveBeenCalledTimes(1);
    await act(async () => { await probe.current.perform({ command: "setFoldersFirst", enabled: true }); });
    await act(async () => waiting.resolve());
    expect(probe.host.textContent).toBe("true");
    // The watcher read before the commit and reports afterwards.
    await emit({ libraryId: "a", status: { generation: 1, foldersFirst: false } });
    expect(probe.host.textContent).toBe("true");
    expect(sync).toHaveBeenCalledTimes(2);
  } finally { await probe.close(); }
});

it("lets a report received while hidden reuse the read the restored window starts", async () => {
  const sync = vi.fn().mockResolvedValue(undefined), syncSince = vi.fn().mockResolvedValue(undefined);
  let reads = 4;
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 1, foldersFirst: false });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(listenOrganizationStatus).mockImplementation(async handler => {
    listeners.add(handler);
    return () => { listeners.delete(handler); };
  });
  const root = createRoot(document.createElement("div"));
  function Probe() { useOrganization("a:1", sync, vi.fn(), { mark: () => reads, sync: syncSince }); return null; }
  await act(async () => root.render(<Probe />));
  try {
    expect(syncSince).toHaveBeenLastCalledWith(4);
    expect(sync).not.toHaveBeenCalled();
    nativeWindow.minimized = true;
    await act(async () => { globalThis.dispatchEvent(new Event("blur")); await new Promise(done => setTimeout(done, MINIMIZE_CHECK_DELAY_MS + 20)); });
    await emit({ libraryId: "a", status: { generation: 2, foldersFirst: true } });
    expect(syncSince).toHaveBeenCalledTimes(1);
    // The restored window starts its own read before the report is applied.
    reads = 5;
    nativeWindow.minimized = false;
    await act(async () => { globalThis.dispatchEvent(new Event("focus")); await new Promise(done => setTimeout(done, MINIMIZE_CHECK_DELAY_MS + 20)); });
    await vi.waitFor(() => expect(syncSince).toHaveBeenCalledTimes(2));
    expect(syncSince).toHaveBeenLastCalledWith(4);
    expect(sync).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it("refreshes once for each newer generation of its own library", async () => {
  const sync = vi.fn().mockResolvedValue(undefined);
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 3, foldersFirst: false });
  const probe = await setup(sync);
  try {
    expect(sync).toHaveBeenCalledTimes(1);
    await emit({ libraryId: "other", status: { generation: 9, foldersFirst: true } });
    await emit({ libraryId: "a", status: { generation: 3, foldersFirst: false } });
    expect(sync).toHaveBeenCalledTimes(1);
    await emit({ libraryId: "a", status: { generation: 4, foldersFirst: true } });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(probe.host.textContent).toBe("true");
    await emit({ libraryId: "a", error: "database is locked" });
    expect(probe.error).toHaveBeenCalledWith("无法同步外部整理：database is locked");
  } finally { await probe.close(); }
});

it("ignores a late response and reports from the old library", async () => {
  const old = deferred<{ generation: number; foldersFirst: boolean }>();
  vi.mocked(watchOrganization).mockReturnValueOnce(old.promise).mockResolvedValue({ generation: 1, foldersFirst: false });
  const probe = await setup(vi.fn().mockResolvedValue(undefined));
  try {
    await probe.render("b:2");
    expect(listeners.size).toBe(1);
    await act(async () => old.resolve({ generation: 50, foldersFirst: true }));
    await emit({ libraryId: "a", status: { generation: 60, foldersFirst: true } });
    expect(probe.host.textContent).toBe("false");
  } finally { await probe.close(); }
});

it("retains the committed undo receipt when refreshing the window fails", async () => {
  const sync = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("offline"));
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 0, foldersFirst: false });
  const receipt = { revision: "new", undoId: "receipt", status: { generation: 1, foldersFirst: false } };
  vi.mocked(organizeLibrary).mockResolvedValue(receipt);
  const probe = await setup(sync);
  try {
    await act(async () => expect(await probe.current.perform({ command: "undo", undoId: "old" })).toEqual(receipt));
    expect(probe.error).toHaveBeenCalledWith(expect.stringContaining("整理已完成，但刷新失败"));
  } finally { await probe.close(); }
});

it("tries again when the library could not be watched", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(watchOrganization).mockRejectedValueOnce(new Error("busy")).mockResolvedValue({ generation: 2, foldersFirst: true });
  const sync = vi.fn().mockResolvedValue(undefined);
  const probe = await setup(sync);
  try {
    expect(probe.error).toHaveBeenCalledWith("无法同步外部整理：Error: busy");
    expect(sync).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(ORGANIZATION_WATCH_RETRY_MS); });
    expect(watchOrganization).toHaveBeenCalledTimes(2);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(probe.host.textContent).toBe("true");
  } finally { await probe.close(); vi.useRealTimers(); }
});

it("keeps only the latest report while hidden and refreshes once when shown", async () => {
  let visibility: DocumentVisibilityState = "visible";
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 1, foldersFirst: false });
  const sync = vi.fn().mockResolvedValue(undefined);
  const probe = await setup(sync);
  try {
    expect(sync).toHaveBeenCalledTimes(1);
    visibility = "hidden";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    await emit({ libraryId: "a", status: { generation: 2, foldersFirst: false } });
    await emit({ libraryId: "a", status: { generation: 3, foldersFirst: true } });
    expect(sync).toHaveBeenCalledTimes(1);
    visibility = "visible";
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(probe.host.textContent).toBe("true");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(sync).toHaveBeenCalledTimes(2);
  } finally {
    await probe.close();
    delete (document as { visibilityState?: unknown }).visibilityState;
  }
});

it("defers reports while the window is minimized although WebView2 still reports the page visible", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  vi.spyOn(document, "hasFocus").mockImplementation(() => false);
  vi.mocked(watchOrganization).mockResolvedValue({ generation: 1, foldersFirst: false });
  const sync = vi.fn().mockResolvedValue(undefined);
  const probe = await setup(sync);
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(sync).toHaveBeenCalledTimes(1);
    nativeWindow.minimized = true;
    await act(async () => { window.dispatchEvent(new Event("blur")); await vi.advanceTimersByTimeAsync(MINIMIZE_CHECK_DELAY_MS); });
    expect(document.visibilityState).toBe("visible");
    await emit({ libraryId: "a", status: { generation: 2, foldersFirst: true } });
    expect(sync).toHaveBeenCalledTimes(1);
    nativeWindow.minimized = false;
    await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(MINIMIZE_CHECK_DELAY_MS); });
    expect(sync).toHaveBeenCalledTimes(2);
    expect(probe.host.textContent).toBe("true");
  } finally {
    await probe.close();
    vi.useRealTimers(); vi.restoreAllMocks();
  }
});
