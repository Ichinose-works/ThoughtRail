import { invoke } from "@tauri-apps/api/core";
export interface AppIconInfo { preview: string | null }
export interface ShortcutIconPreview { token: string; paths: string[]; warnings: string[] }
export interface ShortcutIconResult { updated: number; failures: string[] }
export const getAppIcon = () => invoke<AppIconInfo>("get_app_icon");
export const saveAppIcon = (rgba: number[] | null) => invoke<AppIconInfo>("save_app_icon", { input: { rgba } });
export const previewShortcutIcons = () => invoke<ShortcutIconPreview>("preview_shortcut_icons");
export const syncShortcutIcons = (token: string) => invoke<ShortcutIconResult>("sync_shortcut_icons", { token });

export function appIconObjectUrl(data: string): string {
  const prefix = "data:image/png;base64,";
  if (!data.startsWith(prefix) || data.length > 2_000_000) throw new Error("应用图标预览数据无效");
  const bytes = Uint8Array.from(atob(data.slice(prefix.length)), char => char.charCodeAt(0));
  return URL.createObjectURL(new Blob([bytes], { type: "image/png" }));
}

export async function decodeAppIcon(file: File): Promise<{ rgba: number[]; preview: string }> {
  if (!/image\/(png|jpeg)/.test(file.type) || file.size > 20 * 1024 * 1024) throw new Error("请选择不超过 20 MB 的 PNG 或 JPG 图片");
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d"); if (!context) throw new Error("无法预览图标");
    const scale = Math.min(256 / image.width, 256 / image.height);
    const width = image.width * scale, height = image.height * scale;
    context.drawImage(image, (256 - width) / 2, (256 - height) / 2, width, height);
    return { rgba: Array.from(context.getImageData(0, 0, 256, 256).data), preview: appIconObjectUrl(canvas.toDataURL("image/png")) };
  } finally { image.close(); }
}
