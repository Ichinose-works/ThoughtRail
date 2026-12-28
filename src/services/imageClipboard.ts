import type { ImageAsset } from "../types";
import { loadVaultImageBlob, rememberCopiedImage } from "./vault";

/**
 * The Windows clipboard reliably carries PNG from a webview. Other formats are
 * re-encoded; createImageBitmap decodes an animated GIF's first frame.
 */
export async function imageAsPng(source: Blob, mimeType: string): Promise<Blob> {
  if (mimeType === "image/png") return source.type === "image/png" ? source : new Blob([source], { type: "image/png" });
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(source); }
  catch { throw new Error("图片无法解码"); }
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width; canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("无法准备图片转换");
    context.drawImage(bitmap, 0, 0);
    const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
    if (!png) throw new Error("无法把图片转换为 PNG");
    return png;
  } finally { bitmap.close(); }
}

function clipboardFailure(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return new Error("系统剪贴板拒绝写入。请保持本窗口在前台后重试。");
  if (name === "DataError" || name === "NotSupportedError") return new Error("系统剪贴板不接受这张图片的数据。");
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Copies the picture as PNG for pasting elsewhere; an animated GIF gives its first frame.
 * The reference is remembered so a paste into the same library reuses the original (M37).
 */
export async function copyImageAssetToClipboard(asset: ImageAsset,
  reference: { alt: string; width?: number } = { alt: "" }): Promise<void> {
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (typeof ClipboardItem === "undefined" || typeof clipboard?.write !== "function") {
    throw new Error("当前环境不支持把图片写入系统剪贴板。");
  }
  const png = loadVaultImageBlob(asset).then(blob => imageAsPng(blob, asset.mimeType));
  // Hand over the pending PNG so the write starts within the menu click.
  try { await clipboard.write([new ClipboardItem({ "image/png": png })]); }
  catch (error) {
    // Report an unreadable or undecodable picture rather than the clipboard's generic rejection.
    const reason = await png.then(() => null, (failure: unknown) => failure);
    throw reason ?? clipboardFailure(error);
  }
  // Without this record a paste simply imports the clipboard's bytes as before.
  await rememberCopiedImage({ assetId: asset.id, alt: reference.alt, width: reference.width ?? null }).catch(() => undefined);
}
