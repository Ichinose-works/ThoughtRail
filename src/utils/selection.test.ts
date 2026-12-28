import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import { selectedDocumentsInViewOrder, toggleDocumentSelection } from "./selection";

function document(id: string, sequence: number): ThoughtDocument {
  return {
    id,
    title: id,
    body: id,
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    sequence,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("document selection", () => {
  it("toggles one id without disturbing the remaining selection order", () => {
    expect(toggleDocumentSelection(["a", "b"], "a")).toEqual(["b"]);
    expect(toggleDocumentSelection(["a", "b"], "c")).toEqual(["a", "b", "c"]);
  });

  it("returns only selected documents in current view order", () => {
    const documents = [document("c", 0), document("a", 1), document("b", 2)];
    expect(selectedDocumentsInViewOrder(documents, ["b", "c"]).map(({ id }) => id)).toEqual([
      "c",
      "b"
    ]);
  });

  it("ignores selected ids that are absent from the current folder or search result", () => {
    expect(selectedDocumentsInViewOrder([document("a", 0)], ["missing"])).toEqual([]);
  });
});
