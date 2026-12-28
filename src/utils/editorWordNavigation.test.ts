import { describe, expect, it, vi } from "vitest";
import { EditorState, EditorSelection } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { moveByWord, wordBoundary } from "./editorWordNavigation";

describe("word navigation", () => {
  it("crosses Chinese words, Latin words, numbers and punctuation in either direction", () => {
    const state = EditorState.create({ doc: "今天 天气很好，English 123。\n后文" });
    expect(wordBoundary(state, 0, 1)).toBe(2);
    expect(wordBoundary(state, 2, 1)).toBe(5);
    expect(wordBoundary(state, 5, -1)).toBe(3);
    expect(wordBoundary(state, 8, 1)).toBe(15);
    expect(wordBoundary(state, 15, 1)).toBe(19);
    expect(wordBoundary(state, 19, 1)).toBe(20);
    expect(wordBoundary(state, 20, 1)).toBe(21);
    expect(wordBoundary(state, 21, -1)).toBe(20);
    expect(wordBoundary(state, 0, -1)).toBe(0);
    expect(wordBoundary(state, state.doc.length, 1)).toBe(state.doc.length);
  });

  it("never splits combining characters, surrogate pairs or joined emoji", () => {
    const body = "e\u0301 🇨🇳 👩🏽‍💻 家庭👨‍👩‍👧‍👦，写作";
    const state = EditorState.create({ doc: body });
    const boundaries = new Set([...new Intl.Segmenter("zh", { granularity: "grapheme" }).segment(body)]
      .map(part => part.index));
    boundaries.add(body.length);
    let head = 0;
    while (head < body.length) {
      const next = wordBoundary(state, head, 1);
      expect(next).toBeGreaterThan(head); expect(boundaries.has(next)).toBe(true); head = next;
    }
    while (head > 0) {
      const previous = wordBoundary(state, head, -1);
      expect(previous).toBeLessThan(head); expect(boundaries.has(previous)).toBe(true); head = previous;
    }
  });

  it("uses the same boundaries for reversed selections, keeps other cursors and never edits", () => {
    let state = EditorState.create({ doc: "今天 天气很好", selection: EditorSelection.create([
      EditorSelection.range(5, 3), EditorSelection.cursor(7)
    ]), extensions: EditorState.allowMultipleSelections.of(true) });
    const dispatch = vi.fn((spec: Parameters<EditorState["update"]>[0]) => { state = state.update(spec).state; });
    const view = { get state() { return state; }, composing: false, dispatch } as unknown as EditorView;
    expect(moveByWord(-1, true)(view)).toBe(true);
    expect(state.selection.ranges[0]).toMatchObject({ anchor: 5, head: 0 });
    expect(state.selection.ranges[1]).toMatchObject({ anchor: 7, head: 5 });
    moveByWord(1, true)(view);
    expect(state.selection.ranges[0]).toMatchObject({ anchor: 5, head: 2 });
    expect(state.doc.toString()).toBe("今天 天气很好");
    Object.defineProperty(view, "composing", { value: true });
    const count = dispatch.mock.calls.length;
    expect(moveByWord(1)(view)).toBe(false);
    expect(dispatch).toHaveBeenCalledTimes(count);
  });
});
