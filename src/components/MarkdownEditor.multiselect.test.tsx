// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { insertCompletionText } from "@codemirror/autocomplete";
import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";
import type { ImageAsset } from "../types";
import { toggleThoughtRailBold } from "../editorExtensions";
import { captureSearchSelection, selectionSearchState } from "../selectionSearch";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  // jsdom has no layout. CodeMirror only asks whether a press is inside the DOM selection.
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
});
afterEach(async () => {
  await act(async () => root?.unmount()); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const SOURCE = "甲甲甲 乙乙乙 丙丙丙 丁丁丁";
async function mount(value = SOURCE) {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  let body = value;
  await act(async () => root.render(<MarkdownEditor value={value} onChange={next => { body = next; }}
    documentId="multi" ariaLabel="正文" />));
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  // Positions stand in for coordinates: clientX is the document offset.
  vi.spyOn(view, "posAtCoords").mockImplementation((coords: { x: number }) => coords.x);
  // A focused editor owns a DOM selection, as when the author works in it.
  await act(async () => view.focus());
  return { view, body: () => body };
}
const ranges = (view: EditorView) => view.state.selection.ranges.map(range => [range.from, range.to]);
const select = (view: EditorView, ...pairs: [number, number][]) => act(async () => view.dispatch({
  selection: EditorSelection.create(pairs.map(([from, to]) => EditorSelection.range(from, to)), pairs.length - 1)
}));
const mouse = (type: string, target: EventTarget, x: number, init: MouseEventInit = {}) => act(async () => {
  target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 1, button: 0,
    buttons: type === "mouseup" ? 0 : 1, detail: 1, ...init }));
});
function clipboardEvent(type: string, text = "") {
  const data = new Map<string, string>([["text/plain", text]]);
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: {
    files: [], items: [], types: ["text/plain"], getData: (kind: string) => data.get(kind) ?? "",
    setData: (kind: string, value: string) => data.set(kind, value), clearData: () => data.clear()
  } });
  return { event, data };
}

it("appends a passage with Ctrl+drag and keeps the earlier passages visible while pressing", async () => {
  const { view } = await mount();
  await select(view, [0, 3]);
  await mouse("mousedown", view.contentDOM, 8, { ctrlKey: true });
  expect(ranges(view)).toEqual([[0, 3]]);
  await mouse("mousemove", document, 11, { ctrlKey: true });
  await mouse("mouseup", document, 11, { ctrlKey: true });
  expect(ranges(view)).toEqual([[0, 3], [8, 11]]);
  expect(view.state.selection.main).toMatchObject({ from: 8, to: 11 });
  await mouse("mousedown", view.contentDOM, 15, { ctrlKey: true });
  await mouse("mousemove", document, 12, { ctrlKey: true });
  await mouse("mouseup", document, 12, { ctrlKey: true });
  expect(ranges(view)).toEqual([[0, 3], [8, 11], [12, 15]]);
  expect(view.state.selection.main).toMatchObject({ anchor: 15, head: 12 });
  // Only the main passage shows a caret, also when focused (real drawing is checked in Edge).
  const styles = [...document.querySelectorAll("style")].map(style => style.textContent).join("\n");
  expect(styles).toMatch(/\.cm-focused\s*>\s*\.cm-scroller\s*>\s*\.cm-cursorLayer\s+\.cm-cursor-secondary\s*\{\s*display:\s*none/);
});

it("treats a Ctrl click without dragging as an ordinary click with one caret", async () => {
  const { view } = await mount();
  await select(view, [0, 3], [8, 11]);
  await mouse("mousedown", view.contentDOM, 14, { ctrlKey: true });
  expect(ranges(view)).toEqual([[0, 3], [8, 11]]);
  await mouse("mouseup", document, 14, { ctrlKey: true });
  expect(ranges(view)).toEqual([[14, 14]]);
  // Inside an existing passage, and from a single caret, the result is the same single caret.
  await select(view, [0, 3], [8, 11]);
  await mouse("mousedown", view.contentDOM, 9, { ctrlKey: true });
  await mouse("mouseup", document, 9, { ctrlKey: true });
  expect(ranges(view)).toEqual([[9, 9]]);
  await mouse("mousedown", view.contentDOM, 2, { ctrlKey: true });
  expect(ranges(view)).toEqual([[2, 2]]);
  await mouse("mouseup", document, 2, { ctrlKey: true });
  expect(ranges(view)).toEqual([[2, 2]]);
  // Dragging back to the start point is still a click.
  await select(view, [0, 3]);
  await mouse("mousedown", view.contentDOM, 8, { ctrlKey: true });
  await mouse("mousemove", document, 10, { ctrlKey: true });
  await mouse("mousemove", document, 8, { ctrlKey: true });
  await mouse("mouseup", document, 8, { ctrlKey: true });
  expect(ranges(view)).toEqual([[8, 8]]);
});

it("never keeps a caret beside another range, whatever produced it", async () => {
  const { view } = await mount();
  await act(async () => view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(9)], 1) }));
  expect(ranges(view)).toEqual([[9, 9]]);
  await act(async () => view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.range(4, 7)], 1) }));
  expect(ranges(view)).toEqual([[4, 7]]);
  await act(async () => view.dispatch({ selection: EditorSelection.create([EditorSelection.range(0, 2), EditorSelection.cursor(9)], 1) }));
  expect(ranges(view)).toEqual([[9, 9]]);
  // Moving every passage collapses each of them; only the main caret remains.
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); });
  expect(ranges(view)).toEqual([[11, 11]]);
});

it("copies every passage in document order and cuts them all, leaving one caret", async () => {
  const { view, body } = await mount();
  view.focus();
  await select(view, [12, 15], [0, 3], [8, 11]);
  const copy = clipboardEvent("copy");
  await act(async () => { view.contentDOM.dispatchEvent(copy.event); });
  expect(copy.data.get("text/plain")).toBe("甲甲甲\n丙丙丙\n丁丁丁");
  const cut = clipboardEvent("cut");
  await act(async () => { view.contentDOM.dispatchEvent(cut.event); });
  expect(cut.data.get("text/plain")).toBe("甲甲甲\n丙丙丙\n丁丁丁");
  expect(body()).toBe(" 乙乙乙  ");
  expect(view.state.selection.ranges).toHaveLength(1);
  await act(async () => { undo(view); });
  expect(body()).toBe(SOURCE);
});

it("deletes and formats every passage", async () => {
  const { view, body } = await mount();
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true })); });
  expect(body()).toBe(" 乙乙乙  丁丁丁");
  expect(ranges(view)).toEqual([[5, 5]]);
  await act(async () => { undo(view); });
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Delete", bubbles: true, cancelable: true })); });
  expect(body()).toBe(" 乙乙乙  丁丁丁");
  await act(async () => { undo(view); });
  await select(view, [0, 3], [8, 11]);
  await act(async () => { toggleThoughtRailBold(view); });
  expect(body()).toBe("**甲甲甲** 乙乙乙 **丙丙丙** 丁丁丁");
  expect(ranges(view)).toEqual([[2, 5], [14, 17]]);
  await act(async () => { view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "b", ctrlKey: true, bubbles: true, cancelable: true })); });
  expect(body()).toBe(SOURCE);
});

it("types, composes and completes only in the main passage and drops the others", async () => {
  const { view, body } = await mount();
  const reset = async () => {
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: SOURCE } }));
    await select(view, [0, 3], [8, 11]);
  };
  await reset();
  await act(async () => view.dispatch(view.state.replaceSelection("新"), { userEvent: "input.type" }));
  expect(body()).toBe("甲甲甲 乙乙乙 新 丁丁丁");
  expect(ranges(view)).toEqual([[9, 9]]);
  await reset();
  await act(async () => view.dispatch(view.state.replaceSelection("ni"), { userEvent: "input.type.compose.start" }));
  expect(body()).toBe("甲甲甲 乙乙乙 ni 丁丁丁");
  expect(ranges(view)).toEqual([[10, 10]]);
  await reset();
  await act(async () => view.dispatch({ ...insertCompletionText(view.state, "完成", 8, 11), userEvent: "input.complete" }));
  expect(body()).toBe("甲甲甲 乙乙乙 完成 丁丁丁");
  // Search replacement and format commands are not text input and stay per passage.
  await reset();
  await act(async () => view.dispatch(view.state.replaceSelection("替"), { userEvent: "input.replace" }));
  expect(body()).toBe("替 乙乙乙 替 丁丁丁");
});

it("restores the selection when compositionend precedes CodeMirror's final DOM flush", async () => {
  const { view, body } = await mount("甲原文乙");
  await select(view, [3, 1]);
  await act(async () => {
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    view.dispatch(view.state.replaceSelection("n"), { userEvent: "input.type.compose.start" });
    const { node, offset } = view.domAtPos(1);
    (node as Text).deleteData(offset, 1);
    view.contentDOM.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  });
  expect(body()).toBe("甲原文乙");
  expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 1 });
});

it("collapses to the main passage before keyboard, IME, paste and drop input reaches the editor", async () => {
  const { view, body } = await mount();
  const events: [string, () => Event][] = [
    ["beforeinput", () => new InputEvent("beforeinput", { inputType: "insertText", data: "x", bubbles: true, cancelable: true })],
    ["ime keydown", () => new KeyboardEvent("keydown", { key: "Process", keyCode: 229, bubbles: true, cancelable: true })],
    ["compositionstart", () => new CompositionEvent("compositionstart", { bubbles: true })]
  ];
  for (const [, create] of events) {
    await select(view, [0, 3], [8, 11]);
    await act(async () => { view.contentDOM.dispatchEvent(create()); });
    expect(ranges(view)).toEqual([[8, 11]]);
  }
  // Deleting is not text input, so it keeps every passage for the delete command.
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true })); });
  expect(ranges(view)).toEqual([[0, 3], [8, 11]]);
  // A paste whose line count equals the passage count still goes to the main passage only.
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(clipboardEvent("paste", "一\n二").event); });
  expect(body()).toBe("甲甲甲 乙乙乙 一\n二 丁丁丁");
  expect(ranges(view)).toEqual([[11, 11]]);
  await act(async () => { undo(view); });
  await select(view, [0, 3], [8, 11]);
  await act(async () => { view.contentDOM.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  // Enter replaces the main passage; CodeMirror trims the indentation after the break.
  expect(body()).toBe("甲甲甲 乙乙乙 \n丁丁丁");
});

it("uses the main passage for selection search scope", async () => {
  const { view } = await mount();
  await select(view, [0, 3], [8, 11]);
  await act(async () => view.dispatch({ effects: captureSearchSelection.of(null) }));
  expect(view.state.field(selectionSearchState).range).toEqual({ from: 8, to: 11 });
});

it("replaces the main passage with pasted images once they import, keeping the text when the import fails", async () => {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  let body = SOURCE, importing!: { resolve: () => void; reject: (error: Error) => void };
  const onImportImage = vi.fn(() => new Promise<ImageAsset>((resolve, reject) => {
    importing = { resolve: () => resolve({ id: "11111111-1111-4111-8111-111111111111" } as ImageAsset), reject };
  }));
  await act(async () => root.render(<MarkdownEditor value={SOURCE} onChange={next => { body = next; }}
    documentId="paste-image" ariaLabel="正文" onImportImage={onImportImage} />));
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  const pasteImage = () => {
    const file = new File(["png"], "截图.png", { type: "image/png" });
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files: [file], items: [], types: ["Files"], getData: () => "" } });
    view.contentDOM.dispatchEvent(event);
  };
  await select(view, [0, 3], [8, 11]);
  await act(async () => pasteImage());
  // The other passage is let go at once; the selected text stays until the image arrives.
  expect(ranges(view)).toEqual([[8, 11]]);
  expect(body).toBe(SOURCE);
  await act(async () => { view.dispatch({ changes: { from: 8, insert: "前" } }); });
  await act(async () => importing.resolve());
  await vi.waitFor(() => expect(body).toBe("甲甲甲 乙乙乙 前\n![截图](thoughtrail-asset://11111111-1111-4111-8111-111111111111)\n 丁丁丁"));
  await act(async () => { undo(view); });
  expect(body).toBe("甲甲甲 乙乙乙 前丙丙丙 丁丁丁");
  await select(view, [9, 12]);
  await act(async () => pasteImage());
  await act(async () => importing.reject(new Error("磁盘已满")));
  await vi.waitFor(() => expect(host.querySelector(".tr-image-import-status.is-error")?.textContent).toContain("磁盘已满"));
  expect(body).toBe("甲甲甲 乙乙乙 前丙丙丙 丁丁丁");
});
