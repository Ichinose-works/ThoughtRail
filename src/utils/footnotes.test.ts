import { describe, expect, it } from "vitest";
import {
  buildThoughtRailFootnoteInsertion,
  findThoughtRailFootnoteAt,
  findThoughtRailFootnoteDefinition,
  markdownWithoutFootnoteStructure,
  parseThoughtRailFootnotes
} from "./footnotes";

function applyChanges(
  text: string,
  changes: Array<{ from: number; to: number; insert: string }>
): string {
  let next = "";
  let position = 0;
  for (const change of changes) {
    next += text.slice(position, change.from) + change.insert;
    position = change.to;
  }
  return next + text.slice(position);
}

describe("ThoughtRail footnotes", () => {
  it("keeps blank-separated paragraphs and empty indented editing lines in one definition", () => {
    const text = "正文[^1]。\n\n[^1]: 第一段。\n    连续说明。\n\n    第二段。\n    ";
    const index = parseThoughtRailFootnotes(text);
    expect(index.references).toHaveLength(1);
    expect(index.definitions).toHaveLength(1);
    expect(index.definitions[0].content).toBe("第一段。\n连续说明。\n\n第二段。");
    expect(index.definitions[0].to).toBe(text.length);
  });

  it("excludes inline/fenced/indented code, escaped markers and comments", () => {
    const text = "`字面[^内联]` 与 \\[^转义] 和正常[^有效]\n\n~~~txt\n[^代码]\n[^定义]: 代码\n~~~\n\n    [^缩进]\n\n<!-- [^HTML] -->\n```注释[^注释]```";
    const index = parseThoughtRailFootnotes(text);
    expect(index.references.map(item => item.id)).toEqual(["有效"]);
    expect(index.definitions).toEqual([]);
  });

  it("does not treat literal references in note explanations as new body references", () => {
    const index = parseThoughtRailFootnotes("正文[^1]\n\n[^1]: 说明引用格式 [^示例]\n\n    第二段 [^仍是说明]\n\n后续正文[^2]");
    expect(index.references.map(item => item.id)).toEqual(["1", "2"]);
    expect(index.definitions[0].content).toContain("第二段 [^仍是说明]");
  });

  it("masks only definition syntax for Markdown styling without changing offsets or prose", () => {
    const text = "正文[^1]\n\n[^1]: **粗体**\n\n    普通说明与 `代码`";
    const masked = markdownWithoutFootnoteStructure(text);
    expect(masked.length).toBe(text.length);
    expect(masked.indexOf("**粗体**")).toBe(text.indexOf("**粗体**"));
    expect(masked.indexOf("普通说明与 `代码`")).toBe(text.indexOf("普通说明与 `代码`"));
    expect(masked.split("\n")).toHaveLength(text.split("\n").length);
    expect(text).toContain("[^1]:");
  });

  it("parses Chinese and Japanese labels with multiline definitions", () => {
    const text = "正文引用[^设定]，还有日本語[^ひらめき]。\n\n[^设定]: 世界观说明\n  第二行补充\n[^ひらめき]: 小さな発想";
    const index = parseThoughtRailFootnotes(text);

    expect(index.references.map((reference) => reference.id)).toEqual(["设定", "ひらめき"]);
    expect(index.definitions.map((definition) => definition.id)).toEqual(["设定", "ひらめき"]);
    expect(findThoughtRailFootnoteDefinition(index, "设定")?.content).toBe(
      "世界观说明\n第二行补充"
    );
  });

  it("ignores footnote-looking text inside fenced comments and reports unresolved references", () => {
    const text = "正文[^存在]\n```忽略[^隐藏]\n[^隐藏]: 不应解析```\n\n[^存在]: 可见说明\n另一个[^缺失]";
    const index = parseThoughtRailFootnotes(text);

    expect(index.references.map((reference) => reference.id)).toEqual(["存在", "缺失"]);
    expect(index.definitions.map((definition) => definition.id)).toEqual(["存在"]);
    const unresolved = index.references[1];
    expect(findThoughtRailFootnoteDefinition(index, unresolved.normalizedId)).toBeUndefined();
  });

  it("finds both a reference and its definition marker by position", () => {
    const text = "正文[^1]\n\n[^1]: 说明";
    const index = parseThoughtRailFootnotes(text);

    expect(findThoughtRailFootnoteAt(index, text.indexOf("[^1]") + 2)?.kind).toBe("reference");
    expect(findThoughtRailFootnoteAt(index, text.lastIndexOf("[^1]") + 2)?.kind).toBe(
      "definition"
    );
  });

  it("inserts the next numeric reference after a selection and appends its definition", () => {
    const text = "参考文字[^3]\n\n[^3]: 既有脚注";
    const insertion = buildThoughtRailFootnoteInsertion(text, 2);
    const result = applyChanges(text, insertion.changes);

    expect(insertion.id).toBe("4");
    expect(result).toBe("参考[^4]文字[^3]\n\n[^3]: 既有脚注\n\n[^4]: ");
    expect(insertion.cursor).toBe(result.length);
  });

  it("creates a complete reference and definition pair in an empty document", () => {
    const insertion = buildThoughtRailFootnoteInsertion("", 0);
    const result = applyChanges("", insertion.changes);

    expect(result).toBe("[^1]\n\n[^1]: ");
    expect(insertion.cursor).toBe(result.length);
  });
});
