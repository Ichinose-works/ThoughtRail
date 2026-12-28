import { describe, expect, it } from "vitest";
import {
  aiGenerationControlCapabilities,
  findModifiedProtectedTerm,
  migrateOllamaSettings,
  parseProtectedTerms,
  protectedTermsValidationError
} from "./aiSettings";
import { DEFAULT_AI_TASK_INSTRUCTIONS } from "./aiPrompts";

describe("migrateOllamaSettings", () => {
  it("copies the legacy shared model into both independent task slots", () => {
    expect(
      migrateOllamaSettings(null, {
        baseUrl: "http://192.168.1.8:11434",
        model: "legacy-model:8b"
      })
    ).toEqual({
      baseUrl: "http://192.168.1.8:11434",
      titleProvider: "ollama",
      titleModel: "legacy-model:8b",
      polishProvider: "ollama",
      polishModel: "legacy-model:8b",
      organizationProvider: "ollama",
      organizationModel: "legacy-model:8b",
      titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      embeddingModel: "",
      semanticSearchEnabled: false,
      polishStrength: "light",
      taskInstructions: DEFAULT_AI_TASK_INSTRUCTIONS,
      protectedTerms: ""
    });
  });

  it("keeps independent v2 choices ahead of legacy settings", () => {
    expect(
      migrateOllamaSettings(
        {
          baseUrl: "http://127.0.0.1:11434",
          titleModel: "fast:4b",
          polishModel: "quality:9b",
          polishStrength: "minimal",
          polishPrompt: "保留短句",
          protectedTerms: "ThoughtRail\n魔兽世界"
        },
        { model: "legacy:8b" }
      )
    ).toEqual({
      baseUrl: "http://127.0.0.1:11434",
      titleProvider: "ollama",
      titleModel: "fast:4b",
      polishProvider: "ollama",
      polishModel: "quality:9b",
      organizationProvider: "ollama",
      organizationModel: "fast:4b",
      titleControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      polishControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      organizationControls: { reasoningEffort: "automatic", outputVerbosity: "automatic" },
      embeddingModel: "",
      semanticSearchEnabled: false,
      polishStrength: "minimal",
      taskInstructions: {
        ...DEFAULT_AI_TASK_INSTRUCTIONS,
        polish: "保留短句"
      },
      protectedTerms: "ThoughtRail\n魔兽世界"
    });
  });

  it("falls back from invalid strength and migrates a bounded legacy polish instruction", () => {
    const settings = migrateOllamaSettings(
      {
        polishStrength: "unknown" as never,
        polishPrompt: "偏".repeat(1200)
      },
      null
    );

    expect(settings.polishStrength).toBe("light");
    expect(settings.taskInstructions.polish).toHaveLength(1000);
    expect(settings.protectedTerms).toBe("");
  });

  it("keeps valid cloud task selections while defaulting old settings to Ollama", () => {
    const settings = migrateOllamaSettings({
      titleProvider: "openai",
      titleModel: "gpt-5-mini",
      polishProvider: "claude",
      polishModel: "claude-sonnet-4-5",
      organizationProvider: "gemini",
      organizationModel: "gemini-2.5-flash"
    }, null);
    expect(settings.titleProvider).toBe("openai");
    expect(settings.polishProvider).toBe("claude");
    expect(settings.organizationProvider).toBe("gemini");
    expect(settings.organizationModel).toBe("gemini-2.5-flash");
    expect(settings.titleControls).toEqual({
      reasoningEffort: "automatic",
      outputVerbosity: "automatic"
    });
  });

  it("detects only model controls with a stable provider mapping", () => {
    expect(aiGenerationControlCapabilities("openai", "gpt-5.2")).toEqual({
      reasoningEffort: true,
      outputVerbosity: true
    });
    expect(aiGenerationControlCapabilities("openai", "gpt-4.1")).toEqual({
      reasoningEffort: false,
      outputVerbosity: false
    });
    expect(aiGenerationControlCapabilities("gemini", "gemini-3.5-flash").reasoningEffort)
      .toBe(true);
    expect(aiGenerationControlCapabilities("gemini", "gemini-2.5-flash").reasoningEffort)
      .toBe(false);
    expect(aiGenerationControlCapabilities("claude", "claude-sonnet-4-6").reasoningEffort)
      .toBe(true);
    expect(aiGenerationControlCapabilities("claude", "claude-sonnet-4-5").reasoningEffort)
      .toBe(false);
  });

  it("parses, trims and de-duplicates protected terms without changing case", () => {
    expect(parseProtectedTerms(" 魔兽世界 \nThoughtRail\n魔兽世界\nthoughtrail\n\n")).toEqual([
      "魔兽世界",
      "ThoughtRail",
      "thoughtrail"
    ]);
  });

  it("rejects changed occurrence counts while allowing unrelated edits", () => {
    const terms = ["ThoughtRail", "魔兽世界"];
    expect(
      findModifiedProtectedTerm(
        "ThoughtRail 用于记录魔兽世界的想法。",
        "ThoughtRail 可以记录《魔兽世界》的想法。",
        terms
      )
    ).toBeNull();
    expect(
      findModifiedProtectedTerm(
        "ThoughtRail 用于记录魔兽世界的想法。",
        "Thought Rail 用于记录魔兽世界的想法。",
        terms
      )
    ).toBe("ThoughtRail");
    expect(findModifiedProtectedTerm("原文", "新增魔兽世界", terms)).toBe("魔兽世界");
  });

  it("validates protected term count and Unicode character length", () => {
    expect(protectedTermsValidationError(["合法术语"])).toBeNull();
    expect(protectedTermsValidationError(Array.from({ length: 101 }, (_, i) => `术语${i}`)))
      .toContain("100 项");
    expect(protectedTermsValidationError(["名".repeat(81)])).toContain("80 个字符");
  });

});
