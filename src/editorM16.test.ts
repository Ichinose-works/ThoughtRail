import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree, highlightingFor } from "@codemirror/language";
import { describe, expect, it } from "vitest";
import { thoughtRailMarkdownLanguage, thoughtRailMarkdownHighlight, thoughtRailLinkRanges, thoughtRailInlineStyleRanges, buildToggleInlineMarkerTransaction } from "./editorExtensions";
import { history, undo, redo } from "@codemirror/commands";
import { tags } from "@lezer/highlight";

describe("only resolved Markdown links receive link styling", () => {
  const ranges = (body: string) => {
    const state = EditorState.create({ doc: body, extensions: [thoughtRailMarkdownLanguage, thoughtRailMarkdownHighlight] });
    ensureSyntaxTree(state, body.length, 1000);
    expect(highlightingFor(state, [tags.link])).toBeNull();
    return thoughtRailLinkRanges(state).map(range => body.slice(range.from, range.to));
  };
  it("keeps ordinary, escaped, nested and unfinished brackets plain", () => {
    expect(ranges("[文字] \\[转义] [外[内]层] [未闭合 [缺失][ref] [^1]")).toEqual([]);
  });
  it("preserves image source styling without coloring ordinary or invalid brackets", () => {
    expect(ranges("![图片](thoughtrail-asset://id) ![图][ref] ![ref][] ![ref]\n\n[ref]: assets/image.png"))
      .toEqual(expect.arrayContaining(["![图片](thoughtrail-asset://id)", "![图][ref]", "![ref][]", "![ref]"]));
    expect(ranges("[普通] ![未闭合 \\[转义] ```![注释](image.png)``` ![无定义]"))
      .toEqual([]);
  });
  it("keeps inline, autolinks and defined reference links and their formatting", () => {
    const body = "[**名称**](https://example.org) <https://example.org> [文字][ID] [短式]\n\n[id]: https://example.org\n[短式]: https://example.org";
    expect(ranges(body)).toEqual(expect.arrayContaining(["[**名称**](https://example.org)", "<https://example.org>", "[文字][ID]", "[短式]"]));
    expect(ranges("```[链接](https://example.org)``` [普通]")).toEqual([]);
  });
});

describe("green comments compose with existing formats without leaking pairs", () => {
  it("keeps inside and outside pairs independent, including paragraphs and surrounding bold", () => {
    const body = "**前```*斜体\n\n跨段*与~~删除~~ **粗体**```后** 普通";
    const ranges = thoughtRailInlineStyleRanges(body);
    expect(ranges.map(range => body.slice(range.from, range.to))).toEqual([
      body.slice(0, -3), "*斜体\n\n跨段*", "~~删除~~", "**粗体**"
    ]);
    const unclosed = "```*未闭合```正文* 后文";
    expect(thoughtRailInlineStyleRanges(unclosed)).toEqual([]);
    expect(thoughtRailInlineStyleRanges("```~~开放注释~~").map(range => range.className)).toEqual(["tr-strike"]);
  });
  it.each(["*", "**", "~~"] as const)("toggles comment content and undoes/redoes once: %s", marker => {
    const body = "```甲\n\n乙```";
    let state = EditorState.create({ doc: body, selection: { anchor: 3, head: body.length - 3 }, extensions: history() });
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    const applied = state.doc.toString();
    expect(thoughtRailInlineStyleRanges(applied)).toHaveLength(1);
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    expect(state.doc.toString()).toBe(body);
    const dispatch = (tr: ReturnType<EditorState["update"]>) => { state = tr.state; };
    expect(undo({ state, dispatch })).toBe(true); expect(state.doc.toString()).toBe(applied);
    expect(redo({ state, dispatch })).toBe(true); expect(state.doc.toString()).toBe(body);
  });
});
