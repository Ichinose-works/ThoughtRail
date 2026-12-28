import { describe, expect, it, vi } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { closeBrackets, insertBracket } from "@codemirror/autocomplete";
import { foldedRanges, foldEffect } from "@codemirror/language";
import { continueThoughtRailFootnote, footnoteDocument, footnoteEditingExtensions } from "./footnoteExtensions";
import { thoughtRailMarkdownLanguage } from "./editorExtensions";
import { copyFootnoteContent, pasteFootnoteContent, deleteFootnoteContent } from "./footnoteContent";

function setup(doc = "正文", at = doc.length) {
  let state = EditorState.create({ doc, selection: { anchor: at }, extensions: [EditorState.allowMultipleSelections.of(true), history(), closeBrackets(), thoughtRailMarkdownLanguage, footnoteEditingExtensions] });
  return {
    get state() { return state; },
    edit(text: string, from = state.selection.main.from, to = state.selection.main.to, userEvent = "input.type") {
      state = state.update({ changes: { from, to, insert: text }, selection: { anchor: from + text.length }, userEvent }).state;
    },
    select(anchor: number, head = anchor) { state = state.update({ selection: { anchor, head } }).state; },
    type(text: string) {
      for (const char of text) state = (insertBracket(state, char) ?? state.update(state.replaceSelection(char), { userEvent: "input.type" })).state;
    },
    enter() { return continueThoughtRailFootnote({ state, dispatch: tr => { state = tr.state; } }); },
    undo() { return undo({ state, dispatch: tr => { state = tr.state; } }); },
    redo() { return redo({ state, dispatch: tr => { state = tr.state; } }); },
    dispatch: (tr: ReturnType<EditorState["update"]>) => { state = tr.state; }
  };
}
const notes = (state: EditorState) => state.field(footnoteDocument).index.definitions;

describe("footnote editing uses the original document and history", () => {
  it("never leaves a newly typed reference behind when undoing a definition completed after delayed cursor movement", () => {
    const now = vi.spyOn(Date, "now");
    try {
      now.mockReturnValue(1000);
      const editor = setup(); editor.type("[^12");
      now.mockReturnValue(10000); editor.select(0);
      expect(notes(editor.state).map(note => note.id)).toEqual(["12"]);
      editor.undo();
      const index = editor.state.field(footnoteDocument).index;
      expect(index.references.every(ref => index.definitions.some(def => def.normalizedId === ref.normalizedId))).toBe(true);
      editor.redo(); expect(notes(editor.state).map(note => note.id)).toEqual(["12"]);
    } finally { now.mockRestore(); }
  });
  it("adds a missing definition with the reference, preserves the body cursor and undoes both together", () => {
    const editor = setup();
    editor.edit("[^1]", 2, 2, "input.paste");
    expect(editor.state.doc.toString()).toBe("正文[^1]\n\n[^1]: ");
    expect(editor.state.selection.main.head).toBe(6);
    expect(editor.undo()).toBe(true);
    expect(editor.state.doc.toString()).toBe("正文");
    expect(editor.redo()).toBe(true);
    expect(notes(editor.state)).toHaveLength(1);
  });

  it("keeps one untouched automatic definition in step with the paired reference ID", () => {
    const editor = setup();
    editor.type("[^12");
    expect(editor.state.doc.toString()).toBe("正文[^12]\n\n[^12]: ");
    expect(notes(editor.state).map(note => note.id)).toEqual(["12"]);
    editor.type("]");
    expect(editor.state.doc.toString()).toBe("正文[^12]\n\n[^12]: ");
    expect(editor.state.selection.main.head).toBe(7);
    editor.undo();
    expect(editor.state.doc.toString()).toBe("正文");
    editor.redo();
    expect(notes(editor.state).map(item => item.id)).toEqual(["12"]);
  });

  it("deduplicates repeat references, keeps deleted references' explanations and handles renumbering", () => {
    const editor = setup("正文[^1]\n\n[^1]: 已写好的说明", 6);
    editor.edit("及[^1]");
    expect(notes(editor.state)).toHaveLength(1);
    editor.edit("2", 4, 5);
    editor.select(6);
    expect(notes(editor.state).map(item => item.id)).toEqual(["1", "2"]);
    expect(notes(editor.state)[0].content).toBe("已写好的说明");
    editor.edit("正文", 0, editor.state.doc.toString().indexOf("\n\n"), "delete.selection");
    expect(notes(editor.state).map(item => item.id)).toEqual(["1", "2"]);
    expect(notes(editor.state)[0].content).toBe("已写好的说明");
  });

  it("pastes definitions without duplicating them and moves only note blocks behind later prose", () => {
    const original = "正文";
    const editor = setup(original);
    editor.edit("[^1]\n\n[^1]: 第一段\n\n    第二段\n\n后续正文", 2, 2, "input.paste");
    const text = editor.state.doc.toString();
    expect(text.indexOf("后续正文")).toBeLessThan(text.indexOf("[^1]:"));
    expect(notes(editor.state)).toHaveLength(1);
    expect(notes(editor.state)[0].content).toBe("第一段\n\n第二段");
    expect(text.slice(0, editor.state.selection.main.head).endsWith("后续正文")).toBe(true);
    editor.undo(); expect(editor.state.doc.toString()).toBe(original);
    editor.redo(); expect(editor.state.doc.toString()).toBe(text);
  });

  it("does not rewrite a loaded/remote document and preserves the caret in a relocated legacy definition", () => {
    const original = "开始[^1]\n\n[^1]: 既有说明\n\n旧文档后续正文";
    const editor = setup(original, original.indexOf("既有说明") + 4);
    expect(editor.state.doc.toString()).toBe(original);
    editor.dispatch(editor.state.update({ changes: { from: 0, to: 0, insert: "同步" } }));
    expect(editor.state.doc.toString()).toBe("同步" + original);
    editor.edit("补充");
    const text = editor.state.doc.toString();
    expect(text.indexOf("旧文档后续正文")).toBeLessThan(text.indexOf("[^1]:"));
    expect(text.slice(0, editor.state.selection.main.head).endsWith("既有说明补充")).toBe(true);
    const before = editor.state;
    editor.edit("继续");
    const changes: number[] = [];
    // Once in its area, ordinary note editing updates only the input position.
    const tr = before.update({ changes: { from: before.selection.main.head, insert: "继续" }, userEvent: "input.type" });
    tr.changes.iterChanges(from => changes.push(from));
    expect(changes).toHaveLength(1);
  });

  it("keeps four-space indentation through multiple lines and blank-separated paragraphs", () => {
    const editor = setup("正文[^1]\n\n[^1]: 第一段");
    expect(editor.enter()).toBe(true);
    editor.edit("第二行");
    expect(editor.enter()).toBe(true);
    expect(editor.enter()).toBe(true);
    editor.edit("第二段");
    expect(editor.state.doc.toString()).toBe("正文[^1]\n\n[^1]: 第一段\n    第二行\n    \n    第二段");
    expect(notes(editor.state)[0].content).toBe("第一段\n第二行\n\n第二段");
    editor.select(2); expect(editor.enter()).toBe(false);
  });

  it("removes only its untouched automatic placeholder when ':' starts a handwritten definition", () => {
    const editor = setup("", 0);
    editor.type("[^1]");
    expect(notes(editor.state)).toHaveLength(1);
    editor.type(":");
    editor.edit(" 人工说明");
    expect(notes(editor.state)).toHaveLength(1);
    expect(notes(editor.state)[0].content).toBe("人工说明");
    const original = "正文[^1]\n\n[^1]: 原有说明";
    const second = setup(original, 0);
    second.edit("[^1]: 另一份明确说明\n\n", 0, 0, "input.paste");
    expect(notes(second.state).map(item => item.content)).toEqual(["另一份明确说明", "原有说明"]);
  });

  it("does not complete literals or references inside an explanation", () => {
    const editor = setup();
    editor.edit(" `[^内联]`\n\n~~~\n[^围栏]\n~~~\n```[^注释]```\n\n    [^代码]\n\n[^1]: 说明中的[^字面量]", 2, 2, "input.paste");
    expect(notes(editor.state).map(item => item.id)).toEqual(["1"]);
  });

  it("preserves the composed ID and only follows its untouched placeholder", () => {
    const editor = setup();
    editor.type("[^");
    editor.edit("设", 4, 4, "input.type.compose");
    editor.edit("设定", 4, 5, "input.type.compose");
    expect(notes(editor.state).map(note => note.id)).toEqual(["设定"]);
    editor.type("]");
    expect(notes(editor.state).map(item => item.id)).toEqual(["设定"]);
    expect(editor.state.doc.toString()).toBe("正文[^设定]\n\n[^设定]: ");
    editor.undo(); expect(editor.state.doc.toString()).toBe("正文");
    editor.redo(); expect(editor.state.doc.toString()).toBe("正文[^设定]\n\n[^设定]: ");
  });

  it("keeps multicursor ranges on body input and does not duplicate shared IDs", () => {
    const editor = setup("甲\n乙", 1);
    const tr = editor.state.update({ changes: [{ from: 1, insert: "[^1]" }, { from: 3, insert: "[^1]" }],
      selection: EditorSelection.create([EditorSelection.cursor(5), EditorSelection.cursor(11)], 1), userEvent: "input.paste" });
    expect(tr.state.doc.toString()).toBe("甲[^1]\n乙[^1]\n\n[^1]: ");
    expect(notes(tr.state)).toHaveLength(1);
    expect(tr.state.selection.ranges).toHaveLength(2);
    expect(tr.state.selection.main.head).toBe(11);
  });

  it("folds without changing text/history and unfolds when search selects hidden content", () => {
    const editor = setup("正文[^1]\n\n[^1]: 第一段\n\n    搜索目标", 0);
    const original = editor.state.doc.toString(), def = notes(editor.state)[0];
    editor.dispatch(editor.state.update({ effects: foldEffect.of({ from: def.contentFrom, to: def.to }) }));
    expect(foldedRanges(editor.state).size).toBe(1);
    expect(editor.state.doc.toString()).toBe(original);
    expect(editor.undo()).toBe(false);
    editor.select(original.indexOf("搜索目标"), original.length);
    expect(foldedRanges(editor.state).size).toBe(0);
    expect(editor.state.selection.main).toEqual(EditorSelection.range(original.indexOf("搜索目标"), original.length));
  });

  it("keeps a pasted paragraph/list/code indentation inside the middle note and copies only its authored indentation", () => {
    const original = "正文[^1] [^2]\n\n[^1]: 第一条\n\n[^2]: 第二条";
    const editor = setup(original, original.indexOf("第一条") + 3);
    const content = "\n段落\n\n- 一级\n  - 二级\n    代码缩进";
    const insertion = pasteFootnoteContent(content, editor.state);
    editor.edit(insertion, editor.state.selection.main.head, editor.state.selection.main.head, "input.paste");
    expect(notes(editor.state).map(def => def.content)).toEqual(["第一条" + content, "第二条"]);
    const def = notes(editor.state)[0]; editor.select(def.contentFrom, def.to);
    const raw = editor.state.sliceDoc(def.contentFrom, def.to);
    expect(copyFootnoteContent(raw, editor.state)).toBe("第一条" + content);
    expect(editor.state.sliceDoc(def.contentFrom, def.to)).toBe(raw);
    editor.select(0, editor.state.doc.length);
    expect(copyFootnoteContent(editor.state.doc.toString(), editor.state)).toBe(editor.state.doc.toString());
    expect(pasteFootnoteContent(content, editor.state)).toBe(content);
    editor.undo(); expect(editor.state.doc.toString()).toBe(original);
    editor.redo(); expect(notes(editor.state)[1].content).toBe("第二条");
  });

  it("joins explanation lines safely and stops at note boundaries without preventing explicit whole-note deletion", () => {
    const editor = setup("正文[^1] [^2]\n\n[^1]: 第一行\n\n    第二行\n\n[^2]: 后一条");
    editor.select(editor.state.doc.toString().indexOf("第二行"));
    expect(deleteFootnoteContent(true)({ state: editor.state, dispatch: editor.dispatch })).toBe(true);
    expect(notes(editor.state)[0].content).toBe("第一行\n第二行");
    expect(deleteFootnoteContent(true)({ state: editor.state, dispatch: editor.dispatch })).toBe(true);
    expect(notes(editor.state)[0].content).toBe("第一行第二行");
    const def = notes(editor.state)[0]; editor.select(def.contentFrom);
    const before = editor.state.doc.toString();
    expect(deleteFootnoteContent(true)({ state: editor.state, dispatch: editor.dispatch })).toBe(true);
    editor.select(def.to);
    expect(deleteFootnoteContent(false)({ state: editor.state, dispatch: editor.dispatch })).toBe(true);
    expect(editor.state.doc.toString()).toBe(before);
    editor.select(def.from, def.to);
    expect(deleteFootnoteContent(true)({ state: editor.state, dispatch: editor.dispatch })).toBe(false);
    editor.edit("", def.from, def.to, "delete.selection");
    expect(notes(editor.state).map(note => note.id)).toEqual(["2"]);
    editor.edit("补充", 0, 0); expect(notes(editor.state).map(note => note.id)).toEqual(["2"]);
  });
});
