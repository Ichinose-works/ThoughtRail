import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageAsset } from "../types";
import { IMAGE_ASSET_RELOAD_DELAYS, MissingImageAssetReloader, mergeRecentImageImports, recordImageImport, type RecentImageImports } from "./imageAssetList";

const image = (id: string) => ({ id, sha256: id.repeat(64).slice(0, 64), mimeType: "image/png" }) as ImageAsset;

describe("asset list reads that race a paste", () => {
  it("keeps an image imported after the read started", () => {
    const imports: RecentImageImports = new Map();
    const before = 0;
    recordImageImport(imports, image("b"), 1);
    expect(mergeRecentImageImports([image("a")], imports, before).map(asset => asset.id)).toEqual(["a", "b"]);
    // A later read that started after the import is authoritative.
    expect(mergeRecentImageImports([image("a")], imports, 1).map(asset => asset.id)).toEqual(["a"]);
    expect(imports.size).toBe(0);
  });

  it("does not duplicate an import the read already returned", () => {
    const imports: RecentImageImports = new Map();
    recordImageImport(imports, image("b"), 1);
    expect(mergeRecentImageImports([image("a"), image("b")], imports, 0).map(asset => asset.id)).toEqual(["a", "b"]);
  });
});

describe("missing image asset reloads", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reloads once for a batch of reports and stops when the asset appears", async () => {
    let listed: ImageAsset[] = [];
    const reload = vi.fn(async () => listed);
    const reloader = new MissingImageAssetReloader(reload);
    reloader.request(["x"]);
    reloader.request(["x"]);
    await vi.advanceTimersByTimeAsync(IMAGE_ASSET_RELOAD_DELAYS[0]);
    expect(reload).toHaveBeenCalledTimes(1);
    listed = [image("x")];
    await vi.advanceTimersByTimeAsync(IMAGE_ASSET_RELOAD_DELAYS[1]);
    expect(reload).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(reload).toHaveBeenCalledTimes(2);
    reloader.dispose();
  });

  it("gives up on an id that never appears", async () => {
    const reload = vi.fn(async () => [] as ImageAsset[]);
    const reloader = new MissingImageAssetReloader(reload);
    reloader.request(["gone"]);
    await vi.advanceTimersByTimeAsync(IMAGE_ASSET_RELOAD_DELAYS.reduce((sum, delay) => sum + delay, 0) + 60_000);
    expect(reload).toHaveBeenCalledTimes(IMAGE_ASSET_RELOAD_DELAYS.length);
    reloader.dispose();
  });
});
