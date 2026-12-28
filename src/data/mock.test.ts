import { describe, expect, it } from "vitest";
import { buildMockDocuments, estimateDocumentHeight, mockFolders } from "./mock";

describe("mock document generator", () => {
  it("builds the requested number of uniquely identified documents", () => {
    const documents = buildMockDocuments(400);
    expect(documents).toHaveLength(400);
    expect(new Set(documents.map((document) => document.id)).size).toBe(400);
  });

  it("only assigns known folders", () => {
    const knownFolders = new Set(mockFolders.map((folder) => folder.id));
    const documents = buildMockDocuments(1000);
    expect(documents.every((document) => knownFolders.has(document.folderId))).toBe(true);
  });

  it("estimates more height for longer content", () => {
    expect(estimateDocumentHeight("短句")).toBeLessThan(
      estimateDocumentHeight("较长的正文".repeat(100))
    );
  });
});
