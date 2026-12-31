import type { Language } from "../i18n/language";
import { invoke } from "./ipc";
import { isTauriRuntime } from "./vault";

/** File dialogs, window titles and names the desktop side makes up follow the interface language. */
export const setNativeLanguage = async (language: Language): Promise<void> => {
  if (isTauriRuntime()) await invoke("set_interface_language", { language }).catch(() => undefined);
};
