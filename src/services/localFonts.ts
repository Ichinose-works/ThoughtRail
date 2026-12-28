import { invoke } from "@tauri-apps/api/core";

let families: Promise<string[]> | undefined;
export function loadLocalFontFamilies(): Promise<string[]> {
  // Shared across settings remounts/StrictMode. A failed request can be retried.
  if (!families) families = invoke<string[]>("list_local_font_families").then(values => {
    if (!Array.isArray(values) || values.some(name => typeof name !== "string")) throw new Error("字体列表格式无效");
    return values;
  }).catch(error => { families = undefined; throw error; });
  return families;
}
