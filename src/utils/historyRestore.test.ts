import { describe, expect, it } from "vitest";
import { buildHistoryRestoreDiff } from "./historyRestore";

describe("buildHistoryRestoreDiff", () => {
  it("marks current text as deletion and historical text as restoration", () => {
    const result = buildHistoryRestoreDiff("雨夜列车停下。", "晴夜列车重新出发。");

    expect(result.changeCount).toBeGreaterThan(0);
    expect(result.deletedCharacterCount).toBeGreaterThan(0);
    expect(result.insertedCharacterCount).toBeGreaterThan(0);
    expect(
      result.parts.filter((part) => part.kind !== "insert").map((part) => part.text).join("")
    ).toBe("雨夜列车停下。");
    expect(
      result.parts.filter((part) => part.kind !== "delete").map((part) => part.text).join("")
    ).toBe("晴夜列车重新出发。");
  });

  it("reports no changes for an identical Japanese body", () => {
    const result = buildHistoryRestoreDiff("同じ物語です。", "同じ物語です。");

    expect(result.changeCount).toBe(0);
    expect(result.deletedCharacterCount).toBe(0);
    expect(result.insertedCharacterCount).toBe(0);
  });
});
