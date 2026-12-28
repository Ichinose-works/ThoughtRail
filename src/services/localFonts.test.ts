import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("shares an in-flight family enumeration and caches success across settings mounts", async () => {
  vi.resetModules();
  const { loadLocalFontFamilies } = await import('./localFonts');
  vi.mocked(invoke).mockResolvedValueOnce(['Arial', '宋体']);
  const first = loadLocalFontFamilies(), second = loadLocalFontFamilies();
  expect(first).toBe(second);
  expect(await first).toEqual(['Arial', '宋体']);
  expect(await loadLocalFontFamilies()).toEqual(['Arial', '宋体']);
  expect(invoke).toHaveBeenCalledTimes(1);
});
