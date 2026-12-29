import { describe, expect, it } from "vitest";
import { applyFlowEdit, buildFlowSearchPreview } from "./flowSearchReplace";

const documents = [
  { id: "a", body: "雨夜列车与雨夜车站。" },
  { id: "b", body: "Train train トレイン" },
  { id: "c", body: "范围之外的雨夜。" }
];

describe("flow search and replace planning", () => {
  it("replaces only fully contained matches in one card with its full-body baseline intact", () => {
    const preview = buildFlowSearchPreview(documents, null, "雨夜", "晴", { caseSensitive: true }, { documentId: "a", from: 3, to: 8 });
    expect(preview.matches).toEqual([{ documentId: "a", anchor: 5, head: 7 }]);
    expect(preview.replacements).toEqual([{ documentId: "a", expectedBody: documents[0].body, newBody: "雨夜列车与晴车站。", matchCount: 1 }]);
    expect(buildFlowSearchPreview(documents, new Set(), "雨夜", "晴", { caseSensitive: true }).matches).toEqual([]);
  });
  it("reports editor positions for a body stored with Windows line breaks, and keeps those breaks", () => {
    const body = "甲\r\n船乙\r\n\r\n丙船丁";
    const preview = buildFlowSearchPreview([{ id: "win", body }], null, "船", "舟", { caseSensitive: true });
    const shown = body.replaceAll("\r\n", "\n");
    expect(preview.matches.map(match => [match.anchor, shown.slice(match.anchor, match.head)])).toEqual([[2, "船"], [7, "船"]]);
    expect(preview.replacements[0].newBody).toBe("甲\r\n舟乙\r\n\r\n丙舟丁");
    // The selected range comes from the editor too: only the second passage is inside it.
    const second = buildFlowSearchPreview([{ id: "win", body }], null, "船", "舟", { caseSensitive: true }, { documentId: "win", from: 6, to: 9 });
    expect(second.matches).toEqual([{ documentId: "win", anchor: 7, head: 8 }]);
    expect(second.replacements[0].newBody).toBe("甲\r\n船乙\r\n\r\n丙舟丁");
  });

  it("puts back what was found with the line breaks it was stored with", () => {
    const body = "头\r\n甲\r\n乙\r\n尾";
    const found = buildFlowSearchPreview([{ id: "win", body }], null, "甲(\\n)乙", "【$&】$1", { regexp: true });
    expect(found.replacements[0].newBody).toBe("头\r\n【甲\r\n乙】\r\n\r\n尾");
  });

  it("replaces one match at a time where it stands in the stored text", () => {
    const body = "甲\r\n船乙\r\n\r\n丙船丁";
    const { edits } = buildFlowSearchPreview([{ id: "win", body }], null, "船", "小舟", {});
    expect(edits.map(edit => applyFlowEdit(body, edit))).toEqual(["甲\r\n小舟乙\r\n\r\n丙船丁", "甲\r\n船乙\r\n\r\n丙小舟丁"]);
    const breaks = buildFlowSearchPreview([{ id: "win", body }], null, "\\n+", "｜", { regexp: true });
    expect(breaks.matches.map(match => [match.anchor, match.head])).toEqual([[1, 2], [4, 6]]);
    expect(breaks.replacements[0].newBody).toBe("甲｜船乙｜丙船丁");
  });

  it("finds whole words and patterns, and says when a pattern cannot be read", () => {
    const docs = [{ id: "a", body: "train trains 第3章 第12章" }];
    expect(buildFlowSearchPreview(docs, null, "train", "", { wholeWord: true }).matches).toEqual([{ documentId: "a", anchor: 0, head: 5 }]);
    const chapters = buildFlowSearchPreview(docs, null, "第(\\d+)章", "〔$1〕$$$&", { regexp: true });
    expect(chapters.replacements[0].newBody).toBe("train trains 〔3〕$第3章 〔12〕$第12章");
    expect(buildFlowSearchPreview(docs, null, "x*", "y", { regexp: true }).matches).toEqual([]);
    expect(buildFlowSearchPreview(docs, null, "第(", "", { regexp: true })).toMatchObject({ invalid: true, matches: [] });
  });

  it("counts literal CJK matches only inside the selected flow scope", () => {
    const preview = buildFlowSearchPreview(
      documents,
      new Set(["a", "b"]),
      "雨夜",
      "晴夜",
      { caseSensitive: true }
    );

    expect(preview.matchCount).toBe(2);
    expect(preview.affectedDocumentCount).toBe(1);
    expect(preview.replacements).toEqual([
      {
        documentId: "a",
        expectedBody: "雨夜列车与雨夜车站。",
        newBody: "晴夜列车与晴夜车站。",
        matchCount: 2
      }
    ]);
    expect(preview.matches[0]).toEqual({ documentId: "a", anchor: 0, head: 2 });
  });

  it("supports case-insensitive Latin search without treating query or replacement as regexp syntax", () => {
    const preview = buildFlowSearchPreview(
      documents,
      null,
      "train",
      "$&.next",
      {}
    );

    expect(preview.matchCount).toBe(2);
    expect(preview.replacements[0].newBody).toBe("$&.next $&.next トレイン");

    const literal = buildFlowSearchPreview(
      [{ id: "literal", body: "a.b 与 a-b" }],
      null,
      "a.b",
      "命中",
      { caseSensitive: true }
    );
    expect(literal.matchCount).toBe(1);
    expect(literal.replacements[0].newBody).toBe("命中 与 a-b");
  });

  it("returns an empty safe plan for an empty query", () => {
    expect(buildFlowSearchPreview(documents, null, "", "x", {})).toEqual({
      matches: [],
      edits: [],
      matchCount: 0,
      affectedDocumentCount: 0,
      replacements: []
    });
  });
});
