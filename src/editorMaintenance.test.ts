import { describe, expect, it } from "vitest";
import { history, redo, redoDepth, undo } from "@codemirror/commands";
import { EditorState, type Transaction } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { buildToggleInlineMarkerTransaction, moveThoughtRailLineDown, moveThoughtRailLineUp, thoughtRailMarkdownLanguage, thoughtRailSelectionSafetyFilter } from "./editorExtensions";
import { editorCommentRanges, markdownWithoutComments } from "./utils/editorComments";
import { captureEditorHistory, createEditorStateWithHistory, editorHistoryCache } from "./utils/editorHistoryCache";

describe("editor maintenance regressions", () => {
  it.each(["（", "【", "「", "『", "“", "‘"])("keeps one full-width input and redo in the same history: %s", symbol => {
    let state = EditorState.create({ doc: "前中文后", selection: { anchor: 1, head: 3 },
      extensions: [history(), thoughtRailSelectionSafetyFilter] });
    const original = state.doc.toString();
    state = state.update({ changes: { from: 1, to: 3, insert: symbol }, selection: { anchor: 2 }, userEvent: "input.type.compose" }).state;
    expect(state.doc.toString()).toBe(`前${symbol}后`);
    const dispatch = (tr: Transaction) => { state = tr.state; };
    for (let repeat = 0; repeat < 2; repeat++) {
      expect(undo({ state, dispatch })).toBe(true);
      expect(state.doc.toString()).toBe(original);
      expect(redo({ state, dispatch })).toBe(true);
      expect(state.doc.toString()).toBe(`前${symbol}后`);
    }
  });

  it("does not turn undo of a symbol replacement into another selection wrap", () => {
    let state = EditorState.create({ doc: "*", extensions: [history(), thoughtRailSelectionSafetyFilter] });
    state = state.update({ changes: { from: 0, to: 1, insert: "正文" }, selection: { anchor: 2 }, userEvent: "input.type" }).state;
    state = state.update({ selection: { anchor: 0, head: 2 } }).state;
    const dispatch = (transaction: Transaction) => { state = transaction.state; };
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe("*");
    expect(redoDepth(state)).toBe(1);
    expect(redo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe("正文");
  });

  it("does not interpret an external value as typed selection punctuation", () => {
    const state = EditorState.create({ doc: "正文", selection: { anchor: 0, head: 2 }, extensions: thoughtRailSelectionSafetyFilter });
    expect(state.update({ changes: { from: 0, to: 2, insert: "~" } }).state.doc.toString()).toBe("~");
  });

  it.each(["```说明\n第二行```\n普通正文", "```说明```\n普通正文", "前```甲```中```乙```后", "```未闭合\n**文字**"])("reserves comments without leaking code styles: %s", text => {
    const tree = thoughtRailMarkdownLanguage.language.parser.parse(text);
    expect(tree.toString()).not.toMatch(/FencedCode|InlineCode|StrongEmphasis/);
    expect(markdownWithoutComments(text).length).toBe(text.length);
    expect(markdownWithoutComments(text).split("\n").length).toBe(text.split("\n").length);
    expect(editorCommentRanges(text).length).toBeGreaterThan(0);
  });

  it("keeps Markdown after comments and normal inline code", () => {
    const text = "```**注释**``` **正文**\n`代码`";
    const tree = thoughtRailMarkdownLanguage.language.parser.parse(text);
    const strong: number[] = [];
    tree.iterate({ enter: node => { if (node.name === "StrongEmphasis") strong.push(node.from); } });
    expect(strong).toEqual([text.indexOf("**正文**")]);
    expect(tree.toString()).toContain("InlineCode");
  });

  it.each(["*", "**", "~~"] as const)("toggles a full logical line and undoes once: %s", marker => {
    let state = EditorState.create({ doc: "前\n当前行\n后", selection: { anchor: 3 }, extensions: history() });
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    expect(state.doc.toString()).toBe(`前\n${marker}当前行${marker}\n后`);
    expect(state.selection.main.empty).toBe(true);
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    expect(state.doc.toString()).toBe("前\n当前行\n后");
    expect(state.selection.main.head).toBe(3);
    undo({ state, dispatch: tr => { state = tr.state; } });
    expect(state.doc.toString()).toBe(`前\n${marker}当前行${marker}\n后`);
  });

  it("toggles italic independently of existing bold", () => {
    let state = EditorState.create({ doc: "**正文**", selection: { anchor: 3 } });
    state = buildToggleInlineMarkerTransaction(state, "*").state;
    expect(state.doc.toString()).toBe("***正文***");
    state = buildToggleInlineMarkerTransaction(state, "*").state;
    expect(state.doc.toString()).toBe("**正文**");
  });

  it.each(["*", "**", "~~"] as const)("toggles empty lines without accumulating markers: %s", marker => {
    let state = EditorState.create({ doc: "" });
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    expect(state.doc.toString()).toBe(marker.repeat(2));
    state = buildToggleInlineMarkerTransaction(state, marker).state;
    expect(state.doc.toString()).toBe("");
  });

  it.each([false, true])("moves selected logical lines as a block with reversible selection (reverse=%s)", reverse => {
    let state = EditorState.create({ doc: "前\n一行\n二行\n后", selection: reverse ? { anchor: 8, head: 2 } : { anchor: 2, head: 8 }, extensions: history() });
    const view = { get state() { return state; }, dispatch: (tr: Parameters<EditorState["update"]>[0]) => { state = state.update(tr).state; } } as unknown as EditorView;
    moveThoughtRailLineUp(view);
    expect(state.doc.toString()).toBe("一行\n二行\n前\n后");
    expect(state.sliceDoc(state.selection.main.from, state.selection.main.to)).toBe("一行\n二行\n");
    undo({ state, dispatch: tr => { state = tr.state; } });
    expect(state.doc.toString()).toBe("前\n一行\n二行\n后");
    moveThoughtRailLineDown(view);
    expect(state.doc.toString()).toBe("前\n后\n一行\n二行");
  });

  it("retains redo across editor remount, but discards it after new typing", () => {
    let state = EditorState.create({ doc: "原文", extensions: history() });
    state = state.update({ changes: { from: 2, insert: "续写" }, userEvent: "input.type" }).state;
    undo({ state, dispatch: tr => { state = tr.state; } });
    editorHistoryCache.set("maintenance-redo", captureEditorHistory(state));
    state = createEditorStateWithHistory("maintenance-redo", "原文", history());
    expect(redoDepth(state)).toBe(1);
    state = state.update({ changes: { from: 2, insert: "新分支" }, userEvent: "input.type" }).state;
    expect(redoDepth(state)).toBe(0);
  });

  it.each(["*", "_", "~", "(", "（"])("ordinary unselected typing never wraps a whole line: %s", symbol => {
    const state = EditorState.create({ doc: "正文", selection: { anchor: 1 }, extensions: thoughtRailSelectionSafetyFilter });
    expect(state.update({ changes: { from: 1, insert: symbol }, userEvent: "input.type" }).state.doc.toString()).toBe(`正${symbol}文`);
  });

  it("keeps first/last line boundaries and IME untouched", () => {
    let state = EditorState.create({ doc: "长行".repeat(100) + "\n", selection: { anchor: 25 }, extensions: history() });
    const view = { get state() { return state; }, composing: false, dispatch: (spec: Parameters<EditorState["update"]>[0]) => { state = state.update(spec).state; } } as unknown as EditorView;
    const original = state.doc.toString();
    moveThoughtRailLineUp(view); expect(state.doc.toString()).toBe(original); expect(state.selection.main.head).toBe(25);
    moveThoughtRailLineDown(view); expect(state.doc.toString()).toBe("\n" + "长行".repeat(100));
    moveThoughtRailLineDown(view); expect(state.doc.toString()).toBe("\n" + "长行".repeat(100));
    const composingView = { ...view, state, composing: true } as unknown as EditorView;
    expect(moveThoughtRailLineUp(composingView)).toBe(false);
  });
});
