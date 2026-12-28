import { describe, expect, it } from "vitest";
import type { AiProvider } from "../types";
import { curatedTextModels, modelDisplayName } from "./aiModelCatalog";

function candidates(ids: string[], provider: AiProvider, all = false) {
  return curatedTextModels(ids.map(name => ({ name, displayName: null })), provider, all).map(model => model.name);
}

describe("text task model candidates", () => {
  it("collapses a snapshot only when the same provider returned the generic ID", () => {
    const ids = ["gpt-6.1-sol-2026-09-16", "gpt-6.1-sol", "gpt-5-newvariant",
      "new-text-2027-01-03", "gpt-4-0613", "chat-latest", "text-embedding-3-large", "gpt-6.1-sol"];
    expect(candidates(ids, "openai")).toEqual(["gpt-6.1-sol", "new-text-2027-01-03", "gpt-5-newvariant"]);
    expect(new Set(candidates(ids, "openai", true))).toEqual(new Set(ids));
    expect(modelDisplayName("gpt-6.1-sol")).toBe("GPT-6.1 Sol");
  });

  it("recognizes Google resource prefixes without hiding an unreviewed future family or alias", () => {
    const ids = ["gemini-4-argon", "gemini-4-argon-2026-10-01", "models/gemini-3.8-flash-latest",
      "gemini-future-latest", "gemini-2.5-newvariant", "gemma-3-1b", "gemma-5-new",
      "models/imagen-3", "gemini-future-tts", "models/gemini-future-2027-01-01"];
    expect(candidates(ids, "gemini")).toEqual(["gemini-4-argon", "models/gemini-future-2027-01-01",
      "gemma-5-new", "gemini-future-latest", "gemini-2.5-newvariant"]);
    expect(new Set(candidates(ids, "gemini", true))).toEqual(new Set(ids));
  });

  it.each(["ollama", "claude"] as const)("retains the whole %s list including locally named or specialized models", provider => {
    const ids = ["gpt-4", "local-vector", "local", "local-2026-09-01", "claude-opus", "local"];
    expect(new Set(candidates(ids, provider))).toEqual(new Set(ids));
    expect(candidates(ids, provider, true)).toEqual(candidates(ids, provider));
  });
});
