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

export const AI_PROMPT_SPECS: Record<AiJobKind, AiPromptSpec> = {
  title: {
    coreVersion: "title-core-v1",
    defaultInstruction: "生成简短、具体、便于以后检索的标题，不添加书名号。"
  },
  polish: {
    coreVersion: "polish-core-v1",
    defaultInstruction: "只做必要的小幅修改，保留作者原有措辞、句式和节奏。"
  },
  organization: {
    coreVersion: "organization-core-v1",
    defaultInstruction: "给出少而有效、便于后续检索和批量浏览的分类与标签。"
  }
};

export const DEFAULT_AI_TASK_INSTRUCTIONS: AiTaskInstructions = {
  title: AI_PROMPT_SPECS.title.defaultInstruction,
  polish: AI_PROMPT_SPECS.polish.defaultInstruction,
  organization: AI_PROMPT_SPECS.organization.defaultInstruction
};

function validInstruction(value: unknown): string | null {
  if (typeof value !== "string") return null;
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
    title: validInstruction(candidate.title) ?? DEFAULT_AI_TASK_INSTRUCTIONS.title,
    polish: validInstruction(candidate.polish) ?? (
      validInstruction(legacyPolishPrompt) || DEFAULT_AI_TASK_INSTRUCTIONS.polish
    ),
    organization:
      validInstruction(candidate.organization) ?? DEFAULT_AI_TASK_INSTRUCTIONS.organization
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
