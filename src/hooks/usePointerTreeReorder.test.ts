import { describe, expect, it } from "vitest";
import {
  hasExceededDragThreshold,
  pointerTreeDropTarget,
  shouldSuppressPostDragClick,
  treeReorderParentToken
} from "./usePointerTreeReorder";

describe("pointer tree reorder", () => {
  const dragged = { kind: "document" as const, id: "dragged", parentId: "folder-a" };

  it("waits for deliberate movement before beginning a drag", () => {
    expect(hasExceededDragThreshold(10, 10, 13, 13, 5)).toBe(false);
    expect(hasExceededDragThreshold(10, 10, 14, 14, 5)).toBe(true);
  });

  it("chooses before and after placements for a reorderable parent", () => {
    expect(pointerTreeDropTarget(dragged, {
      kind: "document",
      id: "target",
      parentId: "folder-a",
      top: 100,
      height: 40,
      parentAccepts: "both"
    }, 119)).toEqual({
      kind: "document",
      id: "target",
      parentId: "folder-a",
      placement: "before"
    });
    expect(pointerTreeDropTarget(dragged, {
      kind: "document",
      id: "target",
      parentId: "folder-a",
      top: 100,
      height: 40,
      parentAccepts: "both"
    }, 120)?.placement).toBe("after");
  });

  it("supports cross-parent, mixed and inside-folder targets", () => {
    expect(pointerTreeDropTarget(dragged, {
      kind: "document", id: "target", parentId: "folder-b", top: 0, height: 30,
      parentAccepts: "both"
    }, 4)?.parentId).toBe("folder-b");
    expect(pointerTreeDropTarget(dragged, {
      kind: "folder", id: "target-folder", parentId: null, top: 0, height: 40,
      acceptsInside: "both", parentAccepts: "folder"
    }, 20)).toEqual({
      kind: "folder",
      id: "target-folder",
      parentId: null,
      placement: "inside"
    });
  });

  it("rejects unsupported parent kinds, disabled and self targets", () => {
    expect(pointerTreeDropTarget(dragged, {
      kind: "folder", id: "root-folder", parentId: null, top: 0, height: 30,
      parentAccepts: "folder"
    }, 2)).toBeNull();
    expect(pointerTreeDropTarget(dragged, {
      kind: "document", id: "dragged", parentId: "folder-a", top: 0, height: 30,
      parentAccepts: "both"
    }, 10)).toBeNull();
    expect(pointerTreeDropTarget(dragged, {
      kind: "document", id: "target", parentId: "folder-a", top: 0, height: 30,
      dropDisabled: true, parentAccepts: "both"
    }, 10)).toBeNull();
  });

  it("uses a stable DOM token for a null folder parent", () => {
    expect(treeReorderParentToken(null)).toBe("__thought-rail-root__");
    expect(treeReorderParentToken("folder-a")).toBe("folder-a");
  });

  it("suppresses only the compatibility click after pointerup, not a later click after cancellation", () => {
    expect(shouldSuppressPostDragClick("pointerup", true)).toBe(true);
    expect(shouldSuppressPostDragClick("pointerup", false)).toBe(false);
    expect(shouldSuppressPostDragClick("escape", true)).toBe(false);
    expect(shouldSuppressPostDragClick("pointercancel", true)).toBe(false);
    expect(shouldSuppressPostDragClick("blur", true)).toBe(false);
  });
});
