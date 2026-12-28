// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { currentWindowSizeSession, readNormalPlacement, WindowSizeMemorySession, type WindowMemoryPort } from "./windowPresentation";
import { WINDOW_SIZE_PREFERENCES_KEY, loadWindowSizePreference, type RememberedWindowPlacement } from "../utils/windowSizePreferences";

const native = vi.hoisted(() => ({
  isMaximized: vi.fn(), isMinimized: vi.fn(), isFullscreen: vi.fn(), scaleFactor: vi.fn(),
  outerPosition: vi.fn(), outerSize: vi.fn(), innerSize: vi.fn(), currentMonitor: vi.fn(),
  availableMonitors: vi.fn(), primaryMonitor: vi.fn(), setMinSize: vi.fn(), setPosition: vi.fn(), setSize: vi.fn()
}));
vi.mock("@tauri-apps/api/window", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/window")>(),
  getCurrentWindow: () => native, currentMonitor: native.currentMonitor,
  availableMonitors: native.availableMonitors, primaryMonitor: native.primaryMonitor
}));
const a: RememberedWindowPlacement = { version: 2, width: 1200, height: 800,
  position: { x: -1800, y: 50 }, frame: { width: 16, height: 39 },
  monitor: { name: "left", scaleFactor: 1, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } } };
const b: RememberedWindowPlacement = { ...a, position: { x: -1650, y: 150 }, width: 1050, height: 680 };
function storage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); } };
}
function port(label = "workspace-test", value: RememberedWindowPlacement | null = a): WindowMemoryPort {
  return { label, readNormal: vi.fn().mockResolvedValue(value), restore: vi.fn().mockResolvedValue(undefined) };
}
beforeEach(() => {
  vi.resetAllMocks();
  native.isMaximized.mockResolvedValue(false); native.isMinimized.mockResolvedValue(false); native.isFullscreen.mockResolvedValue(false);
  native.scaleFactor.mockResolvedValue(1); native.outerPosition.mockResolvedValue(a.position);
  native.innerSize.mockResolvedValue({ width: 1200, height: 800 }); native.outerSize.mockResolvedValue({ width: 1216, height: 839 });
  native.currentMonitor.mockResolvedValue({ name: "left", scaleFactor: 1,
    workArea: { position: { x: -1920, y: 0 }, size: { width: 1920, height: 1040 } } });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("normal native window snapshots", () => {
  it("reads physical screen coordinates separately from logical client size and frame", async () => {
    expect(await readNormalPlacement()).toEqual(a);
  });
  it.each(["isMaximized", "isMinimized", "isFullscreen"] as const)("ignores %s windows", async (field) => {
    native[field].mockResolvedValue(true);
    expect(await readNormalPlacement()).toBeNull(); expect(native.innerSize).not.toHaveBeenCalled();
  });
  it("rejects a delayed snapshot crossing a presentation, position, size or DPI transition", async () => {
    native.isMaximized.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    expect(await readNormalPlacement()).toBeNull();
    native.outerPosition.mockResolvedValueOnce(a.position).mockResolvedValueOnce(b.position);
    expect(await readNormalPlacement()).toBeNull();
    native.innerSize.mockResolvedValueOnce({ width: 1200, height: 800 }).mockResolvedValueOnce({ width: 1300, height: 800 });
    expect(await readNormalPlacement()).toBeNull();
    native.scaleFactor.mockResolvedValueOnce(1).mockResolvedValueOnce(1.5);
    expect(await readNormalPlacement()).toBeNull();
  });
  it("refuses unavailable monitors, impossible scale and transitional decoration sizes", async () => {
    native.scaleFactor.mockResolvedValue(0); expect(await readNormalPlacement()).toBeNull();
    native.scaleFactor.mockResolvedValue(1); native.outerSize.mockResolvedValue({ width: 0, height: 0 });
    expect(await readNormalPlacement()).toBeNull();
    native.currentMonitor.mockResolvedValue(null); expect(await readNormalPlacement()).toBeNull();
  });
});

describe("window geometry session and final-close preference", () => {
  it("initializes main exactly once under concurrent remounts and does not restore child windows from a global position", async () => {
    const main = port("main"); const session = new WindowSizeMemorySession(main, storage());
    await Promise.all([session.initialize(), session.initialize(), session.initialize()]);
    await session.initialize(); expect(main.restore).toHaveBeenCalledTimes(1);
    const child = port(); await new WindowSizeMemorySession(child, storage()).initialize();
    expect(child.restore).not.toHaveBeenCalled();
  });
  it("keeps live windows independent and restores the last closed window even when that window is now maximized", async () => {
    const shared = storage(), ap = port(), bp = port("workspace-b", b);
    const as = new WindowSizeMemorySession(ap, shared), bs = new WindowSizeMemorySession(bp, shared);
    await as.initialize(); await bs.initialize();
    expect(shared.getItem(WINDOW_SIZE_PREFERENCES_KEY)).toBeNull();
    await bs.closeWindow(async () => {}); expect(loadWindowSizePreference(shared)).toEqual(b);
    vi.mocked(ap.readNormal).mockResolvedValue(null);
    await as.closeWindow(async () => {}); expect(loadWindowSizePreference(shared)).toEqual(a);
    const main = port("main"); await new WindowSizeMemorySession(main, shared).initialize();
    expect(main.restore).toHaveBeenCalledWith(a, a.frame);
  });
  it("ignores obsolete in-flight samples and still flushes an immediate normal move on close", async () => {
    const p = port(); const shared = storage(); const session = new WindowSizeMemorySession(p, shared);
    await session.initialize();
    let finish!: (value: RememberedWindowPlacement) => void;
    vi.mocked(p.readNormal).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const pending = session.capture(); await Promise.resolve(); await Promise.resolve();
    session.changed(); finish(b);
    expect(await pending).toEqual(a);
    vi.mocked(p.readNormal).mockResolvedValue(b);
    await session.closeWindow(async () => {}); expect(loadWindowSizePreference(shared)).toEqual(b);
  });
  it("rolls back a rejected native close and lets blocked preference storage fall through to safe destruction", async () => {
    const shared = storage(); shared.setItem(WINDOW_SIZE_PREFERENCES_KEY, JSON.stringify(b));
    const session = new WindowSizeMemorySession(port(), shared);
    await expect(session.closeWindow(async () => { throw Error("close refused"); })).rejects.toThrow("close refused");
    expect(loadWindowSizePreference(shared)).toEqual(b);
    const blocked = { getItem() { throw Error("blocked"); }, setItem() { throw Error("full"); } };
    const destroy = vi.fn().mockResolvedValue(undefined);
    await new WindowSizeMemorySession(port(), blocked).closeWindow(destroy);
    expect(destroy).toHaveBeenCalledTimes(1);
  });
  it("serializes final save plus destruction across libraries, not merely each window's sampling", async () => {
    let lockTail = Promise.resolve();
    const keys: string[] = [];
    vi.stubGlobal("navigator", { locks: { request(key: string, callback: () => Promise<void>) {
      keys.push(key); const next = lockTail.then(callback); lockTail = next.catch(() => {}); return next;
    } } });
    const shared = storage(), order: string[] = [];
    const as = new WindowSizeMemorySession(port(), shared), bs = new WindowSizeMemorySession(port("workspace-b", b), shared);
    let finish!: () => void;
    const ac = as.closeWindow(() => new Promise<void>((resolve) => { order.push("a"); finish = resolve; }));
    const bc = bs.closeWindow(async () => { order.push("b"); });
    await vi.waitFor(() => expect(order).toEqual(["a"]));
    expect(loadWindowSizePreference(shared)).toEqual(a); finish(); await Promise.all([ac, bc]);
    expect(order).toEqual(["a", "b"]); expect(loadWindowSizePreference(shared)).toEqual(b);
    expect(new Set(keys).size).toBe(1);
  });
  it("does not block startup or close when native geometry is unavailable", async () => {
    const p = port("main"); vi.mocked(p.readNormal).mockRejectedValue(Error("unavailable"));
    const destroy = vi.fn().mockResolvedValue(undefined), shared = storage();
    const session = new WindowSizeMemorySession(p, shared);
    await session.initialize(); await session.closeWindow(destroy);
    expect(destroy).toHaveBeenCalledTimes(1); expect(shared.getItem(WINDOW_SIZE_PREFERENCES_KEY)).toBeNull();
  });
  it("restores the session's own bounds when the first native sample fails during startup", async () => {
    const p = port("workspace-restored");
    vi.mocked(p.readNormal).mockRejectedValueOnce(Error("display not ready")).mockResolvedValue(null);
    const session = new WindowSizeMemorySession(p, storage());
    await session.initialize(b);
    expect(p.restore).toHaveBeenCalledWith(b, b.frame, true);
    expect(await session.capture()).toEqual(b);
  });
  it("retries session placement if Windows initially reports no displays", async () => {
    const monitor = await native.currentMonitor();
    native.availableMonitors.mockResolvedValueOnce([]).mockResolvedValue([monitor]);
    native.primaryMonitor.mockResolvedValueOnce(null).mockResolvedValue(monitor);
    await currentWindowSizeSession().initialize(b);
    expect(native.availableMonitors).toHaveBeenCalledTimes(2);
    expect(native.setPosition).toHaveBeenCalledWith(expect.objectContaining(b.position));
  });
});
