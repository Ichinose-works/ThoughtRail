import { language, type Language } from "../i18n/language";
import { untranslated } from "../i18n/runtime";
import type {
  AiJob,
  AiJobKind,
  AiPromptSnapshot,
  AiTaskInstructions
} from "../types";

export const AI_TASK_INSTRUCTION_CHARACTER_LIMIT = 1000;

export interface AiPromptSpec {
  coreVersion: string;
  defaultInstruction: string;
}

/** Written in both languages here, because settings saved in one are read again after switching to the other. */
const INSTRUCTIONS: Record<AiJobKind, Record<Language, string>> = {
  title: {
    "zh-Hans": untranslated("生成简短、具体、便于以后检索的标题，不添加书名号。"),
    en: "Write a short, specific title that is easy to find later. Don’t wrap it in quotation marks."
  },
  polish: {
    "zh-Hans": untranslated("只做必要的小幅修改，保留作者原有措辞、句式和节奏。"),
    en: "Make only the small changes that are needed, and keep the author’s wording, sentences and rhythm."
  },
  organization: {
    "zh-Hans": untranslated("给出少而有效、便于后续检索和批量浏览的分类与标签。"),
    en: "Suggest a few useful categories and tags that make the text easy to find and browse later."
  }
};

export const AI_PROMPT_SPECS: Record<AiJobKind, AiPromptSpec> = {
  title: {
    coreVersion: "title-core-v1",
    defaultInstruction: INSTRUCTIONS.title[language]
  },
  polish: {
    coreVersion: "polish-core-v1",
    defaultInstruction: INSTRUCTIONS.polish[language]
  },
  organization: {
    coreVersion: "organization-core-v1",
    defaultInstruction: INSTRUCTIONS.organization[language]
  }
};

export const DEFAULT_AI_TASK_INSTRUCTIONS: AiTaskInstructions = {
  title: AI_PROMPT_SPECS.title.defaultInstruction,
  polish: AI_PROMPT_SPECS.polish.defaultInstruction,
  organization: AI_PROMPT_SPECS.organization.defaultInstruction
};

function validInstruction(value: unknown, kind: AiJobKind): string | null {
  if (typeof value !== "string") return null;
  if (Object.values(INSTRUCTIONS[kind]).includes(value)) return INSTRUCTIONS[kind][language];
  return Array.from(value).slice(0, AI_TASK_INSTRUCTION_CHARACTER_LIMIT).join("");
}

export function normalizeAiTaskInstructions(
  value: unknown,
  legacyPolishPrompt = ""
): AiTaskInstructions {
  const candidate = value && typeof value === "object"
    ? value as Partial<AiTaskInstructions>
    : {};
  return {
    title: validInstruction(candidate.title, "title") ?? DEFAULT_AI_TASK_INSTRUCTIONS.title,
    polish: validInstruction(candidate.polish, "polish") ?? (
      validInstruction(legacyPolishPrompt, "polish") || DEFAULT_AI_TASK_INSTRUCTIONS.polish
    ),
    organization:
      validInstruction(candidate.organization, "organization") ?? DEFAULT_AI_TASK_INSTRUCTIONS.organization
  };
}

export function aiPromptSnapshot(
  kind: AiJobKind,
  taskInstruction: string
): AiPromptSnapshot {
  return {
    coreVersion: AI_PROMPT_SPECS[kind].coreVersion,
    taskInstruction: Array.from(taskInstruction)
      .slice(0, AI_TASK_INSTRUCTION_CHARACTER_LIMIT)
      .join("")
  };
}

export function aiPromptSnapshotFromJob(job: AiJob): AiPromptSnapshot {
  const stored = job.options.promptSnapshot;
  if (stored && typeof stored === "object" && !Array.isArray(stored)) {
    const candidate = stored as Partial<AiPromptSnapshot>;
    if (typeof candidate.coreVersion === "string" && typeof candidate.taskInstruction === "string") {
      return {
        coreVersion: candidate.coreVersion,
        taskInstruction: candidate.taskInstruction
      };
    }
  }
  const legacyPolishPrompt = job.kind === "polish" && typeof job.options.personalPrompt === "string"
    ? job.options.personalPrompt
    : null;
  return aiPromptSnapshot(
    job.kind,
    legacyPolishPrompt ?? AI_PROMPT_SPECS[job.kind].defaultInstruction
  );
}
