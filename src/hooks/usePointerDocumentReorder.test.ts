import { describe, expect, it } from "vitest";
import { pointerDocumentDropTarget } from "./usePointerDocumentReorder";

describe("pointerDocumentDropTarget", () => {
  it("chooses the half of a valid target under the pointer", () => {
    const hit = { documentId: "target", top: 100, height: 40 };

    expect(pointerDocumentDropTarget("dragged", hit, 119)).toEqual({
      documentId: "target",
      placement: "before"
    });
    expect(pointerDocumentDropTarget("dragged", hit, 120)).toEqual({
      documentId: "target",
      placement: "after"
    });
  });

  it("clears a previous target when the pointer is over blank space or the dragged row", () => {
    expect(pointerDocumentDropTarget("dragged", null, 120)).toBeNull();
    expect(pointerDocumentDropTarget(
      "dragged",
      { documentId: "dragged", top: 100, height: 40 },
      120
    )).toBeNull();
  });
});
