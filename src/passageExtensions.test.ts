// @vitest-environment jsdom
import { defaultKeymap, history, historyKeymap, isolateHistory, undo } from "@codemirror/commands";
import { getSearchQuery, search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorSelection, EditorState, Transaction } from "@codemirror/state";
import { EditorView, keymap, runScopeHandlers } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { thoughtRailEditorShortcutKeymap } from "./editorExtensions";
import { DEFAULT_SHORTCUT_PREFERENCES } from "./utils/shortcutPreferences";
import { dispatchBesidePassages, PASSAGE_ACTION, PASSAGE_STEP, passageExtensions, passagesField, placePassage } from "./passageExtensions";
import { selectionSearchExtension } from "./selectionSearch";
import { insertDetails } from "./detailsExtensions";
import { applyLinePrefix } from "./linePrefixExtensions";
import { collapseSide, expandSide, extentOf, passagesOf, rememberPassages, restoreRanges, visibleBody, withoutRanges, type Passage } from "./services/passages";

let made = 0;
const views: EditorView[] = [];
afterEach(() => { for (const view of views.splice(0)) view.destroy(); });

/** 〔 〕 enclose what is hidden, ⟦ ⟧ the passage in it, | is the caret or, twice, the selection. */
function editor(source: string, id = `doc-${++made}`) {
  const marks = { "〔": [] as number[], "〕": [] as number[], "⟦": [] as number[], "⟧": [] as number[], "|": [] as number[] };
  let doc = "";
  for (const char of source) if (char in marks) marks[char as keyof typeof marks].push(doc.length); else doc += char;
  const passages: Passage[] = marks["⟦"].map((from, index) => ({ id: `p${index + 1}`, sideId: "side", from, to: marks["⟧"][index],
    lead: from - (marks["〔"][index] ?? from), tail: (marks["〕"][index] ?? marks["⟧"][index]) - marks["⟧"][index] }));
  rememberPassages(id, doc, passages);
  const [anchor = 0, head = anchor] = marks["|"];
  const view = new EditorView({ parent: document.body, dispatchTransactions: dispatchBesidePassages, state: EditorState.create({ doc,
    selection: { anchor, head }, extensions: [history(), keymap.of([...defaultKeymap, ...historyKeymap]), passageExtensions(id), search(), selectionSearchExtension,
      thoughtRailEditorShortcutKeymap(DEFAULT_SHORTCUT_PREFERENCES)] }) });
  views.push(view);
  return { view, id };
}
function show(view: EditorView) {
  const text = view.state.doc.toString(), marks: [number, string][] = [];
  for (const passage of view.state.field(passagesField)) {
    const extent = extentOf(passage);
    marks.push([extent.from, "〔"], [passage.from, "⟦"], [passage.to, "⟧"], [extent.to, "〕"]);
  }
  let shown = "", at = 0;
  for (const [position, mark] of marks) { shown += text.slice(at, position) + mark; at = position; }
  return shown + text.slice(at);
}
const read = (view: EditorView) => withoutRanges(view.state.doc.toString(), view.state.field(passagesField).map(extentOf));
const press = (view: EditorView, key: string, init: KeyboardEventInit = {}) =>
  runScopeHandlers(view, new KeyboardEvent("keydown", { key, ...init }), "editor");
const type = (view: EditorView, text: string) => view.dispatch(view.state.replaceSelection(text), { userEvent: "input.type" });
const LINES = "甲甲\n〔⟦乙乙⟧\n〕丙丙";

it("changes only the text that can be seen", () => {
  for (const [source, act, expected] of [
    ["甲|甲\n〔⟦乙乙⟧\n〕丙|丙", (view: EditorView) => type(view, "新"), "甲新〔⟦乙乙⟧\n〕丙"],
    ["|甲甲\n〔⟦乙乙⟧\n〕丙丙|", (view: EditorView) => type(view, ""), "〔⟦乙乙⟧\n〕"],
    ["甲甲|〔⟦乙乙⟧〕丙|丙", (view: EditorView) => type(view, "新"), "甲甲新〔⟦乙乙⟧〕丙"],
    // Beside the gap, the caret stands with the words it belongs to.
    ["甲甲\n〔⟦乙乙⟧\n〕|丙丙", (view: EditorView) => type(view, "新"), "甲甲\n〔⟦乙乙⟧\n〕新丙丙"],
    ["甲甲\n〔⟦乙乙⟧\n〕|丙丙", (view: EditorView) => press(view, "Backspace"), "甲甲〔⟦乙乙⟧\n〕丙丙"],
    ["甲甲〔⟦乙乙⟧〕丙|丙", (view: EditorView) => { press(view, "ArrowLeft"); press(view, "Delete"); press(view, "Backspace"); }, "甲〔⟦乙乙⟧〕丙"],
    ["甲|甲〔⟦乙乙⟧〕丙丙", (view: EditorView) => { press(view, "ArrowRight"); press(view, "Delete"); }, "甲甲〔⟦乙乙⟧〕丙"]
  ] as const) {
    const { view, id } = editor(source);
    act(view);
    expect(show(view)).toBe(expected);
    expect(visibleBody({ id, body: view.state.doc.toString() })).toBe(read(view));
  }
});

it("stays where it is when the browser reports the other side of a gap", () => {
  const { view } = editor("甲甲\n\n〔⟦乙乙⟧\n〕|丙丙");
  // CodeMirror reads this from the page after an input method closes.
  view.dispatch({ selection: { anchor: 4 }, userEvent: "select" });
  type(view, "你");
  expect(show(view)).toBe("甲甲\n\n〔⟦乙乙⟧\n〕你丙丙");
  press(view, "ArrowLeft", { ctrlKey: true });
  press(view, "ArrowLeft", { ctrlKey: true });
  type(view, "字");
  expect(show(view)).toBe("甲甲\n字\n〔⟦乙乙⟧\n〕你丙丙");
});

it("moves and copies lines past hidden ones without repeating their text", () => {
  const { view } = editor(LINES);
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  press(view, "ArrowUp", { altKey: true });
  expect(show(view)).toBe("〔⟦乙乙⟧\n〕丙丙\n甲甲");
  press(view, "ArrowDown", { altKey: true, shiftKey: true });
  expect(read(view)).toBe("丙丙\n丙丙\n甲甲");
  expect(view.state.doc.toString().match(/乙乙/g)).toHaveLength(1);
  // At the first line that shows, there is nothing to move past.
  const top = editor("〔⟦乙乙⟧\n〕|丙丙").view;
  press(top, "ArrowUp", { altKey: true });
  expect(show(top)).toBe("〔⟦乙乙⟧\n〕丙丙");
});

it("formats across a passage in place and numbers only the lines that show", () => {
  const { view } = editor("|甲甲\n〔⟦乙乙⟧\n〕丙丙|");
  press(view, "b", { ctrlKey: true });
  expect(show(view)).toBe("/**甲甲\n〔⟦乙乙⟧\n〕丙丙**/");
  press(view, "b", { ctrlKey: true });
  expect(show(view)).toBe("甲甲\n〔⟦乙乙⟧\n〕丙丙");
  insertDetails(view);
  expect(show(view)).toBe(":::fold\n甲甲\n〔⟦乙乙⟧\n〕丙丙\n:::");
  undo(view);
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  const numbered = { id: "n", name: "编号", template: "{n}. ", start: 1, shortcut: "" };
  applyLinePrefix(numbered, [numbered])(view);
  expect(show(view)).toBe("1. 甲甲\n〔⟦乙乙⟧\n〕2. 丙丙");
  press(view, "]", { ctrlKey: true });
  expect(read(view)).toBe("  1. 甲甲\n  2. 丙丙");

  // In the side draft, marks around everything are the writer's; no passage is given back or repeated.
  const bold = (target: EditorView) => press(target, "b", { ctrlKey: true });
  for (const [source, act, expected] of [
    ["|⟦乙乙⟧\n自己|", bold, "/**〔⟦乙乙⟧〕\n自己**/"],
    ["|自己\n⟦乙乙⟧|", bold, "/**自己\n〔⟦乙乙⟧〕**/"],
    ["|⟦乙乙⟧\n⟦丙丙⟧|", insertDetails, ":::fold\n〔⟦乙乙⟧〕\n〔⟦丙丙⟧〕\n:::"],
    // Around one passage alone they are an edit of it; half in and half out they are neither.
    ["|⟦乙乙⟧|\n自己", bold, "〔⟦**乙乙**⟧〕\n自己"],
    ["⟦乙|乙⟧\n自己|", bold, "〔⟦乙乙⟧〕\n自己"]
  ] as const) {
    const { view: side } = editor(source, `side:${source}`), before = show(side);
    act(side);
    expect(show(side)).toBe(expected);
    if (!expected.startsWith("/**")) continue;
    undo(side);
    expect(show(side)).toBe(before);
    press(side, "y", { ctrlKey: true });
    expect(show(side)).toBe(expected);
    bold(side);
    expect(show(side)).toBe(before);
  }
  // Pasted text that repeats the selection is no pair of marks and always arrives.
  const { view: pasted } = editor("⟦乙|乙⟧\n自己|", "side:paste");
  pasted.dispatch(pasted.state.replaceSelection("新乙\n自己后"), { userEvent: "input.paste" });
  expect(show(pasted)).toBe("〔⟦乙新乙⟧〕\n自己后");
});

it("leaves no mark behind when a formatted side draft is cleared or written over", () => {
  for (const [source, text, expected] of [
    ["|/**⟦乙乙⟧\n自己**/|", "", "〔⟦乙乙⟧〕\n"], ["|/**自己\n⟦乙乙⟧**/|", "", "\n〔⟦乙乙⟧〕"],
    ["/**自己\n|⟦乙乙⟧**/|", "新", "/**自己\n〔⟦乙乙⟧〕新"]
  ] as const) {
    const { view } = editor(source, `side:${source}`);
    type(view, text);
    expect(show(view)).toBe(expected);
  }
});

it("moves lines within a passage of a side draft but never across its edge", () => {
  const move = (source: string, key: string) => {
    const { view } = editor(source, `side:${source}`);
    press(view, key, { altKey: true });
    return show(view);
  };
  expect(move("⟦乙一\n|乙二⟧\n自己", "ArrowUp")).toBe("〔⟦乙二\n乙一⟧〕\n自己");
  for (const [source, key] of [["⟦乙一\n|乙二⟧\n自己", "ArrowDown"], ["自己\n⟦|乙一\n乙二⟧", "ArrowUp"],
    ["⟦乙一\n乙二⟧\n|自己", "ArrowUp"], ["⟦乙乙⟧\n|自己", "ArrowUp"],
    ["⟦乙一\n乙二|⟧\n自己|\n末行", "ArrowDown"]] as const)
    expect(move(source, key)).toBe(source.replaceAll("|", "").replace("⟦", "〔⟦").replace("⟧", "⟧〕"));
});

it("takes a passage along when the text around it is cut and pasted elsewhere in the draft", () => {
  const { view } = editor("|甲甲\n〔⟦乙乙⟧\n〕丙丙\n|丁丁\n");
  let cut = "";
  for (const filter of view.state.facet(EditorView.clipboardOutputFilter)) cut = filter("甲甲\n乙乙\n丙丙\n", view.state);
  expect(cut).toBe("甲甲\n丙丙\n");
  view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut" });
  expect(show(view)).toBe("〔⟦乙乙⟧\n〕丁丁\n");
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.dispatch(view.state.replaceSelection(cut), { userEvent: "input.paste" });
  expect(show(view)).toBe("丁丁\n甲甲\n〔⟦乙乙⟧\n〕丙丙\n");
  undo(view);
  expect(show(view)).toBe("〔⟦乙乙⟧\n〕丁丁\n");
  // Pasted again it is ordinary text.
  view.dispatch({ selection: { anchor: view.state.doc.length } });
  view.dispatch(view.state.replaceSelection("别的"), { userEvent: "input.paste" });
  expect(show(view)).toBe("〔⟦乙乙⟧\n〕丁丁\n别的");
});

it("undoes hiding as its own step, and never an edit inside a hidden passage", () => {
  const steps = vi.fn(), listen = (event: Event) => steps((event as CustomEvent).detail);
  window.addEventListener(PASSAGE_STEP, listen);
  const { view, id } = editor("甲甲\n|丙丙");
  view.dispatch(view.state.replaceSelection("乙乙\n"), { userEvent: "input.type" });
  const passage: Passage = { id: "new", sideId: "side", from: 3, to: 5, lead: 0, tail: 1 };
  view.dispatch({ effects: placePassage.of(passage), annotations: isolateHistory.of("full") });
  expect(read(view)).toBe("甲甲\n丙丙");
  undo(view);
  expect(show(view)).toBe("甲甲\n乙乙\n丙丙");
  expect(steps).toHaveBeenLastCalledWith({ documentId: id, released: ["new"], hidden: [] });
  press(view, "y", { ctrlKey: true });
  expect(steps).toHaveBeenLastCalledWith({ documentId: id, released: [], hidden: [passage] });
  undo(view); undo(view);
  expect(view.state.doc.toString()).toBe("甲甲\n丙丙");

  // Hidden elsewhere: the first undo only shows the passage, the next one edits it.
  const other = editor("甲甲\n|丙丙").view;
  other.dispatch(other.state.replaceSelection("乙乙\n"), { userEvent: "input.type" });
  other.dispatch({ effects: placePassage.of(passage), annotations: Transaction.addToHistory.of(false) });
  const before = other.state.doc.toString();
  undo(other);
  expect(show(other)).toBe(before);
  undo(other);
  expect(show(other)).toBe("甲甲\n丙丙");
  window.removeEventListener(PASSAGE_STEP, listen);
});

it("neither finds nor replaces hidden text", () => {
  const { view } = editor("乙乙 甲\n〔⟦乙乙⟧\n〕乙乙");
  view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "乙乙", replace: "丁" })) });
  const found: number[] = [], cursor = getSearchQuery(view.state).getCursor(view.state);
  for (let next = cursor.next(); !next.done; next = cursor.next()) found.push(next.value.from);
  expect(found).toEqual([0, 8]);
});

it("keeps passages apart in a side draft and gives one back when it is removed whole", async () => {
  const actions = vi.fn(), listen = (event: Event) => actions((event as CustomEvent).detail);
  window.addEventListener(PASSAGE_ACTION, listen);
  const { view, id } = editor("⟦乙乙⟧\n\n⟦丙丙⟧\n自己写的", "side:a");
  // The line between two passages is there to write on.
  view.dispatch({ selection: { anchor: 3 } });
  type(view, "想法");
  expect(view.state.doc.toString()).toBe("乙乙\n想法\n丙丙\n自己写的");
  view.dispatch({ selection: { anchor: 2 } });
  type(view, "改");
  press(view, "Delete");
  expect(show(view)).toBe("〔⟦乙乙改⟧〕\n想法\n〔⟦丙丙⟧〕\n自己写的");
  view.dispatch({ selection: { anchor: 8, head: 12 } });
  type(view, "");
  expect(show(view)).toBe("〔⟦乙乙改⟧〕\n想法\n〔⟦丙⟧〕\n写的");
  view.dispatch({ selection: EditorSelection.range(3, 9) });
  type(view, "");
  expect(view.state.doc.toString()).toBe("乙乙改\n\n丙\n写的");
  await Promise.resolve();
  expect(actions).toHaveBeenLastCalledWith({ documentId: id, action: "release", ids: ["p2"] });
  // Where the manuscript is behind, the empty place is left alone and nothing is asked for.
  const behind = editor("自己\n\n写的", "side:behind").view;
  behind.dispatch({ effects: placePassage.of({ id: "unknown", sideId: "", from: 3, to: 3, lead: 0, tail: 0 }) });
  actions.mockClear();
  behind.dispatch({ selection: { anchor: 0, head: 5 } });
  type(behind, "");
  await Promise.resolve();
  expect([behind.state.field(passagesField).length, actions.mock.calls.length]).toEqual([1, 0]);
  // Without a line below it, new words still are not taken for a part of the passage.
  const tight = editor("⟦乙乙⟧\n|⟦丙丙⟧|", "side:tight").view;
  tight.dispatch({ selection: { anchor: 0, head: 5 } });
  type(tight, "新");
  expect(show(tight)).toBe("〔⟦乙乙⟧〕\n〔⟦丙丙⟧〕新");
  view.dispatch({ selection: { anchor: 3 } });
  press(view, "Enter");
  type(view, "接着写");
  expect(show(view)).toBe("〔⟦乙乙改⟧〕\n接着写\n〔⟦丙⟧〕\n写的");
  // Written over everything, new words are the writer's own and not an edit of a passage.
  view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
  type(view, "重写");
  expect(show(view)).toBe("〔⟦乙乙改⟧〕\n重写\n〔⟦丙⟧〕\n");
  window.removeEventListener(PASSAGE_ACTION, listen);
});

it("shows one text in both places and stores only where it stands", () => {
  const first = "00000000-0000-4000-8000-000000000001", second = "00000000-0000-4000-8000-000000000002";
  const body = "甲\n乙🚆\n丙";
  rememberPassages("owner", body, [{ id: first, sideId: "s", from: 2, to: 5, lead: 0, tail: 1 }], 5);
  const raw = `前言\n\n[[tr-excerpt:${first}]]\n\n[[tr-excerpt:${second}]]\n`;
  const { text, passages } = expandSide("s", raw, { id: "owner", body });
  // The manuscript has not caught up with the second passage yet: its place is kept.
  expect(text).toBe("前言\n\n乙🚆\n\n\n");
  expect(collapseSide(text, passages)).toBe(raw);
  // A slow answer about the same text does not bring back what a later one ended.
  rememberPassages("owner", body, [], 7);
  rememberPassages("owner", body, [{ id: first, sideId: "s", from: 2, to: 5, lead: 0, tail: 1 }], 6);
  expect(passagesOf("owner", body)).toEqual([]);
  // Writing that comes back to an earlier text does not bring back a passage given back since.
  const kept: Passage = { id: second, sideId: "s", from: 0, to: 1, lead: 0, tail: 1 };
  rememberPassages("owner", "丁\n戊", [kept]);
  rememberPassages("owner", "丁\n戊己", []);
  expect(passagesOf("owner", "丁\n戊")).toEqual([]);
});

it("puts what a model never saw back between the same sentences", () => {
  const original = "第一段写得很长。\n收起的\n第二段有错字。\n也收起\n第三段。";
  const ranges = ["收起的\n", "也收起\n"].map(text => ({ from: original.indexOf(text), to: original.indexOf(text) + text.length }));
  expect(restoreRanges(original, ranges, "第一段很长。\n第二段没有错字。\n第三段。新的结尾。"))
    .toBe("第一段很长。\n收起的\n第二段没有错字。\n也收起\n第三段。新的结尾。");
  const inline = "甲句。收起的丙句。";
  expect(restoreRanges(inline, [{ from: 3, to: 6 }], "甲句！丙句。")).toBe("甲句！收起的丙句。");
  // A side draft is sent with the empty lines its passages leave, which a model trims and joins.
  const side = "收起的\n\n自己写的。\n\n也收起\n\n再写一句。";
  const apart = ["收起的", "也收起"].map(text => ({ from: side.indexOf(text), to: side.indexOf(text) + text.length }));
  expect(restoreRanges(side, apart, "自己写好的。\n\n再写一句。")).toBe("收起的\n\n自己写好的。\n\n也收起\n\n再写一句。");
});
