import { batchDisplaySettings } from "./batchDisplaySettings";
import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, EDITOR_DISPLAY_PREFERENCES_KEY } from "../utils/editorDisplayPreferences";
import { SHORTCUT_STORAGE_KEY, SHORTCUT_DEFINITIONS } from "../utils/shortcutPreferences";
import { DEFAULT_THEME_PREFERENCES, THEME_PREFERENCES_KEY } from "../utils/themePreferences";

export interface ManualAcceptance {
  batch: string;
  vaultId: string;
  batchFolderId: string;
  homeId: string;
  overviewId: string;
  draftId: string;
  idleDraftId?: string | null;
  reopen?: boolean;
  preferenceNotice?: string;
  authorLibrary: boolean;
  displayStorage?: ReturnType<typeof batchDisplaySettings>;
}
type Fields = Record<string, unknown>;

function copySettings(key: string, source: Fields | undefined, names: string[]) {
  if (!source) return;
  const fields = Object.fromEntries(names.filter(name => Object.hasOwn(source, name)).map(name => [name, source[name]]));
  if (!Object.keys(fields).length) return;
  const stampKey = "thoughtrail.acceptance.imported." + key;
  const stamp = JSON.stringify(fields);
  if (localStorage.getItem(stampKey) === stamp) return;
  const previous = JSON.parse(localStorage.getItem(key) || "{}") ?? {};
  localStorage.setItem(key, JSON.stringify({...previous, ...fields}));
  localStorage.setItem(stampKey, stamp);
}

export async function loadManualAcceptance(): Promise<ManualAcceptance | null> {
  const info = await invoke<ManualAcceptance | null>("manual_acceptance_status");
  if (!info) return null;
  if (info.authorLibrary) info.displayStorage = batchDisplaySettings(info.vaultId, info.batch);
  try {
    const snapshot = await invoke<{values: Record<string, Fields>} | null>("manual_acceptance_author_preferences");
    if (snapshot?.values) {
      const {ai, display, shortcuts, theme} = snapshot.values;
      copySettings("thoughtrail.ai.settings.v8", ai, Object.keys(DEFAULT_OLLAMA_SETTINGS).filter(key => !["taskInstructions","protectedTerms"].includes(key)));
      copySettings(EDITOR_DISPLAY_PREFERENCES_KEY, display, Object.keys(DEFAULT_EDITOR_DISPLAY_PREFERENCES));
      copySettings(THEME_PREFERENCES_KEY, theme, Object.keys(DEFAULT_THEME_PREFERENCES));
      copySettings(SHORTCUT_STORAGE_KEY, shortcuts, SHORTCUT_DEFINITIONS.map(action => action.id));
    }
    return info;
  } catch {
    return {...info, preferenceNotice: "未能同步部分常用偏好，当前仍可试用。下次启动时会重试。"};
  }
}

export const restoreManualAcceptance = () =>
  invoke<ManualAcceptance>("restore_manual_acceptance", {scope: "all"});
