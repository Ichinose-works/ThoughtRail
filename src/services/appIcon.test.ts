// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { appIconObjectUrl, decodeAppIcon } from "./appIcon";
afterEach(() => vi.restoreAllMocks());
describe("app icon decoding", () => {
  it("uses CSP-approved blob URLs instead of rendering data URLs", () => {
    const create = vi.fn((_blob: Blob) => "blob:icon"); vi.stubGlobal("URL", { createObjectURL: create });
    expect(appIconObjectUrl("data:image/png;base64,AQID")).toBe("blob:icon");
    expect(create.mock.calls[0][0]).toBeInstanceOf(Blob);
    expect(() => appIconObjectUrl("https://example.com/icon.png")).toThrow();
    vi.unstubAllGlobals();
  });
  it("fits a rectangular local image without stretching or filling transparent margins", async () => {
    const close = vi.fn(), draw = vi.fn(), fill = vi.fn();
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({ width: 800, height: 400, close }));
    vi.stubGlobal("URL", { createObjectURL: () => "blob:icon" });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage: draw, fillRect: fill, getImageData: () => ({ data: new Uint8ClampedArray(256 * 256 * 4) }) } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toDataURL").mockReturnValue("data:image/png;base64,AQID");
    const result = await decodeAppIcon(new File(["png"], "wide.png", { type: "image/png" }));
    expect(draw.mock.calls[0].slice(1)).toEqual([0, 64, 256, 128]); expect(fill).not.toHaveBeenCalled();
    expect(result.rgba).toHaveLength(256 * 256 * 4); expect(close).toHaveBeenCalledOnce();
    await expect(decodeAppIcon(new File(["svg"], "a.svg", { type: "image/svg+xml" }))).rejects.toThrow();
    vi.unstubAllGlobals();
  });
});
