// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageAsset } from "./types";

const load = vi.hoisted(() => vi.fn());
vi.mock("./services/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./services/vault")>()),
  loadVaultImagePresentation: load
}));

import { IMAGE_RETRY_DELAYS, setThoughtRailImageAssets, thoughtRailImageExtensions } from "./imageExtensions";
import { IMAGE_ASSETS_MISSING_EVENT } from "./utils/imageAssetList";

const id = "01a20b0c-b3c0-77a3-a903-7e5469738e8d";
const asset: ImageAsset = { id, sha256: "a".repeat(64), mimeType: "image/png", relativePath: "assets/a.png", sizeBytes: 10, createdAt: 1 };
const body = `![图](thoughtrail-asset://${id})`;

function mount() {
  const parent = document.createElement("div");
  document.body.append(parent);
  const view = new EditorView({ doc: body, extensions: thoughtRailImageExtensions, parent });
  return { view, parent };
}
const flush = async () => { for (let index = 0; index < 4; index++) await Promise.resolve(); };

describe("image previews recover in a busy window", () => {
  beforeEach(() => {
    vi.useFakeTimers(); load.mockReset();
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.replaceChildren(); });

  it("asks the window for an asset list when the document names an unlisted image", async () => {
    const missing: string[][] = [];
    document.addEventListener(IMAGE_ASSETS_MISSING_EVENT, event => missing.push((event as CustomEvent).detail.assetIds));
    const { view } = mount();
    await flush();
    expect(missing).toEqual([[id]]);
    // The same missing set is reported once, not on every keystroke.
    view.dispatch({ changes: { from: 0, insert: "前" } });
    expect(missing).toHaveLength(1);
    load.mockResolvedValue({ url: "blob:ok", width: 10, height: 10 });
    view.dispatch({ effects: setThoughtRailImageAssets.of([asset]) });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    view.destroy();
  });

  it("retries a failed read with backoff instead of keeping the failure for the editor's lifetime", async () => {
    load.mockRejectedValueOnce(new Error("busy")).mockResolvedValue({ url: "blob:ok", width: 10, height: 10 });
    const { view } = mount();
    view.dispatch({ effects: setThoughtRailImageAssets.of([asset]) });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    expect(view.contentDOM.querySelector(".tr-image-preview--missing")).not.toBeNull();
    await vi.advanceTimersByTimeAsync(IMAGE_RETRY_DELAYS[0]);
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.contentDOM.querySelector(".tr-image-preview--missing")).toBeNull();
    expect(view.contentDOM.querySelector(".tr-image-preview img")).not.toBeNull();
    view.destroy();
  });

  it("retries at once when the window refreshes its asset list", async () => {
    load.mockRejectedValue(new Error("busy"));
    const { view } = mount();
    view.dispatch({ effects: setThoughtRailImageAssets.of([asset]) });
    await flush();
    expect(load).toHaveBeenCalledTimes(1);
    load.mockResolvedValue({ url: "blob:ok", width: 10, height: 10 });
    view.dispatch({ effects: setThoughtRailImageAssets.of([{ ...asset }]) });
    await flush();
    expect(load).toHaveBeenCalledTimes(2);
    view.destroy();
    // No timer keeps running after the editor is gone.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(2);
  });
});
