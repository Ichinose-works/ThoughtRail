import { describe, expect, it } from "vitest";
import type { ThoughtDocument, ThoughtFolder, UndoDocumentTitleInput } from "../types";
import {
  checkedDocumentVersions,
  inverseDocumentTitleInput,
  inverseFolderRenameInput,
  recreateFolderSnapshot,
  reverseLibraryTreeUndoInput,
  shouldHandleSidebarRedo,
  shouldHandleSidebarUndo,
  undoCreatedFolderInput
} from "./sidebarUndo";

const ctrlZ = {
  code: "KeyZ",
  key: "z",
  ctrlKey: true,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  isComposing: false
};

function target(tagName: string, inSidebar: boolean, isContentEditable = false) {
  return {
    tagName,
    isContentEditable,
    closest: () => inSidebar ? {} : null
  };
}

describe("sidebar undo focus routing", () => {
  it("handles plain Ctrl+Z only from a non-editable sidebar target", () => {
    expect(shouldHandleSidebarUndo(ctrlZ, target("BUTTON", true))).toBe(true);
    expect(shouldHandleSidebarUndo(ctrlZ, target("DIV", false))).toBe(false);
    expect(shouldHandleSidebarUndo({ ...ctrlZ, shiftKey: true }, target("BUTTON", true))).toBe(false);
  });

  it("leaves search inputs and editable controls to their own undo history", () => {
    expect(shouldHandleSidebarUndo(ctrlZ, target("INPUT", true))).toBe(false);
    expect(shouldHandleSidebarUndo(ctrlZ, target("TEXTAREA", true))).toBe(false);
    expect(shouldHandleSidebarUndo(ctrlZ, target("DIV", true, true))).toBe(false);
  });

  it("uses the shared key fallback and ignores input composition", () => {
    expect(shouldHandleSidebarUndo({ ...ctrlZ, code: "" }, target("DIV", true))).toBe(true);
    expect(shouldHandleSidebarUndo({ ...ctrlZ, code: "Unidentified" }, target("DIV", true))).toBe(true);
    expect(shouldHandleSidebarUndo({ ...ctrlZ, isComposing: true }, target("DIV", true))).toBe(false);
  });

  it("routes both configurable redo shortcuts only from the sidebar focus domain", () => {
    const ctrlY = { ...ctrlZ, code: "KeyY", key: "y" };
    const ctrlShiftZ = { ...ctrlZ, shiftKey: true };
    expect(shouldHandleSidebarRedo(ctrlY, target("DIV", true), ["Ctrl+Y", "Ctrl+Shift+Z"]))
      .toBe(true);
    expect(shouldHandleSidebarRedo(ctrlShiftZ, target("BUTTON", true), ["Ctrl+Y", "Ctrl+Shift+Z"]))
      .toBe(true);
    expect(shouldHandleSidebarRedo(ctrlY, target("DIV", false), ["Ctrl+Y"])).toBe(false);
    expect(shouldHandleSidebarRedo(ctrlY, target("INPUT", true), ["Ctrl+Y"])).toBe(false);
  });
});

describe("sidebar history inverse records", () => {
  const folder: ThoughtFolder = {
    id: "folder-a",
    name: "旧名称",
    parentId: null,
    accent: "#999",
    rank: "a0",
    sortMode: "manual",
    treeRank: 2,
    createdAt: 10,
    updatedAt: 20
  };
  const document: ThoughtDocument = {
    id: "document-a",
    title: "旧标题",
    titleOrigin: "temporary",
    titleLocked: false,
    body: "正文",
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    updatedAt: 30,
    sequence: 0,
    viewState: { documentId: "document-a", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };

  it("swaps tree snapshots without sharing mutable item arrays", () => {
    const input = {
      expectedScopes: [{ parentId: "a", sortMode: "manual" as const, orderedItems: [{ kind: "document" as const, id: "d" }] }],
      restoreScopes: [{ parentId: "b", sortMode: "manual" as const, orderedItems: [{ kind: "document" as const, id: "d" }] }]
    };
    const reversed = reverseLibraryTreeUndoInput(input);
    expect(reversed.expectedScopes[0].parentId).toBe("b");
    expect(reversed.restoreScopes[0].parentId).toBe("a");
    expect(reversed.expectedScopes[0].orderedItems).not.toBe(input.restoreScopes[0].orderedItems);
  });

  it("builds versioned inverse rename and title operations", () => {
    expect(inverseFolderRenameInput({
      folderId: folder.id,
      expectedName: "新名称",
      expectedParentId: null,
      expectedUpdatedAt: 15,
      restoreName: "旧名称"
    }, folder)).toMatchObject({
      expectedName: "旧名称",
      expectedUpdatedAt: 20,
      restoreName: "新名称"
    });

    const titleInput: UndoDocumentTitleInput = {
      documentId: document.id,
      expectedTitle: "新标题",
      expectedTitleOrigin: "manual",
      expectedTitleLocked: true,
      expectedUpdatedAt: 25,
      restoreTitle: "旧标题",
      restoreTitleOrigin: "temporary",
      restoreTitleLocked: false
    };
    expect(inverseDocumentTitleInput(titleInput, document)).toMatchObject({
      expectedTitle: "旧标题",
      expectedTitleOrigin: "temporary",
      restoreTitle: "新标题",
      restoreTitleOrigin: "manual",
      restoreTitleLocked: true
    });
  });

  it("captures exact folder recreation data and checked document versions", () => {
    expect(recreateFolderSnapshot(folder)).toMatchObject({ id: "folder-a", treeRank: 2, createdAt: 10 });
    expect(undoCreatedFolderInput(folder).expectedUpdatedAt).toBe(20);
    expect(checkedDocumentVersions([document])).toEqual([
      { documentId: "document-a", expectedUpdatedAt: 30 }
    ]);
  });
});
