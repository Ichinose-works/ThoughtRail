import type {
  AiGenerationControls,
  AiProvider,
  CloudAiProvider,
  OllamaSettings,
  PolishStrength
} from "../types";
import {
  DEFAULT_AI_TASK_INSTRUCTIONS,
  normalizeAiTaskInstructions
} from "./aiPrompts";

export const PROTECTED_TERMS_TEXT_LIMIT = 4000;
export const AI_SETTINGS_STORAGE_KEY = "thoughtrail.ai.settings.v8";
export const PROTECTED_TERM_COUNT_LIMIT = 100;
export const PROTECTED_TERM_CHARACTER_LIMIT = 80;

export const POLISH_STRENGTH_OPTIONS: ReadonlyArray<{
  value: PolishStrength;
  label: string;
  description: string;
}> = [
  { value: "minimal", label: "最小改动", description: "只处理明确错字、重复、标点和语病" },
  { value: "light", label: "轻量", description: "修正不顺畅表达，同时尽量保留原句" },
  { value: "balanced", label: "适度", description: "允许调整语序，但不改写风格或增添内容" }
];

export const DEFAULT_OLLAMA_SETTINGS: OllamaSettings = {
  baseUrl: "http://127.0.0.1:11434",
  titleProvider: "ollama",
  titleModel: "",
  polishProvider: "ollama",
  polishModel: "",
  organizationProvider: "ollama",
  organizationModel: "",
  titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
  polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
  organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
  embeddingModel: "",
  semanticSearchEnabled: false,
  polishStrength: "light",
  taskInstructions: { ...DEFAULT_AI_TASK_INSTRUCTIONS },
  protectedTerms: ""
};

export const DEFAULT_AI_GENERATION_CONTROLS: AiGenerationControls = {
  reasoningEffort: "automatic",
  outputVerbosity: "automatic"
};

export interface AiGenerationControlCapabilities {
  reasoningEffort: boolean;
  outputVerbosity: boolean;
}

function cloudModelVersion(modelName: string, family: string): [number, number] | null {
  const normalized = modelName.toLocaleLowerCase("en-US");
  const start = normalized.indexOf(family);
  if (start < 0) return null;
  const match = normalized.slice(start + family.length).match(/(\d+)(?:[.-](\d+))?/u);
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : null;
}

export function aiGenerationControlCapabilities(
  provider: AiProvider,
  modelName: string
): AiGenerationControlCapabilities {
  const name = modelName.trim().toLocaleLowerCase("en-US");
  if (provider === "openai") {
    return {
      reasoningEffort: /^(?:gpt-5|o\d)/u.test(name),
      outputVerbosity: /^gpt-5/u.test(name)
    };
  }
  if (provider === "gemini") {
    const version = cloudModelVersion(name, "gemini-");
    return {
      reasoningEffort: Boolean(version && version[0] >= 3),
      outputVerbosity: false
    };
  }
  if (provider === "claude") {
    const version = cloudModelVersion(name, "claude-");
    return {
      reasoningEffort: Boolean(version && (version[0] > 4 || (version[0] === 4 && version[1] >= 6))),
      outputVerbosity: false
    };
  }
  return { reasoningEffort: false, outputVerbosity: false };
}

function validReasoningEffort(value: unknown): value is AiGenerationControls["reasoningEffort"] {
  return value === "automatic" || value === "low" || value === "medium" || value === "high";
}

function validOutputVerbosity(value: unknown): value is AiGenerationControls["outputVerbosity"] {
  return value === "automatic" || value === "low" || value === "medium" || value === "high";
}

export function normalizeAiGenerationControls(value: unknown): AiGenerationControls {
  if (!value || typeof value !== "object") return { ...DEFAULT_AI_GENERATION_CONTROLS };
  const candidate = value as Partial<AiGenerationControls>;
  return {
    reasoningEffort: validReasoningEffort(candidate.reasoningEffort)
      ? candidate.reasoningEffort
      : "automatic",
    outputVerbosity: validOutputVerbosity(candidate.outputVerbosity)
      ? candidate.outputVerbosity
      : "automatic"
  };
}

interface LegacyOllamaSettings {
  baseUrl?: unknown;
  model?: unknown;
}

type StoredAiSettings = Partial<OllamaSettings> & {
  polishPrompt?: unknown;
};

function validPolishStrength(value: unknown): value is PolishStrength {
  return value === "minimal" || value === "light" || value === "balanced";
}

export function validAiProvider(value: unknown): value is AiProvider {
  return value === "ollama" || value === "openai" || value === "gemini" || value === "claude";
}

export function migrateOllamaSettings(
  stored: StoredAiSettings | null,
  legacy: LegacyOllamaSettings | null
): OllamaSettings {
  const legacyModel = typeof legacy?.model === "string" ? legacy.model : "";
  return {
    baseUrl:
      typeof stored?.baseUrl === "string"
        ? stored.baseUrl
        : typeof legacy?.baseUrl === "string"
          ? legacy.baseUrl
          : DEFAULT_OLLAMA_SETTINGS.baseUrl,
    titleProvider: validAiProvider(stored?.titleProvider) ? stored.titleProvider : "ollama",
    titleModel:
      typeof stored?.titleModel === "string" ? stored.titleModel : legacyModel,
    polishProvider: validAiProvider(stored?.polishProvider) ? stored.polishProvider : "ollama",
    polishModel:
      typeof stored?.polishModel === "string" ? stored.polishModel : legacyModel,
    organizationProvider: validAiProvider(stored?.organizationProvider)
      ? stored.organizationProvider
      : "ollama",
    organizationModel:
      typeof stored?.organizationModel === "string"
        ? stored.organizationModel
        : typeof stored?.titleModel === "string"
          ? stored.titleModel
          : legacyModel,
    titleControls: normalizeAiGenerationControls(stored?.titleControls),
    polishControls: normalizeAiGenerationControls(stored?.polishControls),
    organizationControls: normalizeAiGenerationControls(stored?.organizationControls),
    embeddingModel:
      typeof stored?.embeddingModel === "string"
        ? stored.embeddingModel
        : DEFAULT_OLLAMA_SETTINGS.embeddingModel,
    semanticSearchEnabled:
      typeof stored?.semanticSearchEnabled === "boolean"
        ? stored.semanticSearchEnabled
        : DEFAULT_OLLAMA_SETTINGS.semanticSearchEnabled,
    polishStrength: validPolishStrength(stored?.polishStrength)
      ? stored.polishStrength
      : DEFAULT_OLLAMA_SETTINGS.polishStrength,
    taskInstructions: normalizeAiTaskInstructions(
      stored?.taskInstructions,
      typeof stored?.polishPrompt === "string" ? stored.polishPrompt : ""
    ),
    protectedTerms:
      typeof stored?.protectedTerms === "string"
        ? stored.protectedTerms.slice(0, PROTECTED_TERMS_TEXT_LIMIT)
        : DEFAULT_OLLAMA_SETTINGS.protectedTerms
  };
}

export function parseProtectedTerms(value: string): string[] {
  const terms: string[] = [];
  const seen = new Set<string>();
  for (const line of value.split(/\r?\n/u)) {
    const term = line.trim();
    if (!term || seen.has(term)) continue;
    seen.add(term);
    terms.push(term);
  }
  return terms;
}

export function protectedTermsValidationError(terms: string[]): string | null {
  if (terms.length > PROTECTED_TERM_COUNT_LIMIT) {
    return `受保护专有名词不能超过 ${PROTECTED_TERM_COUNT_LIMIT} 项`;
  }
  const oversized = terms.find(
    (term) => Array.from(term).length > PROTECTED_TERM_CHARACTER_LIMIT
  );
  if (oversized) {
    return `受保护专有名词每项不能超过 ${PROTECTED_TERM_CHARACTER_LIMIT} 个字符`;
  }
  if (terms.some((term) => /\p{Cc}/u.test(term))) {
    return "受保护专有名词包含不支持的控制字符";
  }
  return null;
}

function countExactOccurrences(text: string, term: string): number {
  let count = 0;
  let offset = 0;
  while (offset <= text.length - term.length) {
    const index = text.indexOf(term, offset);
    if (index < 0) break;
    count += 1;
    offset = index + term.length;
  }
  return count;
}

export function findModifiedProtectedTerm(
  original: string,
  revised: string,
  terms: string[]
): string | null {
  return terms.find(
    (term) => countExactOccurrences(original, term) !== countExactOccurrences(revised, term)
  ) ?? null;
}
