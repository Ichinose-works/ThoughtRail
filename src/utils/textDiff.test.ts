import { describe, expect, it } from "vitest";
import {
  applySelectedDiff,
  diffHunkIds,
  diffText,
  filterFormattingOnlyHunks,
  inferSelectedDiffHunks
} from "./textDiff";

describe("textDiff", () => {
  it("creates granular Chinese changes and reconstructs both sides", () => {
    const original = "这句话不太顺畅，而且而且有重复。";
    const revised = "这句话更顺畅，而且有重复。";
    const parts = diffText(original, revised);
    const hunks = diffHunkIds(parts);

    expect(hunks.length).toBeGreaterThan(0);
    expect(parts.some((part) => part.kind === "delete" && part.text.includes("不"))).toBe(true);
    expect(parts.some((part) => part.kind === "insert" && part.text.includes("更"))).toBe(true);
    expect(applySelectedDiff(parts, new Set())).toBe(original);
    expect(applySelectedDiff(parts, new Set(hunks))).toBe(revised);
  });

  it("can accept one separated edit while retaining another", () => {
    const original = "雨夜的列车很安静。远处灯光非常微弱。";
    const revised = "雨夜列车很安静。远处灯光很微弱。";
    const parts = diffText(original, revised);
    const hunks = diffHunkIds(parts);

    expect(hunks).toHaveLength(2);
    const partiallyApplied = applySelectedDiff(parts, new Set([hunks[0]]));
    expect(partiallyApplied).toBe("雨夜列车很安静。远处灯光非常微弱。");
  });

  it("handles empty insertion and deletion", () => {
    expect(applySelectedDiff(diffText("", "新文本"), new Set([1]))).toBe("新文本");
    expect(applySelectedDiff(diffText("旧文本", ""), new Set([1]))).toBe("");
  });

  it("removes pure spacing edits and restores the original formatting", () => {
    const original = "作品于2001年9月2日发布[3]。";
    const revised = "作品于 2001 年 9 月 2 日发布 [3]。";
    const filtered = filterFormattingOnlyHunks(diffText(original, revised));

    expect(filtered.ignoredHunkCount).toBeGreaterThan(0);
    expect(diffHunkIds(filtered.parts)).toHaveLength(0);
    expect(applySelectedDiff(filtered.parts, new Set())).toBe(original);
  });

  it("keeps semantic edits while discarding spacing noise from the same proposal", () => {
    const original = "作品于2001年发布。措辞很很重复。";
    const revised = "作品于 2001 年发布。措辞很重复。";
    const filtered = filterFormattingOnlyHunks(diffText(original, revised));
    const hunks = diffHunkIds(filtered.parts);

    expect(filtered.ignoredHunkCount).toBeGreaterThan(0);
    expect(hunks).toHaveLength(1);
    expect(applySelectedDiff(filtered.parts, new Set(hunks))).toBe("作品于2001年发布。措辞很重复。");
  });

  it("infers the previously applied hunk selection for regret editing", () => {
    const original = "雨夜的列车很安静。远处灯光非常微弱。";
    const revised = "雨夜列车很安静。远处灯光很微弱。";
    const parts = diffText(original, revised);
    const hunks = diffHunkIds(parts);
    const partial = applySelectedDiff(parts, new Set([hunks[0]]));

    expect([...inferSelectedDiffHunks(parts, partial)]).toEqual([hunks[0]]);
    expect(inferSelectedDiffHunks(parts, original).size).toBe(0);
    expect([...inferSelectedDiffHunks(parts, revised)].sort()).toEqual([...hunks].sort());
  });
});
