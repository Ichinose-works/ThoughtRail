import type { AiProvider, AiProviderModel, OllamaModel } from "../types";

// Same finite text-model exclusions as the prompt polisher's modelCatalog.
// Keep newly introduced IDs unless an explicit rule below applies.
const olderModels = new Set([
  "gpt-3.5-turbo", "gpt-3.5-turbo-16k", "gpt-3.5-turbo-instruct", "gpt-3.5-turbo-1106", "gpt-3.5-turbo-0125", "gpt-3.5-turbo-0613", "gpt-3.5-turbo-0301",
  "gpt-4", "gpt-4-0613", "gpt-4-0314", "gpt-4-32k", "gpt-4-32k-0613", "gpt-4-turbo", "gpt-4-turbo-preview", "gpt-4-1106-preview", "gpt-4-0125-preview", "gpt-4-vision-preview",
  "gpt-4o", "gpt-4o-mini", "chatgpt-4o-latest", "gpt-4.1", "gpt-4.1-mini", "gpt-4.1-nano", "gpt-4.5-preview",
  "o1", "o1-pro", "o1-mini", "o1-preview", "o3", "o3-pro", "o3-mini", "o4-mini",
  "gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-pro", "gpt-5-chat-latest", "gpt-5.1", "gpt-5.1-chat-latest",
  "gpt-5.2", "gpt-5.2-pro", "gpt-5.2-chat-latest", "gpt-5.3-chat-latest", "gpt-5.4", "gpt-5.4-pro", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.5", "gpt-5.5-pro",
  "babbage-002", "davinci-002", "text-davinci-003", "text-davinci-002", "text-curie-001", "text-babbage-001", "text-ada-001",
]);
// Google sources, reviewed on the same date:
// https://ai.google.dev/gemini-api/docs/models
// https://ai.google.dev/gemini-api/docs/deprecations
const olderGoogleModels = new Set([
  "gemini-pro", "gemini-pro-vision", "gemini-1.0-pro", "gemini-1.0-pro-vision", "gemini-1.5-pro", "gemini-1.5-flash", "gemini-1.5-flash-8b",
  "gemini-2.0-flash", "gemini-2.0-flash-lite", "gemini-2.0-pro", "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite",
  "gemini-3-pro-preview", "gemini-3-flash-preview", "gemini-3.1-flash-lite", "gemini-3.1-flash-lite-preview",
  "gemini-3.5-flash-lite", "gemini-exp-1206",
]);
const excludedGoogleIds = new Set([
  "gemini-flash-latest", "gemini-flash-lite-latest", "gemini-pro-latest", "gemini-3.8-flash-latest", "gemini-3.7-flash-latest", "gemini-3.6-flash-latest", "gemini-3.5-flash-latest", "gemini-3.1-pro-latest",
]);
const preferred = ["gpt-6.1-sol", "gpt-6-astra", "gpt-6-sol", "gpt-6-luna", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna", "gemini-4-argon", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.1-pro-preview"];
const normalized = (id: string) => id.trim().toLowerCase().replace(/^models\//, "");
const snapshotBase = (id: string) => id.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{4}|\d{3}|\d{2}-\d{2}|\d{2}-\d{4})$/, "");
// Only known version qualifiers on an explicitly reviewed old model count.
// For example, gpt-5-newvariant and gemini-2.5-newvariant are not matched.
const knownOld = (id: string, names: Set<string>) => names.has(id) || [...names].some((name) => id.startsWith(name + "-") && /^(?:(?:preview|exp|experimental|latest|instruct|vision)-?)*(?:\d{4}-\d{2}-\d{2}|\d{4}|\d{3}|\d{2}-\d{2}|\d{2}-\d{4})?$/.test(id.slice(name.length + 1)));

/** Older Ollama versions do not say what a model can do; those are all offered. */
export const writesText = (model: OllamaModel) => !model.capabilities.length || model.capabilities.includes("completion");

export function supportsTextModelFilter(provider: AiProvider) {
  return provider === "openai" || provider === "gemini";
}

function modelExclusion(id: string, allIds: Set<string>, google = false): string | null {
  const name = normalized(id);
  if (google) {
    // Bound family exclusions to reviewed generations; do not blacklist future model families.
    if (knownOld(name, excludedGoogleIds) || /^gemma-(?:2|3|3n|4)(?:-|$)/.test(name)) return "已收起的型号或别名";
    if (knownOld(name, olderGoogleModels)) return "较早或已替代的型号";
    if (/^(?:imagen|veo|lyria|embedding|text-embedding|aqa|deep-research|antigravity)(?:-|$)/.test(name)
      || /^gemini-/.test(name) && /(?:^|-)(?:image|nano-banana|tts|audio|live|transcribe|embedding|robotics|computer-use|deep-research|omni|cyber)(?:-|$)/.test(name)) return "专用模型";
  } else {
    if (knownOld(name, olderModels)) return "较早的型号";
    // chat-latest is current, not retired: it follows ChatGPT's changing Instant snapshot.
    // https://developers.openai.com/api/docs/models/chat-latest
    if (name === "chat-latest") return "ChatGPT 动态别名";
    if (/^(?:gpt-(?:image|audio|realtime|live|transcribe)|chatgpt-image|dall-e|sora|tts|whisper|text-embedding|text-moderation|omni-moderation|computer-use|codex|daybreak)(?:-|$)/.test(name)
      || /^(?:gpt-|o\d)/.test(name) && /-(?:codex|deep-research|search-preview|search-api|audio|realtime|transcribe|tts|cyber)(?:-|$)/.test(name)) return "专用模型";
  }
  const base = snapshotBase(name);
  if (base !== name && allIds.has(base)) return "已有通用版本";
  return null;
}

export function curatedTextModels(models: readonly AiProviderModel[], provider: AiProvider, showAll = false) {
  const byId = new Map(models.map(model => [model.name, model]));
  const available = new Set([...byId.keys()].map(normalized));
  const rank = (id: string) => {
    const index = preferred.indexOf(id);
    return index < 0 ? preferred.length : index;
  };
  return [...byId.values()].filter(model => {
    if (showAll || !supportsTextModelFilter(provider)) return true;
    const google = provider === "gemini" || /^(?:models\/)?(?:gemini-|gemma-|imagen-|veo-|lyria-)/i.test(model.name);
    return !modelExclusion(model.name, available, google);
  }).sort((a, b) => rank(a.name) - rank(b.name) || b.name.localeCompare(a.name, "en", { numeric: true }));
}

export function modelDisplayName(id: string) {
  return /^gpt-\d+(\.\d+)?-(sol|astra|luna|terra)$/.test(id) ? id.replace(/^gpt-/, "GPT-").replace(/-(sol|astra|luna|terra)$/, (_, name: string) => " " + name[0]!.toUpperCase() + name.slice(1)) : id;
}
