import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { language } from "../i18n/language";
import { translateNative } from "../i18n/native";
import { sourceOf, t } from "../i18n/runtime";

/** Fields the desktop side fills with sentences for people. Everything else may be the writer's own text. */
const SENTENCES = new Set(["error", "errors", "message", "warning", "warnings", "failures", "lastError", "originalStatus", "directoryIssues", "compatibilityNotes"]);
const sources = new Map<string, string>();

/** A sentence from the desktop side, as the interface shows it. */
export function translateMessage(text: string): string {
  // The queue also keeps problems this side raised, in Chinese like the others.
  const native = translateNative(text), shown = native === text ? t(text) : native;
  if (shown !== text) {
    sources.set(shown, text);
    if (sources.size > 100) sources.delete(sources.keys().next().value!);
  }
  return shown;
}

export function translatePayload<T>(value: T): T {
  if (language === "zh-Hans" || !value || typeof value !== "object") return value;
  const entries = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(entries)) {
    if (!SENTENCES.has(key)) translatePayload(item);
    else if (typeof item === "string") entries[key] = translateMessage(item);
    else if (Array.isArray(item)) entries[key] = item.map(entry => typeof entry === "string" ? translateMessage(entry) : translatePayload(entry));
    else translatePayload(item);
  }
  return value;
}

/** Calls the desktop side. Problems come back in the interface language. */
export const invoke: typeof tauriInvoke = language === "zh-Hans" ? tauriInvoke : async (...parameters) => {
  try { return translatePayload(await tauriInvoke(...parameters)) as never; } catch (error) {
    throw typeof error === "string" ? translateMessage(error) : error;
  }
};

/** The original Chinese of a problem, for checks and records that must not depend on the interface language. */
export function sourceMessage(error: unknown): string {
  const text = String(error).replace(/^(?:Error: )+/, "");
  return sources.get(text) ?? sourceOf(text) ?? text;
}
