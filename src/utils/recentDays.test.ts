import { expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import { documentsByDay, openingWords } from "./recentDays";

it("puts recent drafts under the day they were last touched", () => {
  const now = new Date(2026, 11, 29, 9).getTime(), hours = (n: number) => now - n * 3_600_000;
  const doc = (id: string, updatedAt: number) => ({ id, updatedAt }) as ThoughtDocument;
  expect(documentsByDay([doc("a", hours(1)), doc("b", hours(15)), doc("c", hours(80))], now).map(day => [day.label, day.documents.map(item => item.id)]))
    .toEqual([["今天", ["a"]], ["昨天", ["b"]], ["最近 7 天", ["c"]]]);
  expect(documentsByDay([doc("a", hours(1))], now).map(day => day.label)).toEqual(["今天"]);
});

it("reads the first words of a draft without its marks", () => {
  expect(openingWords("\n\n### 离岸之前\n晚班船")).toBe("离岸之前");
  expect(openingWords("![](thoughtrail-asset://x)\n> **渡口**的石阶")).toBe("渡口的石阶");
  expect(openingWords("- [ ] ")).toBe("[ ]");
  expect(openingWords("  \n")).toBe("");
});
