import { describe, expect, it } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import {
  buildDocumentMoveUndo,
  buildDocumentReorderUndo,
  buildSidebarTreeMoveUndo
} from "./libraryTreeUndo";

const folders: ThoughtFolder[] = [
  { id: "inbox", name: "未整理", accent: "", parentId: null, rank: "0", treeRank: 0, sortMode: "manual" },
  { id: "a", name: "A", accent: "", parentId: null, rank: "1", treeRank: 1, sortMode: "updated" },
  { id: "b", name: "B", accent: "", parentId: null, rank: "2", treeRank: 2, sortMode: "manual" }
];

function document(id: string, folderId: string, treeRank: number): ThoughtDocument {
  return {
    id,
    title: id,
    body: "",
    folderId,
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    sequence: treeRank,
    treeRank,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("library tree undo snapshots", () => {
  it("captures the real manual order while expecting a drag target's new manual order", () => {
    const documents = [document("a1", "a", 0), document("a2", "a", 1), document("b1", "b", 0)];
    const undo = buildSidebarTreeMoveUndo(folders, documents, { kind: "document", id: "a1" }, {
      sourceParentId: "a",
      targetParentId: "b",
      targetSortMode: "manual",
      orderedItems: [{ kind: "document", id: "a1" }, { kind: "document", id: "b1" }]
    });
    expect(undo.restoreScopes.find((scope) => scope.parentId === "a")?.orderedItems.map((item) => item.id))
      .toEqual(["a1", "a2"]);
    expect(undo.expectedScopes.find((scope) => scope.parentId === "a")?.orderedItems.map((item) => item.id))
      .toEqual(["a2"]);
    expect(undo.expectedScopes.find((scope) => scope.parentId === "b")?.orderedItems.map((item) => item.id))
      .toEqual(["a1", "b1"]);
  });

  it("builds one atomic snapshot for documents moved from multiple folders", () => {
    const documents = [document("a1", "a", 0), document("a2", "a", 1), document("b1", "b", 0)];
    const undo = buildDocumentMoveUndo(folders, documents, ["a2", "a1"], "b");
    expect(undo?.restoreScopes).toHaveLength(2);
    expect(undo?.expectedScopes.find((scope) => scope.parentId === "a")?.orderedItems).toEqual([]);
    expect(undo?.expectedScopes.find((scope) => scope.parentId === "b")?.orderedItems.map((item) => item.id))
      .toEqual(["b1", "a2", "a1"]);
  });

  it("keeps child-folder slots stable when a flow reorder changes document order", () => {
    const child: ThoughtFolder = {
      id: "child",
      name: "子目录",
      accent: "",
      parentId: "a",
      rank: "0",
      treeRank: 1,
      sortMode: "manual"
    };
    const documents = [document("a1", "a", 0), document("a2", "a", 2)];
    const undo = buildDocumentReorderUndo([...folders, child], documents, "a", ["a2", "a1"]);
    expect(undo.expectedScopes[0].orderedItems.map((item) => item.id))
      .toEqual(["a2", "child", "a1"]);
    expect(undo.restoreScopes[0].orderedItems.map((item) => item.id))
      .toEqual(["a1", "child", "a2"]);
  });
});
