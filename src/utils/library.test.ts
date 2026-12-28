import { describe, expect, it } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import {
  filterDocumentsForView,
  findDocumentSearchMatch,
  documentSearchOccurrences,
  resolveEditorReveal,
  flattenFolderTree,
  folderDisplayName,
  publicFolderRoute,
  RECENT_FOLDER_ID,
  RECENT_WINDOW_MS,
  ROOT_FOLDER_LABEL,
  rankDocumentsForHybridSearch,
  tagViewId
} from "./library";

const folders: ThoughtFolder[] = [
  { id: "inbox", name: "收件箱", accent: "#f80", parentId: null, rank: "a0", sortMode: "manual" },
  { id: "b", name: "第二层", accent: "#999", parentId: "a", rank: "a2", sortMode: "manual" },
  { id: "a", name: "故事", accent: "#888", parentId: null, rank: "a1", sortMode: "manual" }
];

function document(
  id: string,
  folderId: string,
  title: string,
  body: string,
  updatedAt: number
): ThoughtDocument {
  return {
    id,
    folderId,
    title,
    body,
    updatedAt,
    updatedLabel: "今天",
    kind: "未分类",
    tags: [],
    sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("library navigation", () => {
  it("keeps tag scopes while a public document still uses the tag and falls back to an ordinary folder otherwise", () => {
    const tagged = tagViewId("共享+A");
    expect(publicFolderRoute(tagged, new Set(["共享+A"]), "writing")).toBe(tagged);
    expect(publicFolderRoute(tagged, new Set(), "writing")).toBe("writing");
    expect(publicFolderRoute("tag:%bad", new Set(), "inbox")).toBe("inbox");
    expect(publicFolderRoute("ordinary-folder", new Set(), "inbox")).toBe("ordinary-folder");
  });
  it("lists each literal hit at its original UTF-16 position and scopes the proposal to displayed titles", () => {
    const item = { ...document("a", "a", "词词", "İ🙂词/x词/词", 1), proposedTitle: "新词", tags: ["词"] };
    const result = documentSearchOccurrences(item, "词 词", folders, "all", true);
    const all = result.page(0, 20);
    expect(result.count).toBe(7);
    expect(result.fields).toEqual([{ label: "拟题", count: 1 }, { label: "正式标题", count: 2 }, { label: "正文", count: 3 }, { label: "标签", count: 1 }]);
    expect(all.map(hit => hit.label)).toEqual(["拟题", "正式标题", "正式标题", "正文", "正文", "正文", "标签"]);
    expect(all.filter(hit => hit.field === "body").map(hit => [hit.documentStart, hit.documentEnd])).toEqual([[3,4], [6,7], [8,9]]);
    expect(documentSearchOccurrences(item, "新词", folders, "all").count).toBe(0);
    expect(documentSearchOccurrences(item, ".", folders, "body").count).toBe(0);
    expect(filterDocumentsForView([item], "a", "新词", 3, folders, "title", true)).toEqual([item]);
    expect(rankDocumentsForHybridSearch([item], "all", "新词", [], 3, folders, "title", true)).toEqual([item]);
  });
  it("relocates an edited result only when its original passage is uniquely identified", () => {
    const body = "起点：猫，继续写了另一段文字。终点：猫。";
    const hit = { sourceBody: body, anchor: body.lastIndexOf("猫"), head: body.lastIndexOf("猫") + 1 };
    expect(resolveEditorReveal(hit, "序言" + body)).toEqual({ anchor: hit.anchor + 2, head: hit.head + 2 });
    expect(resolveEditorReveal(hit, "只剩下孤立的猫。")).toBeNull();
    expect(resolveEditorReveal(hit, body + body)).toBeNull();
    expect(resolveEditorReveal({ sourceBody: "昨夜在远处听到钟声。", anchor: 8, head: 9 }, "无关的新段落里也写了声。")).toBeNull();
  });
  it("maps the exact repeat between stored Windows line endings and the editor's LF offsets", () => {
    const raw = "🙂针\r\n针\r\n针。", lf = raw.replace(/\r\n/g, "\n");
    const third = documentSearchOccurrences(document("a", "a", "原稿", raw, 1), "针").page(2, 1)[0];
    const stored = { anchor: third.documentStart!, head: third.documentEnd!, sourceBody: raw };
    const selected = resolveEditorReveal(stored, lf)!;
    expect(selected).toEqual({ anchor: lf.lastIndexOf("针"), head: lf.lastIndexOf("针") + 1 });
    expect(resolveEditorReveal({ ...selected, sourceBody: lf }, raw)).toEqual({ anchor: stored.anchor, head: stored.head });
  });
  it("limits matches and snippets to chosen fields, excluding mixed-field semantic fallback", () => {
    const docs = [document("a", "a", "标题命中", "普通正文", 1), document("b", "b", "普通标题", "正文命中", 2)];
    expect(filterDocumentsForView(docs, "all", "命中", 3, folders, "title").map(doc => doc.id)).toEqual(["a"]);
    expect(findDocumentSearchMatch(docs[1], "命中", folders, "body")?.label).toBe("正文");
    expect(rankDocumentsForHybridSearch(docs, "all", "命中", [{ documentId: "a", score: 1, snippet: "命中", startOffset: 0, endOffset: 2 }], 3, folders, "body").map(doc => doc.id)).toEqual(["b"]);
    expect(findDocumentSearchMatch(docs[0], "标题 普通", folders, "title")).toBeNull();
  });
  it("puts a late keyword before clipping and excludes initial drafts and trash", () => {
    const doc = document("a", "a", "普通标题", "很长的前置正文".repeat(20) + "命中词" + "后文".repeat(40), 1);
    const hit = findDocumentSearchMatch(doc, "命中词")!;
    expect(hit.highlightStart).toBeLessThanOrEqual(5);
    expect(hit.snippet.slice(hit.highlightStart, hit.highlightEnd)).toBe("命中词");
    expect(filterDocumentsForView([{ ...doc, draftVisible: false }, { ...doc, id: "b", status: "trashed" }], "all", "命中词")).toEqual([]);
  });
  it("flattens nested folders in tree order and excludes the system inbox", () => {
    expect(flattenFolderTree(folders).map(({ id, depth }) => [id, depth])).toEqual([
      ["a", 0],
      ["b", 1]
    ]);
  });

  it("filters title and body using all search tokens", () => {
    const documents = [
      document("1", "a", "雨夜列车", "角色在港口等待", 100),
      document("2", "b", "白昼", "列车驶离", 200)
    ];
    expect(filterDocumentsForView(documents, "all", "列车 港口", 500).map(({ id }) => id)).toEqual([
      "1"
    ]);
    expect(filterDocumentsForView(documents, "b", "列车", 500).map(({ id }) => id)).toEqual([
      "2"
    ]);
  });

  it("presents and searches the internal inbox as the user-facing unorganized folder", () => {
    const rootDocument = document("root", "inbox", "随手记录", "普通正文", 100);
    expect(folderDisplayName(rootDocument.folderId, folders)).toBe(ROOT_FOLDER_LABEL);
    expect(findDocumentSearchMatch(rootDocument, "未整理", folders)).toMatchObject({
      field: "folder",
      label: "文件夹",
      snippet: ROOT_FOLDER_LABEL
    });
    expect(filterDocumentsForView([rootDocument], "all", "未整理", 500, folders)).toEqual([
      rootDocument
    ]);
    expect(filterDocumentsForView([rootDocument], "all", "收件箱", 500, folders)).toEqual([]);
  });

  it("shows only the last seven days in recent order", () => {
    const now = 10 * RECENT_WINDOW_MS;
    const documents = [
      document("old", "a", "旧", "", now - RECENT_WINDOW_MS - 1),
      document("newer", "a", "新", "", now - 10),
      document("newest", "a", "最新", "", now - 1)
    ];
    expect(
      filterDocumentsForView(documents, RECENT_FOLDER_ID, "", now).map(({ id }) => id)
    ).toEqual(["newest", "newer"]);
  });

  it("filters canonical tags and searches type, series, tags and folder names", () => {
    const first = {
      ...document("1", "a", "雨夜", "正文", 100),
      kind: "独立原创故事",
      seriesName: "午夜车站",
      tags: ["列车", "悬疑"]
    };
    const second = {
      ...document("2", "b", "白昼", "正文", 200),
      kind: "资料",
      tags: ["考据"]
    };
    expect(filterDocumentsForView([first, second], tagViewId("悬疑"), "").map(({ id }) => id))
      .toEqual(["1"]);
    expect(filterDocumentsForView([first, second], "all", "原创 午夜 列车 故事", 500, folders)
      .map(({ id }) => id)).toEqual(["1"]);
  });

  it("returns a compact body hit with exact editor offsets", () => {
    const item = document(
      "body-hit",
      "a",
      "雨夜记录",
      "开头有一段铺垫。\n角色在午夜列车的最后一节车厢里醒来，然后看见了海。",
      100
    );
    const match = findDocumentSearchMatch(item, "列车 海", folders);
    if (!match) throw new Error("expected a body search match");
    expect(match?.field).toBe("body");
    expect(match?.label).toBe("正文");
    expect(match?.snippet).toContain("午夜列车");
    expect(item.body.slice(match.documentStart ?? 0, match.documentEnd ?? 0)).toBe("列车");
    expect(match.snippet.slice(match.highlightStart, match.highlightEnd)).toBe("列车");
  });

  it("labels metadata hits without pretending they are body positions", () => {
    const item = {
      ...document("tag-hit", "b", "白昼", "普通正文", 100),
      tags: ["铁道", "考据"]
    };
    const match = findDocumentSearchMatch(item, "铁道", folders);
    if (!match) throw new Error("expected a tag search match");
    expect(match).toMatchObject({ field: "tag", label: "标签", documentStart: null });
    expect(match.snippet.slice(match.highlightStart, match.highlightEnd)).toBe("铁道");
  });

  it("keeps lexical hits first and adds sufficiently similar semantic-only results", () => {
    const lexical = document("lexical", "a", "午夜列车", "正文", 100);
    const semantic = document("semantic", "a", "海边来信", "另一段文字", 90);
    const weak = document("weak", "a", "无关记录", "普通内容", 80);
    const ranked = rankDocumentsForHybridSearch(
      [weak, semantic, lexical],
      "a",
      "列车",
      [
        { documentId: "semantic", score: 0.82, snippet: "海边的铁轨", startOffset: 0, endOffset: 0 },
        { documentId: "weak", score: 0.2, snippet: "无关", startOffset: 0, endOffset: 0 }
      ],
      500,
      folders
    );
    expect(ranked.map(({ id }) => id)).toEqual(["lexical", "semantic"]);
    expect(rankDocumentsForHybridSearch([semantic], "b", "列车", [
      { documentId: "semantic", score: 0.9, snippet: "海边的铁轨", startOffset: 0, endOffset: 0 }
    ], 500, folders)).toEqual([]);
  });
});
