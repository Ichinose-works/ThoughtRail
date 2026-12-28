import { history, undoDepth } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  captureEditorHistory,
  createEditorStateWithHistory,
  EditorHistoryCache,
  editorHistoryCache
} from "./editorHistoryCache";

describe("virtual editor history cache", () => {
  it("restores undo history without restoring a live cursor selection", () => {
    let state = EditorState.create({ doc: "原文", extensions: history() });
    state = state.update({
      changes: { from: 2, insert: "新增" },
      userEvent: "input.type"
    }).state;
    editorHistoryCache.set("history-document", captureEditorHistory(state));

    const restored = createEditorStateWithHistory(
      "history-document",
      state.doc.toString(),
      history()
    );
    expect(undoDepth(restored)).toBe(1);
    expect(restored.selection.main.head).toBe(0);
  });

  it("evicts the least recently used entry at its capacity", () => {
    const cache = new EditorHistoryCache(2);
    const entry = { documentText: "正文", serializedHistory: null };
    cache.set("a", entry);
    cache.set("b", entry);
    expect(cache.get("a")).not.toBeNull();
    cache.set("c", entry);
    expect(cache.has("a")).toBe(true);
    expect(cache.has("b")).toBe(false);
  });
});
