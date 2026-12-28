import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH,
  SIDEBAR_WIDTH_STORAGE_KEY,
  loadSidebarWidth,
  normalizeSidebarWidth,
  persistSidebarWidth
} from "./sidebarWidthPreferences";

describe("sidebar width preferences", () => {
  it("clamps live widths to the safe range", () => {
    expect(normalizeSidebarWidth(219)).toBe(MIN_SIDEBAR_WIDTH);
    expect(normalizeSidebarWidth(333.6)).toBe(334);
    expect(normalizeSidebarWidth(481)).toBe(MAX_SIDEBAR_WIDTH);
    expect(normalizeSidebarWidth(Number.NaN)).toBe(DEFAULT_SIDEBAR_WIDTH);
  });

  it("falls back when the remembered value is absent, corrupt, or out of range", () => {
    expect(loadSidebarWidth({ getItem: () => null })).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(loadSidebarWidth({ getItem: () => "not-a-number" })).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(loadSidebarWidth({ getItem: () => "999" })).toBe(DEFAULT_SIDEBAR_WIDTH);
    expect(loadSidebarWidth({ getItem: () => "320" })).toBe(320);
    expect(loadSidebarWidth({ getItem: () => { throw new Error("blocked"); } })).toBe(
      DEFAULT_SIDEBAR_WIDTH
    );
  });

  it("persists only the normalized recent default", () => {
    const setItem = vi.fn();
    expect(persistSidebarWidth(500, { setItem })).toBe(MAX_SIDEBAR_WIDTH);
    expect(setItem).toHaveBeenCalledWith(
      SIDEBAR_WIDTH_STORAGE_KEY,
      String(MAX_SIDEBAR_WIDTH)
    );
  });
});
