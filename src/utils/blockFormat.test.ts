import { describe, expect, it } from "vitest";
import { EditorState, EditorSelection } from "@codemirror/state";
import { blockFormatRanges, maskBlockFormatMarkers, type FormatMarker } from "./blockFormat";
import { buildToggleInlineMarkerTransaction, thoughtRailInlineStyleRanges } from "../editorExtensions";

describe("explicit multiline formats", () => {
  it.each(["*", "**", "~~", "_"] as FormatMarker[])("toggles %s across blank paragraphs and preserves reverse selections", marker => {
    const body = "第一段\n\n第二段";
    const initial = EditorState.create({ doc: body, selection: EditorSelection.range(body.length, 0) });
    const wrapped = buildToggleInlineMarkerTransaction(initial, marker).state;
    expect(wrapped.doc.toString()).toBe(`/${marker}${body}${marker}/`);
    expect(wrapped.sliceDoc(wrapped.selection.main.from, wrapped.selection.main.to)).toBe(body);
    expect(wrapped.selection.main.anchor).toBeGreaterThan(wrapped.selection.main.head);
    expect(blockFormatRanges(wrapped.doc.toString())).toHaveLength(1);
    expect(thoughtRailInlineStyleRanges(wrapped.doc.toString())).toHaveLength(1);
    expect(buildToggleInlineMarkerTransaction(wrapped, marker).state.doc.toString()).toBe(body);
    const inside = wrapped.update({ selection: { anchor: marker.length + 2 } }).state;
    expect(buildToggleInlineMarkerTransaction(inside, marker).state.doc.toString()).toBe(body);
  });
  it("supports standalone delimiters and nested formats without changing offsets", () => {
    const text = "/*\n段一\n\n/**粗体**/ 与 /_下划线_/\n*/";
    expect(blockFormatRanges(text).map(item => item.marker)).toEqual(["*", "**", "_"]);
    expect(maskBlockFormatMarkers(text).length).toBe(text.length);
    expect(maskBlockFormatMarkers(text).split("\n")).toHaveLength(text.split("\n").length);
  });
  it("leaves escaped markers, code, URLs, file paths and crossed pairs literal", () => {
    for (const text of ["\\/*文字*/", "`/*字\n段*/`", "[链接](https://x/*path*/)", "C:/*path*/", "/*甲 /~~乙*/丙~~/", "/*未闭合"]) {
      expect(blockFormatRanges(text), text).toEqual([]);
      expect(thoughtRailInlineStyleRanges(text), text).toEqual([]);
    }
  });
  it("retains legacy pairs and their cancellation", () => {
    const text = "*旧段一\n\n旧段二*";
    expect(thoughtRailInlineStyleRanges(text)).toHaveLength(1);
    const state = EditorState.create({ doc: text, selection: { anchor: 1, head: text.length - 1 } });
    expect(buildToggleInlineMarkerTransaction(state, "*").state.doc.toString()).toBe("旧段一\n\n旧段二");
    expect(thoughtRailInlineStyleRanges("```/*绿色\n斜体*/```" )).toHaveLength(1);
  });
});
