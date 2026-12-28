import { insertBracket } from "@codemirror/autocomplete";
import { markdown } from "@codemirror/lang-markdown";
import { EditorState } from "@codemirror/state";
import { basicSetup } from "codemirror";
import { describe, expect, it } from "vitest";
import {
  buildInsertThoughtRailFootnoteTransaction,
  buildSelectionWrapChange,
  buildToggleThoughtRailCommentTransaction,
  buildToggleInlineMarkerTransaction,
  previousCursorFlashField,
  setPreviousCursorFlash,
  thoughtRailEmphasisRanges,
  thoughtRailHeadingLevel,
  thoughtRailInlineStyleRanges,
  thoughtRailEditorShortcutBindings,
  thoughtRailSelectionSafetyFilter,
  thoughtRailSymbolCompletion
} from "./editorExtensions";

const editorExtensions = [basicSetup, markdown(), thoughtRailSymbolCompletion];

describe("ThoughtRail editor shortcut bindings", () => {
  it("routes Ctrl+Y and Ctrl+Shift+Z through the exact same redo command", () => {
    const [primaryRedo, alternateRedo] = thoughtRailEditorShortcutBindings();
    expect(primaryRedo.key).toBe("Ctrl-y");
    expect(alternateRedo.key).toBe("Ctrl-Shift-z");
    expect(primaryRedo.run).toBe(alternateRedo.run);
  });
});

function typeBracket(state: EditorState, bracket: string): EditorState {
  const transaction = insertBracket(state, bracket);
  expect(transaction).not.toBeNull();
  return transaction!.state;
}

describe("ThoughtRail symbol completion", () => {
  it.each([
    ["(", "()"], ["[", "[]"], ["{", "{}"]
  ])("continues completing half-width %s", (opening, expected) => {
    const state = EditorState.create({ extensions: editorExtensions });
    expect(typeBracket(state, opening).doc.toString()).toBe(expected);
  });

  it("wraps a selection and keeps the selected text selected", () => {
    const state = EditorState.create({
      doc: "想法",
      selection: { anchor: 0, head: 2 },
      extensions: editorExtensions
    });
    const next = typeBracket(state, "(");
    expect(next.doc.toString()).toBe("(想法)");
    expect(next.sliceDoc(next.selection.main.from, next.selection.main.to)).toBe("想法");
  });

  it("moves across an existing closing symbol without duplicating it", () => {
    const empty = EditorState.create({ extensions: editorExtensions });
    const opened = typeBracket(empty, "(");
    const closed = typeBracket(opened, ")");
    expect(closed.doc.toString()).toBe("()");
    expect(closed.selection.main.head).toBe(2);
  });

  it.each(["'", "*", "_", "~", "`"]) (
    "repeatedly wraps an unchanged selection with %s without losing its text",
    (opening) => {
      let text = "直";
      let from = 0;
      let to = 1;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        const selected = text.slice(from, to);
        const change = buildSelectionWrapChange(selected, from, opening);
        expect(change).not.toBeNull();
        text = text.slice(0, change!.from) + change!.insert + text.slice(change!.to);
        from = change!.selectionFrom;
        to = change!.selectionTo;
        expect(text.slice(from, to)).toBe("直");
      }
      expect(text).toContain("直");
    }
  );

  it("leaves half-width double quotes as ordinary replacement input", () => {
    const state = EditorState.create({
      doc: "直",
      selection: { anchor: 0, head: 1 },
      extensions: thoughtRailSelectionSafetyFilter
    });
    const next = state.update({
      changes: { from: 0, to: 1, insert: "\"" },
      selection: { anchor: 1 },
      userEvent: "input.type.compose"
    }).state;
    expect(next.doc.toString()).toBe("\"");
    expect(next.selection.main.empty).toBe(true);
  });
});

describe("ThoughtRail lightweight Markdown", () => {
  it("toggles bold and italic without losing a CJK selection", () => {
    const selected = EditorState.create({
      doc: "中文",
      selection: { anchor: 0, head: 2 }
    });
    const bold = buildToggleInlineMarkerTransaction(selected, "**").state;
    expect(bold.doc.toString()).toBe("**中文**");
    expect(bold.sliceDoc(bold.selection.main.from, bold.selection.main.to)).toBe("中文");
    const unwrapped = buildToggleInlineMarkerTransaction(bold, "**").state;
    expect(unwrapped.doc.toString()).toBe("中文");
    const empty = EditorState.create({ doc: "日文", selection: { anchor: 2 } });
    const italic = buildToggleInlineMarkerTransaction(empty, "*").state;
    expect(italic.doc.toString()).toBe("*日文*");
    expect(italic.selection.main.head).toBe(3);
  });

  it.each([
    ["*中文斜体*"],
    ["*日本語の斜体*"]
  ])("styles both the CJK emphasis markers and content in %s", (source) => {
    const [range] = thoughtRailEmphasisRanges(source);
    expect(source.slice(range.from, range.to)).toBe(source);
  });

  it.each([
    ["**中文粗体**", "tr-strong"],
    ["_ひらめき_", "tr-underline"],
    ["__中文下划线__", "tr-underline"],
    ["~单波浪删除~", "tr-strike"],
    ["~~双波浪删除~~", "tr-strike"]
  ] as const)("styles the complete marker range for %s", (source, className) => {
    const range = thoughtRailInlineStyleRanges(source).find(
      (candidate) => candidate.className === className
    );
    expect(range).toBeDefined();
    expect(source.slice(range!.from, range!.to)).toBe(source);
  });

  it("does not use legacy hide markers as single-tilde strikethrough delimiters", () => {
    const source = "~{**甲**} 中间保留原样 ~{*乙*} 和 ~删除~";
    const strikes = thoughtRailInlineStyleRanges(source).filter(range => range.className === "tr-strike");
    expect(strikes.map(range => source.slice(range.from, range.to))).toEqual(["~删除~"]);
  });

  it.each([
    ["#标题", 1],
    ["##标题", 2],
    ["######タイトル", 6],
    ["#######不是标题", null],
    ["正文 #标题", null]
  ])("uses no-space heading level for %s", (source, expected) => {
    expect(thoughtRailHeadingLevel(source)).toBe(expected);
  });

});

describe("full-width symbols remain ordinary input", () => {
  it.each(["（", "【", "「", "『", "“", "‘"])("does not pair or rewrap %s", opening => {
    const state = EditorState.create({ doc: "前中文后", selection: { anchor: 1, head: 3 },
      extensions: [editorExtensions, thoughtRailSelectionSafetyFilter] });
    expect(insertBracket(state, opening)).toBeNull();
    expect(buildSelectionWrapChange("中文", 1, opening)).toBeNull();
    for (const userEvent of ["input.type", "input.type.compose"]) {
      const next = state.update({ changes: { from: 1, to: 3, insert: opening }, selection: { anchor: 2 }, userEvent }).state;
      expect(next.doc.toString()).toBe(`前${opening}后`);
    }
  });
});

describe("Ctrl+` comment toggling", () => {
  it("wraps and unwraps a selection while preserving the inner selection", () => {
    const original = EditorState.create({
      doc: "前注释文字后",
      selection: { anchor: 1, head: 5 }
    });
    const wrapped = buildToggleThoughtRailCommentTransaction(original).state;
    expect(wrapped.doc.toString()).toBe("前```注释文字```后");
    expect(wrapped.sliceDoc(wrapped.selection.main.from, wrapped.selection.main.to)).toBe(
      "注释文字"
    );

    const unwrapped = buildToggleThoughtRailCommentTransaction(wrapped).state;
    expect(unwrapped.doc.toString()).toBe("前注释文字后");
    expect(unwrapped.sliceDoc(unwrapped.selection.main.from, unwrapped.selection.main.to)).toBe(
      "注释文字"
    );
  });

  it("toggles only the current line when no text is selected", () => {
    const original = EditorState.create({ doc: "上一行\n当前行\n下一行", selection: { anchor: 6 } });
    const wrapped = buildToggleThoughtRailCommentTransaction(original).state;
    expect(wrapped.doc.toString()).toBe("上一行\n```当前行```\n下一行");

    const unwrapped = buildToggleThoughtRailCommentTransaction(wrapped).state;
    expect(unwrapped.doc.toString()).toBe("上一行\n当前行\n下一行");
  });
});

describe("Ctrl+Alt+F footnote insertion", () => {
  it("keeps selected prose and inserts the reference after it", () => {
    const original = EditorState.create({
      doc: "参考文字",
      selection: { anchor: 0, head: 2 }
    });
    const inserted = buildInsertThoughtRailFootnoteTransaction(original).state;

    expect(inserted.doc.toString()).toBe("参考[^1]文字\n\n[^1]: ");
    expect(inserted.selection.main.head).toBe(inserted.doc.length);
  });
});

describe("previous cursor location flash", () => {
  it("shows a marker without restoring the real editor selection", () => {
    const state = EditorState.create({ doc: "旧光标位置", extensions: previousCursorFlashField });
    const flashed = state.update({ effects: setPreviousCursorFlash.of(3) }).state;
    expect(flashed.selection.main.head).toBe(0);
    expect(flashed.field(previousCursorFlashField).size).toBe(1);

    const cleared = flashed.update({ effects: setPreviousCursorFlash.of(null) }).state;
    expect(cleared.selection.main.head).toBe(0);
    expect(cleared.field(previousCursorFlashField).size).toBe(0);
  });
});
