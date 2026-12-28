// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { AggregateSnapshot, ThoughtDocument, ThoughtFolder } from "../types";
import { documentIdsForDrag, documentMoveShortcutTargets, planDocumentDrop, prepareDocumentMove } from "./documentMoves";

const folders: ThoughtFolder[] = ["inbox", "a", "b", "child"].map((id, index) => ({
  id, name: id, parentId: id === "child" ? "b" : null, rank: String(index),
  sortMode: "manual", accent: "orange", treeRank: id === "child" ? 0 : index
}));
const documents: ThoughtDocument[] = ["one", "two", "three", "hidden"].map((id, index) => ({
  id, title: id, folderId: index < 2 ? "a" : "b", body: "正文", kind: "未分类", tags: [],
  sequence: index, treeRank: index === 3 ? 0 : index + 1, updatedLabel: "今天", draftVisible: id !== "hidden",
  viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
}));
const aggregate: AggregateSnapshot = {
  rootId: "aggregate-root", rootName: "总集", settings: { capacityLimit: 20, activeFolderId: "y", rootSortMode: "manual", updatedAt: 0 },
  folders: ["x", "y"].map((id, index) => ({ id, name: id, parentId: null, sortMode: "manual", treeRank: index, createdAt: 0, updatedAt: 0, directDocumentCount: 2 })),
  memberships: documents.map((doc, index) => ({ documentId: doc.id, folderId: index === 0 ? "y" : "x", treeRank: index, createdAt: 0, updatedAt: 0 }))
};
const context = { space: "library" as const, folders, documents, aggregate };

describe("atomic document move planning", () => {
  it("keeps the captured navigation-summary order even when it differs from the saved manual order", () => {
    const result = planDocumentDrop(context, ["one", "two"],
      { kind: "folder", id: "b", parentId: null, placement: "inside" }, ["two", "one"]);
    expect(result?.input.documents.map(item => item.id)).toEqual(["two", "one"]);
    expect(result?.input.orderedItems).toBeUndefined();
  });
  it("keeps a selected drag group, deduplicates aliases, and excludes an unrelated old selection", () => {
    expect(documentIdsForDrag("two", ["one", "two", "one"])).toEqual(["one", "two"]);
    expect(documentIdsForDrag("three", ["one", "two"])).toEqual(["three"]);
  });

  it("inserts the whole group in tree order at the actual target level, retaining child folders", () => {
    const result = planDocumentDrop(context, ["two", "one", "two"],
      { kind: "document", id: "three", parentId: "b", placement: "before" });
    expect(result?.input).toEqual({ space: "library", targetFolderId: "b",
      documents: [{ id: "one", expectedParentId: "a" }, { id: "two", expectedParentId: "a" }],
      orderedItems: [{ kind: "folder", id: "child" }, { kind: "document", id: "one" },
        { kind: "document", id: "two" }, { kind: "document", id: "three" }]
    });
    // Hidden drafts are preserved by the transaction, not promoted by visible ordering.
    expect(result?.input.orderedItems?.some(item => item.id === "hidden")).toBe(false);
  });

  it("uses aggregate membership instead of the documents' ordinary parents", () => {
    const result = planDocumentDrop({ ...context, space: "aggregate" }, ["one", "two"],
      { kind: "folder", id: "y", parentId: null, placement: "inside" });
    expect(result?.input.documents).toEqual([{ id: "two", expectedParentId: "x" }, { id: "one", expectedParentId: "y" }]);
    expect(result?.input.orderedItems).toBeUndefined();
    expect(result?.input.space).toBe("aggregate");
  });

  it("leaves saved manual-order prepending to the transaction for right-click and shortcut moves", () => {
    expect(prepareDocumentMove(context, ["two", "one"], "b").documents.map(item=>item.id)).toEqual(["one","two"]);
    expect(prepareDocumentMove(context, ["one", "three"], "b")).toEqual({
      space: "library", targetFolderId: "b", documents: [
        { id: "one", expectedParentId: "a" }, { id: "three", expectedParentId: "b" }
      ]
    });
  });

  it("rejects missing sources or targets instead of silently dropping a member", () => {
    expect(() => prepareDocumentMove(context, ["one", "gone"], "b")).toThrow("未执行");
    expect(() => prepareDocumentMove(context, ["one"], "deleted-folder")).toThrow("不存在");
    expect(planDocumentDrop(context, ["one", "two"],
      { kind: "document", id: "two", parentId: "a", placement: "after" })).toBeNull();
    expect(planDocumentDrop(context, ["one", "two"],
      { kind: "folder", id: "a", parentId: null, placement: "inside" })).toBeNull();
  });
});

describe("folder shortcut focus ownership", () => {
  it("uses the focused card and never carries a stale sidebar selection into the editor", () => {
    const card = document.createElement("article");
    card.dataset.reorderDocumentId = "two";
    card.innerHTML = '<div class="cm-editor"><div contenteditable="true"></div></div>';
    expect(documentMoveShortcutTargets(card.querySelector("[contenteditable]"), "one", ["three"])).toEqual(["two"]);
    card.removeAttribute("data-reorder-document-id");
    expect(documentMoveShortcutTargets(card.querySelector("[contenteditable]"), "one", ["three"])).toEqual(["one"]);
  });
  it("uses the sidebar selection only in the sidebar, excluding input fields and dialogs", () => {
    const sidebar = document.createElement("aside");
    sidebar.className = "sidebar";
    sidebar.innerHTML = '<button>条目</button><input />';
    expect(documentMoveShortcutTargets(sidebar.querySelector("button"), "one", ["two", "three", "two"])).toEqual(["two", "three"]);
    expect(documentMoveShortcutTargets(sidebar.querySelector("input"), "one", ["two"])).toEqual([]);
    expect(documentMoveShortcutTargets(document.createElement("button"), "one", ["two"])).toEqual([]);
    sidebar.setAttribute("role", "dialog");
    expect(documentMoveShortcutTargets(sidebar.querySelector("button"), "one", ["two"])).toEqual([]);
  });
});
