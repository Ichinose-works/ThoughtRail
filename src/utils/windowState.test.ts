import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import {
  applyWindowDocumentViewState,
  chooseInitialWindowDocumentId,
  orderedDocumentTabIds,
  pinDocumentAtStart,
  appendCreatedDocument,
  documentSelectionForPolish,
  initializeWindowDocumentViewStates,
  shouldInitializeWindowSelection,
  updateWindowDocumentViewState
} from "./windowState";

function document(id: string): ThoughtDocument {
  return {
    id,
    title: id,
    body: "正文",
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 1 }
  };
}

describe("complete window-local UI state", () => {
  it("appends ten independent new tabs in request order despite reversed replies, keeping preview first", () => {
    const requests = new Map(Array.from({length: 10}, (_, i) => [`new${i}`, i] as const));
    let tabs = ["existingA", "existingB"];
    for (const id of [...requests.keys()].reverse()) tabs = appendCreatedDocument(tabs, id, requests);
    expect(tabs).toEqual(["existingA", "existingB", ...requests.keys()]);
    expect(appendCreatedDocument(tabs, "new3", requests)).toBe(tabs);
    const available = new Map(["preview", "opened", ...tabs].map(id => [id, {}]));
    expect(orderedDocumentTabIds("preview", pinDocumentAtStart(tabs, "opened"), available))
      .toEqual(["preview", "opened", "existingA", "existingB", ...requests.keys()]);
  });
  it("keeps the same state for duplicate cursor and measured scroll notifications", () => {
    const doc = document("a");
    const initial = new Map([[doc.id, { ...doc.viewState, scrollAnchor: { position: 0, offset: 0 } }]]);
    expect(updateWindowDocumentViewState(initial, doc, { anchor: 0, head: 0, scrollTop: 0, scrollAnchor: { position: 0, offset: 0 } }, 99)).toBe(initial);
    const changed = updateWindowDocumentViewState(initial, doc, { anchor: 1, head: 1 }, 99);
    expect(changed).not.toBe(initial);
    expect(changed.get(doc.id)?.anchor).toBe(1);
    expect(initial.get(doc.id)?.anchor).toBe(0);
  });
  it("pins at the left of the whole strip and activates existing tabs without reordering", () => {
    const map = new Map(["a", "b", "preview", "new"].map(id => [id, {}]));
    const pinned = pinDocumentAtStart(["a", "b"], "new");
    expect(orderedDocumentTabIds("preview", pinned, map)).toEqual(["preview", "new", "a", "b"]);
    expect(pinDocumentAtStart(pinned, "a")).toBe(pinned);
    expect(orderedDocumentTabIds("preview", pinDocumentAtStart(pinned, "preview"), map)).toEqual(["preview", "new", "a", "b"]);
  });
  it("uses the requested document only as valid initial content", () => {
    expect(chooseInitialWindowDocumentId("b", ["a", "b", "c"])).toBe("b");
    expect(chooseInitialWindowDocumentId("missing", ["a", "b"])).toBe("a");
    expect(chooseInitialWindowDocumentId(null, [])).toBeNull();
  });

  it("does not rerun first-window selection after navigating to an empty folder", () => {
    expect(shouldInitializeWindowSelection({
      loading: false,
      selectionAlreadyApplied: true,
      activeDocumentId: null,
      documentCount: 4
    })).toBe(false);
    expect(shouldInitializeWindowSelection({
      loading: false,
      selectionAlreadyApplied: false,
      activeDocumentId: null,
      documentCount: 4
    })).toBe(true);
  });

  it("keeps editor selection and scroll independent between full windows", () => {
    const sharedDocument = document("same-document");
    const windowA = updateWindowDocumentViewState(
      initializeWindowDocumentViewStates([sharedDocument], new Map()),
      sharedDocument,
      { anchor: 4, head: 4, scrollTop: 120 },
      10
    );
    const windowB = updateWindowDocumentViewState(
      initializeWindowDocumentViewStates([sharedDocument], new Map()),
      sharedDocument,
      { anchor: 9, head: 12, scrollTop: 640 },
      20
    );

    expect(applyWindowDocumentViewState(sharedDocument, windowA).viewState).toMatchObject({
      anchor: 4,
      head: 4,
      scrollTop: 120
    });
    expect(applyWindowDocumentViewState(sharedDocument, windowB).viewState).toMatchObject({
      anchor: 9,
      head: 12,
      scrollTop: 640
    });
    expect(sharedDocument.viewState.scrollTop).toBe(0);
  });

  it("keeps local positions for surviving documents and drops removed ones", () => {
    const first = document("first");
    const second = document("second");
    const current = updateWindowDocumentViewState(
      initializeWindowDocumentViewStates([first, second], new Map()),
      first,
      { anchor: 3, head: 3, scrollTop: 90 },
      10
    );

    const reconciled = initializeWindowDocumentViewStates([first], current);

    expect(reconciled.get(first.id)?.scrollTop).toBe(90);
    expect(reconciled.has(second.id)).toBe(false);
  });

  it("uses the current window CJK selection for polish input", () => {
    const shared = { ...document("shared"), body: "甲乙丙丁" };
    const windowState = updateWindowDocumentViewState(
      new Map(),
      shared,
      { anchor: 1, head: 3 },
      2
    );
    const localDocument = applyWindowDocumentViewState(shared, windowState);

    expect(documentSelectionForPolish(localDocument)).toEqual({
      selectionStart: 1,
      selectionEnd: 3,
      originalText: "乙丙"
    });
  });
});
