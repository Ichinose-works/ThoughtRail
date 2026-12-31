import { describe, expect, it } from "vitest";
import {
  calculateSelectionStatistics,
  calculateTextStatistics,
  formatByteSize
} from "./textStatistics";

describe("text statistics", () => {
  it("counts Chinese, Japanese, combining text and emoji as visible graphemes", () => {
    expect(calculateTextStatistics("中文 日本語 e\u0301 😀\r\n第二段")).toEqual({
      length: 10,
      nonWhitespaceGraphemes: 10,
      graphemes: 14,
      lineCount: 2,
      paragraphCount: 1,
      utf8Bytes: 36
    });
  });

  it("treats Windows line endings once and groups nonblank line runs into paragraphs", () => {
    const statistics = calculateTextStatistics("第一段\r\n仍是首段\r\n\r\n第二段");
    expect(statistics.nonWhitespaceGraphemes).toBe(10);
    expect(statistics.lineCount).toBe(4);
    expect(statistics.paragraphCount).toBe(2);
    expect(calculateTextStatistics("").lineCount).toBe(0);
  });

  it("uses UTF-16 editor offsets while counting the selected visible text", () => {
    const body = "前😀后\n次行";
    const selected = calculateSelectionStatistics(body, 1, 4);
    expect(selected).toMatchObject({
      hasSelection: true,
      from: 1,
      to: 4,
      text: "😀后"
    });
    expect(selected.statistics.nonWhitespaceGraphemes).toBe(2);
    expect(calculateSelectionStatistics(body, 2, 2).hasSelection).toBe(false);
    expect(calculateSelectionStatistics(body, 999, -4)).toMatchObject({ from: 0, to: 7 });
  });

  it("formats lightweight UTF-8 size details", () => {
    expect(formatByteSize(920)).toBe("920 B");
    expect(formatByteSize(2_048)).toBe("2.0 KB");
    expect(formatByteSize(2_097_152)).toBe("2.00 MB");
  });
});
