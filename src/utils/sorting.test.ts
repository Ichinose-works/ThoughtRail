import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import { edgeAutoScrollSpeed, moveDocumentRelative, sortDocuments } from "./sorting";

function document(
  id: string,
  sequence: number,
  title: string,
  createdAt: number,
  updatedAt: number
): ThoughtDocument {
  return {
    id,
    sequence,
    title,
    createdAt,
    updatedAt,
    body: id,
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

const documents = [
  document("b", 1, "故事 10", 100, 400),
  document("a", 0, "故事 2", 300, 200),
  document("c", 2, "雨夜", 200, 300)
];

describe("document sorting", () => {
  it("supports manual, modified, created and natural title order", () => {
    expect(sortDocuments(documents, "manual").map(({ id }) => id)).toEqual(["a", "b", "c"]);
    expect(sortDocuments(documents, "updated").map(({ id }) => id)).toEqual(["b", "c", "a"]);
    expect(sortDocuments(documents, "created").map(({ id }) => id)).toEqual(["a", "c", "b"]);
    expect(sortDocuments(documents, "title").map(({ id }) => id)).toEqual(["a", "b", "c"]);
  });

  it("moves a document before or after a target without losing ids", () => {
    expect(moveDocumentRelative(["a", "b", "c", "d"], "d", "b", "before")).toEqual([
      "a",
      "d",
      "b",
      "c"
    ]);
    expect(moveDocumentRelative(["a", "b", "c", "d"], "a", "c", "after")).toEqual([
      "b",
      "c",
      "a",
      "d"
    ]);
  });

  it("leaves the order unchanged for invalid or self drops", () => {
    const order = ["a", "b"];
    expect(moveDocumentRelative(order, "a", "a", "before")).toBe(order);
    expect(moveDocumentRelative(order, "missing", "a", "before")).toBe(order);
    expect(moveDocumentRelative(order, "a", "b", "before")).toBe(order);
  });

  it("accelerates automatic scrolling near either edge", () => {
    expect(edgeAutoScrollSpeed(150, 100, 500, 80, 24)).toBe(-9);
    expect(edgeAutoScrollSpeed(300, 100, 500, 80, 24)).toBe(0);
    expect(edgeAutoScrollSpeed(480, 100, 500, 80, 24)).toBe(18);
    expect(edgeAutoScrollSpeed(600, 100, 500, 80, 24)).toBe(24);
  });
});
