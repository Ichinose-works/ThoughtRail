/// <reference types="vite/client" />

/** The language is fixed when a window loads. Labels built at module level rely on that. */
export type Language = "zh-Hans" | "en";

export const LANGUAGE_KEY = "thoughtrail.language";
export const LANGUAGES: ReadonlyArray<{ value: Language; label: string }> = [
  { value: "zh-Hans", label: "简体中文" },
  { value: "en", label: "English" }
];

export function readLanguage(storage: Pick<Storage, "getItem" | "length">, system: string): Language {
  const saved = storage.getItem(LANGUAGE_KEY);
  if (saved === "zh-Hans" || saved === "en") return saved;
  // Earlier versions were Chinese only, so an installation with preferences stays Chinese.
  return storage.length > 0 || /^zh\b/i.test(system) ? "zh-Hans" : "en";
}

export function saveLanguage(value: Language) {
  try { window.localStorage.setItem(LANGUAGE_KEY, value); } catch { /* This window keeps its language. */ }
}

function currentLanguage(): Language {
  // Tests and development builds set VITE_LANGUAGE, and page fixtures are bundled without Vite, so all of
  // them stay in Chinese on every machine.
  const system = import.meta.env ? import.meta.env.VITE_LANGUAGE ?? navigator.language : "zh-Hans";
  try { return readLanguage(window.localStorage, system); } catch { return "zh-Hans"; }
}

export const language = currentLanguage();
/** For dates and times. English follows the regional English of the system when it has one. */
export const dateLocale = language === "zh-Hans" ? "zh-CN" : typeof navigator !== "undefined" && /^en-/i.test(navigator.language) ? navigator.language : "en-US";
