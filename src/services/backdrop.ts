import { invoke } from "@tauri-apps/api/core";
import { MIN_BACKDROP_RATIO, type BackdropPicture } from "../utils/backdrop";
import { pictureColors } from "../utils/pictureColors";
import { fileAsBase64 } from "./vault";

/** Enough for a maximised window on a large screen without holding a camera-sized bitmap in every window. */
const LONGEST_EDGE = 2560;
const SAMPLE_WIDTH = 96;

/** Keeps a reduced copy in the app's own folder. The chosen file is only read. */
export async function importBackdrop(file: File): Promise<BackdropPicture> {
  if (!/^image\/(png|jpeg|webp)$/u.test(file.type) || file.size > 40 * 1024 * 1024) {
    throw new Error("请选择不超过 40 MB 的 PNG、JPG 或 WebP 图片");
  }
  const bitmap = await createImageBitmap(file).catch(() => { throw new Error("这张图片打不开，请换一张"); });
  try {
    const draw = (width: number, height: number) => {
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(width)), Math.max(1, Math.round(height)));
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.imageSmoothingQuality = "high";
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { canvas, context };
    };
    const ratio = bitmap.width / bitmap.height;
    if (ratio < MIN_BACKDROP_RATIO || ratio > 1 / MIN_BACKDROP_RATIO) throw new Error("这张图片太窄长，请换一张");
    const sample = draw(SAMPLE_WIDTH, Math.min(SAMPLE_WIDTH * 4, SAMPLE_WIDTH / ratio));
    const colors = pictureColors(sample.context.getImageData(0, 0, sample.canvas.width, sample.canvas.height).data);
    const scale = Math.min(1, LONGEST_EDGE / Math.max(bitmap.width, bitmap.height));
    const { canvas } = draw(bitmap.width * scale, bitmap.height * scale);
    const dataBase64 = await fileAsBase64(await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 }));
    return { ...colors, ratio, image: await invoke<string>("save_backdrop", { dataBase64 }) };
  } finally {
    bitmap.close();
  }
}

export async function backdropUrl(image: string): Promise<string> {
  const bytes = await invoke<ArrayBuffer>("read_backdrop", { id: image });
  return URL.createObjectURL(new Blob([bytes], { type: "image/jpeg" }));
}

/** Deletes every picture but `keep`. Until this runs a replaced or removed one can still be brought back. */
export const pruneBackdrops = (keep: string | null) => invoke<void>("prune_backdrops", { keep });
