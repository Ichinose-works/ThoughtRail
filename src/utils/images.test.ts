import { describe, expect, it } from "vitest";
import { EditorState, type Transaction } from "@codemirror/state";
import { history, isolateHistory, redo, undo } from "@codemirror/commands";
import {
  buildImageMarkdownInsertion,
  imageAltFromFileName,
  imageWidthChange,
  parseThoughtRailImageReferences
} from "./images";

const firstId = "018f0000-0000-7000-8000-000000000001";
const secondId = "018f0000-0000-7000-8000-000000000002";

describe("ThoughtRail image Markdown", () => {
  it("sizes one occurrence, maps the existing selection and undoes as one change", () => {
    const picture = `![同一资源](thoughtrail-asset://${firstId})`;
    const body = `${picture}\n正文\n${picture}`;
    let state = EditorState.create({ doc: body, selection: { anchor: picture.length + 1, head: picture.length + 3 }, extensions: history() });
    const originalSelection = state.selection.main;
    const change = imageWidthChange(body, 0, 320)!;
    state = state.update({ changes: change, userEvent: "input.image.resize", annotations: isolateHistory.of("full") }).state;
    expect(parseThoughtRailImageReferences(state.doc.toString()).map(ref => ref.displayWidth)).toEqual([320, undefined]);
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("正文");
    const dispatch = (tr: Transaction) => { state = tr.state; };
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe(body);
    expect(state.selection.main).toEqual(originalSelection);
    expect(redo({ state, dispatch })).toBe(true);
    state = state.update({ changes: imageWidthChange(state.doc.toString(), 0, null)! }).state;
    expect(state.doc.toString()).toBe(body);
    expect(imageWidthChange(body, 1, 200)).toBeNull();
    expect(imageWidthChange(body, 0, Number.NaN)).toBeNull();
  });

  it("retains resource ownership when an out-of-range width falls back to default", () => {
    const [reference] = parseThoughtRailImageReferences(`![图](thoughtrail-asset://${firstId} "tr-width=99999")`);
    expect(reference.assetId).toBe(firstId);
    expect(reference.displayWidth).toBeUndefined();
  });
  it("parses internal images without treating ordinary links as images", () => {
    const body = `文档 [链接](thoughtrail-asset://${firstId})\n![中文图](thoughtrail-asset://${secondId})`;
    expect(parseThoughtRailImageReferences(body)).toEqual([
      expect.objectContaining({ assetId: secondId, alt: "中文图" })
    ]);
  });

  it("inserts after existing text without replacing a selection", () => {
    const result = buildImageMarkdownInsertion("保留这段文字后继续", 6, [
      { assetId: firstId, fileName: "雨夜[截图].PNG" }
    ]);
    expect(result?.insert).toBe(
      `\n![雨夜 截图](thoughtrail-asset://${firstId})\n`
    );
    expect(result?.from).toBe(6);
  });

  it("keeps a reused picture's description and width (M37)", () => {
    const result = buildImageMarkdownInsertion("", 0, [{ assetId: firstId, fileName: "", alt: "原图", width: 480 }]);
    expect(result?.insert).toBe(`![原图](thoughtrail-asset://${firstId} "tr-width=480")`);
    const plain = buildImageMarkdownInsertion("", 0, [{ assetId: firstId, fileName: "", alt: "", width: null }]);
    expect(plain?.insert).toBe(`![](thoughtrail-asset://${firstId})`);
    expect(parseThoughtRailImageReferences(result!.insert)[0]).toMatchObject({ assetId: firstId, alt: "原图", displayWidth: 480 });
  });

  it("uses readable fallback alt text and keeps multiple images ordered", () => {
    expect(imageAltFromFileName("[].webp")).toBe("图片");
    const result = buildImageMarkdownInsertion("", 0, [
      { assetId: firstId, fileName: "第一张.jpg" },
      { assetId: secondId, fileName: "第二张.gif" }
    ]);
    expect(result?.insert).toBe(
      `![第一张](thoughtrail-asset://${firstId})\n![第二张](thoughtrail-asset://${secondId})`
    );
  });
  it.each([
    ["正文", 0, "图\n正文"], ["正文", 2, "正文\n图"], ["前后", 1, "前\n图\n后"],
    ["前\n\n后", 2, "前\n图\n后"], ["前\n\n\n后", 2, "前\n图\n\n后"],
    ["[^1]: 注释\n    ", 13, "[^1]: 注释\n    图"]
  ])("uses only required newlines at %s / %s", (body, at, expected) => {
    const insertion = buildImageMarkdownInsertion(body, at, [{ assetId: firstId, fileName: "图.png" }])!;
    const result = body.slice(0, insertion.from) + insertion.insert + body.slice(insertion.from);
    expect(result.replace(`![图](thoughtrail-asset://${firstId})`, "图")).toBe(expected);
  });
});
