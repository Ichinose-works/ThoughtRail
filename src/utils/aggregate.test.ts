import { describe, expect, it } from "vitest";
import type { AggregateSnapshot, ThoughtDocument } from "../types";
import {
  AGGREGATE_ROOT_VIEW_ID,
  aggregateDocumentsForView,
  aggregateFolderIdFromViewId,
  aggregateFolderViewId,
  buildAggregateFolderTree,
  isAggregateViewId,
  orderedAggregateParentItems,
  planAggregateTreeMove
} from "./aggregate";

function document(id: string, title: string, updatedAt: number): ThoughtDocument {
  return {
    id,
    title,
    body: title,
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "刚刚",
    updatedAt,
    sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

const snapshot: AggregateSnapshot = {
  rootId: "aggregate-root",
  rootName: "总集",
  settings: { capacityLimit: 20, activeFolderId: "folder-a", rootSortMode: "manual", updatedAt: 1 },
  folders: [
    { id: "folder-a", parentId: null, name: "A", sortMode: "manual", treeRank: 2, directDocumentCount: 2, createdAt: 1, updatedAt: 1 },
    { id: "folder-b", parentId: null, name: "B", sortMode: "updated", treeRank: 1, directDocumentCount: 1, createdAt: 1, updatedAt: 1 },
    { id: "folder-c", parentId: "folder-b", name: "C", sortMode: "manual", treeRank: 0, directDocumentCount: 0, createdAt: 1, updatedAt: 1 }
  ],
  memberships: [
    { documentId: "one", folderId: "folder-a", treeRank: 4, createdAt: 1, updatedAt: 1 },
    { documentId: "two", folderId: "folder-a", treeRank: 2, createdAt: 1, updatedAt: 1 },
    { documentId: "three", folderId: "folder-b", treeRank: 0, createdAt: 1, updatedAt: 1 }
  ]
};

describe("aggregate view projection", () => {
  it("uses namespaced folder view ids without confusing the fixed root", () => {
    expect(aggregateFolderViewId("folder-a")).toBe("aggregate:folder-a");
    expect(aggregateFolderIdFromViewId("aggregate:folder-a")).toBe("folder-a");
    expect(aggregateFolderIdFromViewId(AGGREGATE_ROOT_VIEW_ID)).toBeNull();
    expect(isAggregateViewId(AGGREGATE_ROOT_VIEW_ID)).toBe(true);
    expect(isAggregateViewId("aggregate:folder-a")).toBe(true);
    expect(isAggregateViewId("inbox")).toBe(false);
  });

  it("builds a stable nested tree and recovers orphaned parents at the root", () => {
    const tree = buildAggregateFolderTree([
      ...snapshot.folders,
      { id: "orphan", parentId: "missing", name: "孤儿", sortMode: "manual", treeRank: 3, directDocumentCount: 0, createdAt: 1, updatedAt: 1 }
    ]);
    expect(tree.map(({ folder }) => folder.id)).toEqual(["folder-b", "folder-a", "orphan"]);
    expect(tree[0].children.map(({ folder }) => folder.id)).toEqual(["folder-c"]);

    const cyclic = buildAggregateFolderTree([
      { ...snapshot.folders[0], id: "cycle-a", parentId: "cycle-b" },
      { ...snapshot.folders[1], id: "cycle-b", parentId: "cycle-a" }
    ]);
    expect(cyclic.flatMap((branch) => [
      branch.folder.id,
      ...branch.children.map(({ folder }) => folder.id)
    ]).sort()).toEqual(["cycle-a", "cycle-b"]);
  });

  it("keeps direct manual membership order and uses configured automatic sorting", () => {
    const documents = [
      document("one", "甲", 1),
      document("two", "乙", 2),
      document("three", "丙", 3),
      document("outside", "不在总集", 4)
    ];
    expect(
      aggregateDocumentsForView(documents, snapshot, aggregateFolderViewId("folder-a"))
        .map(({ id }) => id)
    ).toEqual(["two", "one"]);
    expect(
      aggregateDocumentsForView(documents, snapshot, aggregateFolderViewId("folder-b"))
        .map(({ id }) => id)
    ).toEqual(["three"]);
    expect(
      aggregateDocumentsForView(documents, snapshot, AGGREGATE_ROOT_VIEW_ID)
        .map(({ id }) => id)
    ).toEqual(["three", "two", "one"]);
  });

  it("plans aggregate-only mixed moves without allowing folder cycles or root documents", () => {
    const documents = [
      document("one", "甲", 1),
      document("two", "乙", 2),
      document("three", "丙", 3)
    ];
    expect(orderedAggregateParentItems(snapshot, documents, "folder-a"))
      .toEqual([
        { kind: "document", id: "two" },
        { kind: "document", id: "one" }
      ]);

    expect(planAggregateTreeMove(
      snapshot,
      documents,
      { kind: "document", id: "one" },
      { kind: "document", id: "three", parentId: "folder-b", placement: "before" }
    )).toMatchObject({
      sourceParentId: "folder-a",
      targetParentId: "folder-b",
      targetSortMode: "updated",
      orderedItems: [
        { kind: "folder", id: "folder-c" },
        { kind: "document", id: "one" },
        { kind: "document", id: "three" }
      ]
    });
    expect(planAggregateTreeMove(
      snapshot,
      documents,
      { kind: "folder", id: "folder-b" },
      { kind: "folder", id: "folder-c", parentId: "folder-b", placement: "inside" }
    )).toBeNull();
    expect(planAggregateTreeMove(
      snapshot,
      documents,
      { kind: "document", id: "one" },
      { kind: "folder", id: AGGREGATE_ROOT_VIEW_ID, parentId: null, placement: "inside" }
    )).toBeNull();
  });
});
