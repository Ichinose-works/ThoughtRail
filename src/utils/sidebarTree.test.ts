import { describe, expect, it } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import {
  buildSidebarFolderTree,
  recursiveSidebarDocumentCounts,
  orderedSidebarParentItems,
  planSidebarTreeMove,
  sidebarNavigationDocumentBudget,
  sidebarFolderAncestry,
  shouldSummarizeSidebarDocuments,
  sliceSidebarDocuments
} from "./sidebarTree";

function folder(
  id: string,
  parentId: string | null,
  rank: string
): ThoughtFolder {
  return { id, parentId, rank, name: id, accent: "#999", sortMode: "manual" };
}

function document(id: string, folderId: string, sequence: number, updatedAt: number): ThoughtDocument {
  return {
    id,
    title: id,
    body: "",
    folderId,
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    updatedAt,
    sequence,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("recursiveSidebarDocumentCounts", () => {
  const folders = [folder("root", null, "a"), folder("child", "root", "b"), folder("other", null, "c")];
  const parent = document("p", "root", 0, 1);
  const child = document("c", "child", 1, 1);
  const outside = document("o", "other", 2, 1);
  it("counts descendants once and excludes hidden, trashed and transient documents", () => {
    const counts = recursiveSidebarDocumentCounts(folders, [parent, child, child, outside,
      { ...document("hidden", "child", 3, 1), draftVisible: false },
      { ...document("trash", "child", 4, 1), status: "trashed" },
      { ...document("pending", "child", 5, 1), isDraft: true }]);
    expect([...counts]).toEqual([["root", 2], ["child", 1], ["other", 1]]);
  });
  it("uses aggregate ownership independently from ordinary folders", () => {
    const counts = recursiveSidebarDocumentCounts(folders, [parent, child, outside],
      new Map([["p", "other"], ["c", "other"], ["o", "child"]]));
    expect([...counts]).toEqual([["root", 1], ["child", 1], ["other", 2]]);
  });
  it("recomputes after move, removal and restore, and tolerates a damaged hierarchy", () => {
    expect(recursiveSidebarDocumentCounts(folders, [parent, { ...child, folderId: "other" }]).get("root")).toBe(1);
    expect(recursiveSidebarDocumentCounts(folders, [parent]).get("child")).toBe(0);
    expect(recursiveSidebarDocumentCounts(folders, [parent, child]).get("root")).toBe(2);
    const cycle = [folder("root", "child", "a"), folder("child", "root", "b")];
    expect([...recursiveSidebarDocumentCounts(cycle, [child])]).toEqual([["root", 1], ["child", 1]]);
  });
});

describe("buildSidebarFolderTree", () => {
  it("omits the inbox and keeps ranked nested folders", () => {
    const tree = buildSidebarFolderTree([
      folder("inbox", null, "a0"),
      folder("second", null, "b0"),
      folder("first", null, "a0"),
      folder("child", "first", "a0")
    ]);

    expect(tree.map((branch) => branch.folder.id)).toEqual(["first", "second"]);
    expect(tree[0].children[0]).toMatchObject({
      folder: { id: "child" },
      depth: 1
    });
  });

  it("keeps orphaned folders visible and resolves ancestry defensively", () => {
    const folders = [
      folder("root", null, "a0"),
      folder("child", "root", "a0"),
      folder("orphan", "missing", "b0")
    ];
    expect(buildSidebarFolderTree(folders).map((branch) => branch.folder.id)).toEqual([
      "root",
      "orphan"
    ]);
    expect(sidebarFolderAncestry(folders, "child")).toEqual(["root", "child"]);
  });
});

describe("sliceSidebarDocuments", () => {
  const documents = Array.from({ length: 7 }, (_, index) =>
    document(`doc-${index}`, "inbox", index, index)
  );

  it("takes the configured sequence and keeps an extra active document in its relative position", () => {
    const slice = sliceSidebarDocuments(documents, {
      expanded: false,
      sortMode: "manual",
      limit: 5,
      activeDocumentId: "doc-6"
    });

    expect(slice.documents.map(({ id }) => id)).toEqual([
      "doc-0", "doc-1", "doc-2", "doc-3", "doc-4", "doc-6"
    ]);
    expect(slice.totalCount).toBe(7);
    expect(slice.isLimited).toBe(true);
    expect(slice.canReorder).toBe(false);
  });

  it("uses the complete configured order after expansion and permits reorder", () => {
    const slice = sliceSidebarDocuments(documents, {
      expanded: true,
      sortMode: "manual"
    });

    expect(slice.documents.map(({ id }) => id)).toEqual([
      "doc-0",
      "doc-1",
      "doc-2",
      "doc-3",
      "doc-4",
      "doc-5",
      "doc-6"
    ]);
    expect(slice.isLimited).toBe(false);
    expect(slice.canReorder).toBe(true);
  });

  it("allows a complete short folder to reorder without an extra expansion step", () => {
    const slice = sliceSidebarDocuments(documents.slice(0, 5), {
      expanded: false,
      sortMode: "updated"
    });
    expect(slice.documents).toHaveLength(5);
    expect(slice.canReorder).toBe(true);
  });

  it("only summarizes folders with more than twenty direct documents", () => {
    expect(shouldSummarizeSidebarDocuments(0)).toBe(false);
    expect(shouldSummarizeSidebarDocuments(1)).toBe(false);
    expect(shouldSummarizeSidebarDocuments(20)).toBe(false);
    expect(shouldSummarizeSidebarDocuments(21)).toBe(true);
  });

  it("reserves part of a long folder's rows for its direct child folders", () => {
    expect(sidebarNavigationDocumentBudget(0)).toBe(20);
    expect(sidebarNavigationDocumentBudget(3)).toBe(17);
    expect(sidebarNavigationDocumentBudget(20)).toBe(0);
    expect(sidebarNavigationDocumentBudget(28)).toBe(0);

    const hiddenDocuments = sliceSidebarDocuments(documents, {
      expanded: false,
      sortMode: "manual",
      limit: sidebarNavigationDocumentBudget(20)
    });
    expect(hiddenDocuments.documents).toEqual([]);
    expect(hiddenDocuments.isLimited).toBe(true);
    expect(hiddenDocuments.canReorder).toBe(false);
  });

  it("keeps an active document as one extra row even when folders consume the budget", () => {
    const slice = sliceSidebarDocuments(documents, {
      expanded: false,
      sortMode: "manual",
      activeDocumentId: "doc-0",
      limit: 0
    });
    expect(slice.documents.map(({ id }) => id)).toEqual(["doc-0"]);
    expect(slice.isLimited).toBe(true);
  });
});

describe("unified sidebar parent order", () => {
  it("interleaves documents and child folders by the shared tree rank", () => {
    const folders = [
      { ...folder("parent", null, "a0"), treeRank: 0 },
      { ...folder("child", "parent", "a0"), treeRank: 1 }
    ];
    const documents = [
      { ...document("first", "parent", 0, 10), treeRank: 0 },
      { ...document("last", "parent", 1, 20), treeRank: 2 }
    ];

    expect(
      orderedSidebarParentItems(folders, documents, "parent", "manual")
        .map(({ kind, id }) => `${kind}:${id}`)
    ).toEqual(["document:first", "folder:child", "document:last"]);
  });

  it("sorts folders and documents together for automatic title order", () => {
    const folders = [
      { ...folder("parent", null, "a0"), treeRank: 0 },
      { ...folder("folder-b", "parent", "a0"), name: "B 文件夹", treeRank: 0 }
    ];
    const documents = [
      { ...document("doc-a", "parent", 0, 10), title: "A 文档", treeRank: 1 }
    ];
    expect(
      orderedSidebarParentItems(folders, documents, "parent", "title")
        .map(({ kind, id }) => `${kind}:${id}`)
    ).toEqual(["document:doc-a", "folder:folder-b"]);
  });
});

describe("planSidebarTreeMove", () => {
  const folders = [
    { ...folder("source", null, "a0"), treeRank: 0 },
    { ...folder("target", null, "a1"), treeRank: 1, sortMode: "title" as const },
    { ...folder("target-child", "target", "a0"), treeRank: 1 }
  ];
  const documents = [
    { ...document("dragged", "source", 0, 10), title: "拖动文档", treeRank: 0 },
    { ...document("target-doc", "target", 0, 20), title: "A 文档", treeRank: 0 }
  ];

  it("plans an inside drop as a complete target order and preserves automatic visible order", () => {
    const plan = planSidebarTreeMove(
      folders,
      documents,
      { kind: "document", id: "dragged" },
      { kind: "folder", id: "target", parentId: null, placement: "inside" }
    );
    expect(plan).toMatchObject({
      sourceParentId: "source",
      targetParentId: "target",
      targetSortMode: "title"
    });
    expect(plan?.orderedItems).toEqual([
      { kind: "document", id: "target-doc" },
      { kind: "folder", id: "target-child" },
      { kind: "document", id: "dragged" }
    ]);
  });

  it("rejects documents at the root and folder cycles before invoking storage", () => {
    expect(planSidebarTreeMove(
      folders,
      documents,
      { kind: "document", id: "dragged" },
      { kind: "folder", id: "target", parentId: null, placement: "before" }
    )).toBeNull();
    expect(planSidebarTreeMove(
      folders,
      documents,
      { kind: "folder", id: "target" },
      { kind: "folder", id: "target-child", parentId: "target", placement: "inside" }
    )).toBeNull();
  });
});
