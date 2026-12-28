import { describe, expect, it } from "vitest";
import {
  DEFAULT_WINDOW_SIZE,
  WINDOW_SIZE_PREFERENCES_KEY,
  canRememberWindowSize,
  clampWindowSizeToWorkArea,
  loadWindowSizePreference,
  parseWindowSizePreference,
  persistWindowSizePreference
} from "./windowSizePreferences";
import { resolveWindowPlacement, isRememberableWindowPlacement,
  type RememberedMonitor, type RememberedWindowPlacement } from "./windowSizePreferences";

function memoryStorage(initialValue: string | null = null) {
  const values = new Map<string, string>();
  if (initialValue !== null) values.set(WINDOW_SIZE_PREFERENCES_KEY, initialValue);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    value: () => values.get(WINDOW_SIZE_PREFERENCES_KEY) ?? null
  };
}

describe("window size preferences", () => {
  it("falls back for missing, malformed, tiny or implausibly large sizes", () => {
    expect(parseWindowSizePreference(null)).toEqual(DEFAULT_WINDOW_SIZE);
    expect(parseWindowSizePreference("not-json")).toEqual(DEFAULT_WINDOW_SIZE);
    expect(parseWindowSizePreference('{"width":800,"height":500}')).toEqual(DEFAULT_WINDOW_SIZE);
    expect(parseWindowSizePreference('{"width":9000,"height":5000}')).toEqual(DEFAULT_WINDOW_SIZE);
  });

  it("round-trips a valid normal window size", () => {
    const storage = memoryStorage();
    expect(persistWindowSizePreference({ width: 1279.7, height: 801.2 }, storage)).toBe(true);
    expect(storage.value()).toBe('{"width":1280,"height":801}');
    expect(loadWindowSizePreference(storage)).toEqual({ width: 1280, height: 801 });
  });

  it("does not persist an invalid size", () => {
    const storage = memoryStorage();
    expect(persistWindowSizePreference({ width: 400, height: 300 }, storage)).toBe(false);
    expect(storage.value()).toBeNull();
  });

  it("accepts only a normal window state for remembering", () => {
    const size = { width: 1280, height: 820 };
    expect(canRememberWindowSize(size, {
      maximized: false,
      minimized: false,
      fullscreen: false
    })).toBe(true);
    expect(canRememberWindowSize(size, {
      maximized: true,
      minimized: false,
      fullscreen: false
    })).toBe(false);
    expect(canRememberWindowSize(size, {
      maximized: false,
      minimized: true,
      fullscreen: false
    })).toBe(false);
    expect(canRememberWindowSize(size, {
      maximized: false,
      minimized: false,
      fullscreen: true
    })).toBe(false);
  });

  it("keeps a valid size and clamps an oversized one to the monitor work area", () => {
    expect(clampWindowSizeToWorkArea(
      { width: 1280, height: 820 },
      { width: 1920, height: 1040 }
    )).toEqual({ width: 1280, height: 820 });
    expect(clampWindowSizeToWorkArea(
      { width: 2560, height: 1440 },
      { width: 1920, height: 1040 }
    )).toEqual({ width: 1920, height: 1040 });
  });

  it("still returns a visible size on an unusually small work area", () => {
    expect(clampWindowSizeToWorkArea(
      { width: 1400, height: 900 },
      { width: 820, height: 580 }
    )).toEqual({ width: 820, height: 580 });
  });
});

const primary: RememberedMonitor = { name: "primary", scaleFactor: 1,
  workArea: { x: 0, y: 40, width: 1920, height: 1040 } };
const left: RememberedMonitor = { name: "left", scaleFactor: 1.5,
  workArea: { x: -2560, y: -200, width: 2560, height: 1400 } };
const frame = { width: 16, height: 39 };
function placement(): RememberedWindowPlacement {
  return { version: 2, width: 1100, height: 700, frame,
    position: { x: -2300, y: -100 }, monitor: left };
}

describe("window geometry migration and monitor recovery", () => {
  it("keeps the existing key and migrates a valid old size without inventing a monitor", () => {
    expect(WINDOW_SIZE_PREFERENCES_KEY).toBe("thoughtrail.window-size.v1");
    const old = parseWindowSizePreference('{"width":1200,"height":800}');
    expect(old).toEqual({ width: 1200, height: 800 });
    const restored = resolveWindowPlacement(old, [left, primary], primary, frame)!;
    expect(restored.monitor).toEqual(primary);
    expect(restored.position).toEqual({ x: 352, y: 141 });
  });
  it("round trips negative physical coordinates, logical size, frame and monitor scale", () => {
    const store = memoryStorage();
    expect(persistWindowSizePreference(placement(), store)).toBe(true);
    const saved = loadWindowSizePreference(store);
    expect(saved).toEqual(placement());
    expect(resolveWindowPlacement(saved, [primary, left], primary, frame)).toEqual(placement());
  });
  it("repositions relative to the same monitor origin after a DPI or monitor layout change", () => {
    const moved = { ...left, scaleFactor: 1, workArea: { x: -1920, y: 0, width: 1920, height: 1040 } };
    const result = resolveWindowPlacement(placement(), [primary, moved], primary, frame)!;
    expect(result.position).toEqual({ x: -1747, y: 67 });
    expect(result.width).toBe(1100);
    expect(result.height).toBe(700);
  });
  it("uses the primary work area when the saved monitor is missing or position is wholly offscreen", () => {
    for (const saved of [placement(), { ...placement(), position: { x: 900000, y: 900000 } }]) {
      const result = resolveWindowPlacement(saved, saved.position.x > 0 ? [left, primary] : [primary], primary, frame)!;
      expect(result.monitor).toEqual(primary);
      expect(result.position).toEqual({ x: 402, y: 191 });
    }
  });
  it("keeps separate session positions after display reidentification and preserves intentional overlap", () => {
    const old = { ...primary, name: "previous device name" };
    const positions = [{x: 32, y: 57}, {x: 750, y: 338}, {x: 32, y: 57}];
    const resolved = positions.map(position => resolveWindowPlacement(
      { ...placement(), monitor: old, position }, [primary], primary, frame, undefined, true
    )?.position);
    expect(resolved).toEqual(positions);
    const renamedLeft = { ...left, name: "re-enumerated secondary" };
    expect(resolveWindowPlacement(placement(), [primary, renamedLeft], primary, frame, undefined, true))
      .toEqual({ ...placement(), monitor: renamedLeft });
    const restored = resolveWindowPlacement(placement(), [primary], primary, frame, undefined, true)!;
    expect(restored.monitor).toEqual(primary);
    expect(restored.position.x).toBeGreaterThan(0);
    expect(restored.position.x).toBeLessThan(402);
  });
  it("keeps two windows distinct on their own display after a lower resolution appears", () => {
    const wide = { ...primary, name: "right", workArea: { x: 1920, y: 0, width: 3840, height: 1440 } };
    const narrow = { ...wide, workArea: { x: 1920, y: 0, width: 1600, height: 1000 } };
    const placed = [3800, 4500].map(x => resolveWindowPlacement(
      { ...placement(), monitor: wide, position: { x, y: 200 } },
      [primary, narrow], primary, frame, undefined, true
    )!);
    expect(placed.map(item => item.monitor.name)).toEqual(["right", "right"]);
    expect(placed[0].position.x).toBeLessThan(placed[1].position.x);
    expect(placed[1].position.x + placed[1].width + frame.width).toBeLessThanOrEqual(3520);
  });
  it("clamps all outer edges including decorations and top/left taskbars", () => {
    const monitor = { ...primary, workArea: { x: 60, y: 40, width: 900, height: 600 } };
    const result = resolveWindowPlacement(placement(), [monitor], monitor, frame)!;
    expect(result.position).toEqual({ x: 60, y: 40 });
    expect(result.width).toBe(884); expect(result.height).toBe(561);
    expect(isRememberableWindowPlacement(result)).toBe(true);
    const store = memoryStorage();
    expect(persistWindowSizePreference(result, store)).toBe(true);
    expect(loadWindowSizePreference(store)).toEqual(result);
  });
  it("offsets new windows from their parent on its monitor and clamps near the bottom right", () => {
    const result = resolveWindowPlacement(placement(), [primary, left], primary, frame,
      { monitor: left, position: { x: -2400, y: -150 } })!;
    expect(result.position).toEqual({ x: -2352, y: -102 });
    const edge = resolveWindowPlacement(placement(), [primary, left], primary, frame,
      { monitor: left, position: { x: -100, y: 900 } })!;
    expect(edge.position).toEqual({ x: -1674, y: 91 });
  });
  it("safely handles unavailable monitors and unnamed monitor identity", () => {
    expect(resolveWindowPlacement(placement(), [], null, frame)).toBeNull();
    const unnamed = { ...left, name: null };
    expect(resolveWindowPlacement({ ...placement(), monitor: unnamed }, [primary, unnamed], primary, frame)?.monitor).toEqual(unnamed);
  });
  it("rejects unknown versions, excessive data, malformed geometry and inaccessible storage", () => {
    for (const raw of [" ".repeat(4097), "[]", "3", '"text"', JSON.stringify({ ...placement(), version: 99 }),
      JSON.stringify({ ...placement(), monitor: { ...left, scaleFactor: 0 } }),
      JSON.stringify({ ...placement(), position: { x: 1e9, y: 3 } }),
      JSON.stringify({ ...placement(), frame: { width: -1, height: 20 } })]) {
      expect(parseWindowSizePreference(raw)).toEqual(DEFAULT_WINDOW_SIZE);
    }
    const blocked = { getItem() { throw Error("blocked"); }, setItem() { throw Error("full"); } };
    expect(loadWindowSizePreference(blocked)).toEqual(DEFAULT_WINDOW_SIZE);
    expect(persistWindowSizePreference(placement(), blocked)).toBe(false);
  });
});
