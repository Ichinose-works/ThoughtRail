import { describe, expect, it } from "vitest";
import { SEARCH_PANEL_POSITION_KEY, STATISTICS_PANEL_POSITION_KEY, clampSearchPanelPosition, loadSearchPanelPosition,
  parseSearchPanelPosition, saveSearchPanelPosition } from "./searchPanelPosition";

function owner(raw: string | null = null) {
  const values = new Map<string, string>();
  if (raw !== null) values.set(SEARCH_PANEL_POSITION_KEY, raw);
  const sessionStorage = { getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); } };
  return { window: { sessionStorage } as unknown as Window, values };
}
describe("floating search position", () => {
  it("stores only versioned client coordinates and restores in the same window", () => {
    const a = owner();
    saveSearchPanelPosition(a.window, { left: 71, top: 92 });
    expect(loadSearchPanelPosition(a.window)).toEqual({ left: 71, top: 92 });
    expect([...a.values.values()]).toEqual(['{"version":1,"left":71,"top":92}']);
    expect(loadSearchPanelPosition(owner([...a.values.values()][0]).window)).toEqual({ left: 71, top: 92 });
  });
  it("does not move a second live window when the first changes", () => {
    const a = owner(), b = owner();
    saveSearchPanelPosition(a.window, { left: 100, top: 200 });
    expect(loadSearchPanelPosition(b.window)).toBeNull();
    saveSearchPanelPosition(b.window, { left: 300, top: 400 });
    expect(loadSearchPanelPosition(a.window)).toEqual({ left: 100, top: 200 });
  });
  it("keeps statistics separate from search and other windows using the same storage rules", () => {
    const a = owner(), b = owner();
    saveSearchPanelPosition(a.window, { left: 30, top: 40 }, STATISTICS_PANEL_POSITION_KEY);
    saveSearchPanelPosition(a.window, { left: 90, top: 100 });
    expect(loadSearchPanelPosition(a.window, STATISTICS_PANEL_POSITION_KEY)).toEqual({ left: 30, top: 40 });
    expect(loadSearchPanelPosition(a.window)).toEqual({ left: 90, top: 100 });
    expect(loadSearchPanelPosition(b.window, STATISTICS_PANEL_POSITION_KEY)).toBeNull();
  });
  it.each([null, "broken", "null", '{"version":0,"left":1,"top":2}',
    '{"version":1,"left":"1","top":2}', '{"version":1,"left":-1,"top":2}',
    '{"version":1,"left":1e999,"top":2}', '{"version":1,"left":1,"top":1000001}',
    " ".repeat(257)])("rejects corrupt/obsolete/oversized coordinates: %s", raw => {
    expect(parseSearchPanelPosition(raw)).toBeNull();
  });
  it("keeps usable memory when access to storage throws", () => {
    const blocked = Object.defineProperty({}, "sessionStorage", { get() { throw Error("blocked"); } }) as Window;
    expect(loadSearchPanelPosition(blocked)).toBeNull();
    saveSearchPanelPosition(blocked, { left: 12, top: 20 });
    expect(loadSearchPanelPosition(blocked)).toEqual({ left: 12, top: 20 });
  });
  it("clamps to the measured dimensions, including taller replacement feedback", () => {
    const viewport = { width: 960, height: 640 };
    expect(clampSearchPanelPosition({ left: 900, top: 600 }, { width: 560, height: 170 }, viewport))
      .toEqual({ left: 392, top: 462 });
    expect(clampSearchPanelPosition({ left: 392, top: 462 }, { width: 560, height: 300 }, viewport))
      .toEqual({ left: 392, top: 332 });
    expect(clampSearchPanelPosition({ left: -900, top: -600 }, { width: 344, height: 200 }, { width: 360, height: 300 }))
      .toEqual({ left: 8, top: 8 });
  });
});
