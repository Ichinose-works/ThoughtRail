import { describe, expect, it } from "vitest";
import type { SavedCollection, ThoughtDocument } from "../types";
import {
  collectionIdFromViewId,
  collectionViewId,
  filterDocumentsForCollection,
  orderDocumentsForCollection
} from "./collections";

function document(
  id: string,
  folderId: string,
  tags: string[],
  sequence: number
): ThoughtDocument {
  return {
    id,
    title: id,
    body: id,
    folderId,
    kind: "未分类",
    tags,
    updatedLabel: "今天",
    sequence,
    createdAt: sequence,
    updatedAt: sequence,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

function collection(patch: Partial<SavedCollection> = {}): SavedCollection {
  return {
    id: "collection-id",
    name: "雨夜集合",
    sourceKind: "folder",
    sourceId: "folder-a",
    sourceLabel: "雨夜",
    sourceAvailable: true,
    sortMode: "manual",
    orderedDocumentIds: ["c", "a"],
    createdAt: 1,
    updatedAt: 1,
    ...patch
  };
}

const documents = [
  document("a", "folder-a", ["列车"], 0),
  document("b", "folder-b", ["雨夜"], 1),
  document("c", "folder-a", ["雨夜", "列车"], 2),
  document("d", "folder-a", [], 3)
];

describe("saved collections", () => {
  it("round-trips collection view ids without confusing other views", () => {
    expect(collectionIdFromViewId(collectionViewId("abc"))).toBe("abc");
    expect(collectionIdFromViewId("tag:雨夜")).toBeNull();
  });

  it("keeps the collection's manual order and appends newly matching members", () => {
    expect(orderDocumentsForCollection(documents, collection()).map(({ id }) => id)).toEqual([
      "c",
      "a",
      "d"
    ]);
  });

  it("uses the live folder or tag rule and safely empties a missing source", () => {
    expect(
      filterDocumentsForCollection(
        documents,
        collection({ sourceKind: "tag", sourceId: "tag-id", sourceLabel: "列车" })
      ).map(({ id }) => id)
    ).toEqual(["a", "c"]);
    expect(
      orderDocumentsForCollection(documents, collection({ sourceAvailable: false }))
    ).toEqual([]);
  });

  it("applies automatic sorting without overwriting the saved manual order", () => {
    const automatic = collection({ sortMode: "created" });
    expect(orderDocumentsForCollection(documents, automatic).map(({ id }) => id)).toEqual([
      "d",
      "c",
      "a"
    ]);
    expect(automatic.orderedDocumentIds).toEqual(["c", "a"]);
  });
});
