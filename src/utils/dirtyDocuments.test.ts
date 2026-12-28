import { describe, expect, it } from "vitest";
import { collectDirtyDocumentIds, remapDirtyDocumentId } from "./dirtyDocuments";

describe("dirty document flush planning", () => {
  it("flushes only dirty documents in a 400-document library", () => {
    const documentIds = Array.from({ length: 400 }, (_, index) => `document-${index}`);
    const dirtyBodies = new Set(["document-217"]);
    const dirtyViewStates = new Set(["document-312"]);

    expect(collectDirtyDocumentIds(documentIds, dirtyBodies, dirtyViewStates)).toEqual([
      "document-217",
      "document-312"
    ]);
  });

  it("deduplicates a document whose body and view state are both dirty", () => {
    expect(
      collectDirtyDocumentIds(
        ["a", "b", "a"],
        new Set(["a"]),
        new Set(["a", "stale"])
      )
    ).toEqual(["a"]);
  });

  it("moves dirty state from a draft id to its persisted UUID", () => {
    const dirtyIds = new Set(["draft-1", "other"]);
    expect(remapDirtyDocumentId(dirtyIds, "draft-1", "stored-1")).toBe(true);
    expect([...dirtyIds]).toEqual(["other", "stored-1"]);
    expect(remapDirtyDocumentId(dirtyIds, "missing", "stored-2")).toBe(false);
  });
});
