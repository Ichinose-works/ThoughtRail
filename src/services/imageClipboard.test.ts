// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImageAsset } from "../types";
import { copyImageAssetToClipboard, imageAsPng } from "./imageClipboard";
import { loadVaultImageBlob, rememberCopiedImage } from "./vault";

vi.mock("./vault", () => ({ loadVaultImageBlob: vi.fn(), rememberCopiedImage: vi.fn() }));
const asset = (mimeType: string) => ({ id: "00000000-0000-4000-8000-000000000001", sha256: "a", mimeType } as ImageAsset);

class FakeClipboardItem {
  constructor(readonly items: Record<string, Promise<Blob> | Blob>) {}
}
let written: FakeClipboardItem[] = [];
let write: ReturnType<typeof vi.fn>;

beforeEach(() => {
  written = [];
  write = vi.fn(async (items: FakeClipboardItem[]) => {
    written = items;
    // Like Chromium, wait for every promised representation before writing.
    for (const item of items) for (const value of Object.values(item.items)) await value;
  });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write } });
  vi.mocked(loadVaultImageBlob).mockReset();
  vi.mocked(rememberCopiedImage).mockReset().mockResolvedValue(undefined);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("copying an image", () => {
  it("writes a PNG original unchanged as image/png", async () => {
    const original = new Blob(["png-bytes"], { type: "image/png" });
    vi.mocked(loadVaultImageBlob).mockResolvedValue(original);
    await expect(copyImageAssetToClipboard(asset("image/png"))).resolves.toBeUndefined();
    expect(write).toHaveBeenCalledTimes(1);
    expect(await written[0].items["image/png"]).toBe(original);
  });

  it("remembers the reference only after the clipboard took the picture (M37)", async () => {
    vi.mocked(loadVaultImageBlob).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    await copyImageAssetToClipboard(asset("image/png"), { alt: "原图", width: 480 });
    expect(rememberCopiedImage).toHaveBeenCalledWith({ assetId: "00000000-0000-4000-8000-000000000001", alt: "原图", width: 480 });
    // The copy itself succeeded; failing to remember only means a paste imports again.
    vi.mocked(rememberCopiedImage).mockClear().mockRejectedValueOnce(new Error("没有绑定库"));
    await expect(copyImageAssetToClipboard(asset("image/png"), { alt: "" })).resolves.toBeUndefined();
    expect(rememberCopiedImage).toHaveBeenCalledWith({ assetId: "00000000-0000-4000-8000-000000000001", alt: "", width: null });
    vi.mocked(rememberCopiedImage).mockClear();
    write.mockRejectedValueOnce(new DOMException("rejected", "NotAllowedError"));
    await expect(copyImageAssetToClipboard(asset("image/png"))).rejects.toThrow("系统剪贴板拒绝写入");
    expect(rememberCopiedImage).not.toHaveBeenCalled();
  });

  it("hands the clipboard a pending PNG within the same call", async () => {
    let resolve!: (blob: Blob) => void;
    vi.mocked(loadVaultImageBlob).mockReturnValue(new Promise(done => { resolve = done; }));
    const copying = copyImageAssetToClipboard(asset("image/png"));
    expect(write).toHaveBeenCalledTimes(1);
    resolve(new Blob(["late"], { type: "image/png" }));
    await expect(copying).resolves.toBeUndefined();
  });

  it("re-encodes JPEG, WebP and the first GIF frame as PNG", async () => {
    const png = new Blob(["converted"], { type: "image/png" });
    const close = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 3, height: 2, close })));
    const draw = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: draw } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (this: HTMLCanvasElement, callback, type) {
      expect(type).toBe("image/png"); expect([this.width, this.height]).toEqual([3, 2]); callback(png);
    });
    for (const type of ["image/jpeg", "image/webp", "image/gif"]) {
      expect(await imageAsPng(new Blob(["x"], { type }), type)).toBe(png);
    }
    expect(draw).toHaveBeenCalledTimes(3); expect(close).toHaveBeenCalledTimes(3);
    vi.mocked(loadVaultImageBlob).mockResolvedValue(new Blob(["gif"], { type: "image/gif" }));
    await expect(copyImageAssetToClipboard(asset("image/gif"))).resolves.toBeUndefined();
    expect(await written[0].items["image/png"]).toBe(png);
  });

  it("reports why the picture could not be copied", async () => {
    vi.mocked(loadVaultImageBlob).mockRejectedValue(new Error("图片所属的想法库窗口已关闭或切换"));
    write.mockRejectedValueOnce(new DOMException("rejected", "NotAllowedError"));
    await expect(copyImageAssetToClipboard(asset("image/png"))).rejects.toThrow("图片所属的想法库窗口已关闭或切换");

    vi.mocked(loadVaultImageBlob).mockResolvedValue(new Blob(["png"], { type: "image/png" }));
    write.mockRejectedValueOnce(new DOMException("rejected", "NotAllowedError"));
    await expect(copyImageAssetToClipboard(asset("image/png"))).rejects.toThrow("系统剪贴板拒绝写入");

    vi.stubGlobal("createImageBitmap", vi.fn(async () => { throw new Error("bad"); }));
    await expect(imageAsPng(new Blob(["x"]), "image/webp")).rejects.toThrow("图片无法解码");

    vi.stubGlobal("ClipboardItem", undefined);
    await expect(copyImageAssetToClipboard(asset("image/png"))).rejects.toThrow("当前环境不支持");
  });
});
