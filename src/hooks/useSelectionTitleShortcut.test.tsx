// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSelectionTitleShortcut } from "./useSelectionTitleShortcut";
import { addSelectionToTitle } from "../utils/selectionTitle";
import { thoughtRailSelectionPolicy } from "../editorSelectionPolicy";

let root: Root;
const views: EditorView[] = [];
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
});
afterEach(async () => {
  views.splice(0).forEach(view => view.destroy());
  await act(async () => root?.unmount()); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function mount() {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const onSave = vi.fn<(id: string, title: string) => Promise<void>>().mockResolvedValue();
  const onError = vi.fn();
  const onEdit = vi.fn<(_view: EditorView, _id: string, _title?: string) => boolean>(() => true);
  let activeId: string | undefined;
  let busy = false;
  function Probe() {
    useSelectionTitleShortcut({ shortcut: "F2", addShortcut: "Ctrl+Shift+F2", activeId, blocked: () => busy, onSave, onError, onEdit });
    return null;
  }
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  const makeEditor = (id: string, text = "前文 选区标题 后文") => {
    const parent = document.createElement("div"); document.body.append(parent);
    const view = new EditorView({ parent, state: EditorState.create({ doc: text,
      selection: { anchor: Math.min(3, text.length), head: Math.min(7, text.length) },
      extensions: EditorView.editorAttributes.of({ "data-editor-document-id": id }) }) });
    views.push(view); return view;
  };
  const press = async (target: HTMLElement, extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key: "F2", code: "F2", bubbles: true, cancelable: true, ...extra });
    await act(async () => { target.dispatchEvent(event); }); return event;
  };
  const activate = async (id: string) => {
    activeId = id;
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  };
  return { makeEditor, press, onSave, onError, onEdit, activate, block: () => { busy = true; } };
}

it("saves the focused card's selection once, preserving both editor texts and selections", async () => {
  const p = await mount(); const a = p.makeEditor("a"), b = p.makeEditor("b", "正文 新的标题 内容");
  b.focus(); const selection = b.state.selection.toJSON();
  expect((await p.press(b.contentDOM)).defaultPrevented).toBe(true);
  expect(p.onSave.mock.calls).toEqual([["b", "新的标题"]]);
  expect(a.state.doc.toString()).toBe("前文 选区标题 后文");
  expect(b.state.doc.toString()).toBe("正文 新的标题 内容");
  expect(b.state.selection.toJSON()).toEqual(selection); expect(b.hasFocus).toBe(true);
});

it("ignores stale, empty and non-body selection, IME, modal and in-flight transitions", async () => {
  const p = await mount(); const a = p.makeEditor("a"), b = p.makeEditor("b"); b.focus();
  expect((await p.press(a.contentDOM)).defaultPrevented).toBe(false);
  await p.press(b.contentDOM, { isComposing: true }); await p.press(b.contentDOM, { repeat: true });
  const modal = document.createElement("div"); modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true"); document.body.append(modal);
  await p.press(b.contentDOM); modal.remove();
  b.dispatch({ selection: { anchor: 3 } });
  expect((await p.press(b.contentDOM)).defaultPrevented).toBe(false);
  const input = document.createElement("input"); document.body.append(input); input.focus();
  await p.press(input); b.focus(); b.dispatch({ selection: { anchor: 3, head: 7 } });
  p.block(); await p.press(b.contentDOM); expect(p.onSave).not.toHaveBeenCalled();
});

it("normalizes hard breaks, previews overlength text for editing, and keeps selection after a failed save", async () => {
  const p = await mount();
  for (const text of ["    ", "多段\n标题", "字".repeat(41)]) {
    const view = p.makeEditor(text, text); view.dispatch({ selection: { anchor: 0, head: text.length } }); view.focus();
    await p.press(view.contentDOM); expect(view.state.doc.toString()).toBe(text);
  }
  expect(p.onSave.mock.calls).toEqual([["多段\n标题", "多段 标题"]]);
  expect(p.onEdit.mock.calls.map(([, id, candidate]) => [id, candidate])).toEqual([["字".repeat(41), "字".repeat(41)]]);
  expect(p.onError).toHaveBeenCalledTimes(1);
  const view = p.makeEditor("failed"); view.focus();
  p.onSave.mockRejectedValueOnce(new Error("正文保存冲突"));
  await p.press(view.contentDOM);
  expect(p.onError).toHaveBeenLastCalledWith(expect.stringContaining("正文保存冲突"));
  expect(view.state.selection.main).toMatchObject({ anchor: 3, head: 7 });
  expect(view.state.doc.toString()).toBe("前文 选区标题 后文");
});

it("collects disjoint selections using both commands, deduplicates, and previews in source order", async () => {
  const p = await mount(); const view = p.makeEditor("a", "第一\n段\n略过这一行\n最后"); view.focus();
  const select = (anchor: number, head: number) => view.dispatch({ selection: { anchor, head } });
  select(11, 13);
  await act(async () => addSelectionToTitle(view));
  select(0, 4);
  await p.press(view.contentDOM, { shiftKey: true, ctrlKey: true });
  select(1, 2);
  await p.press(view.contentDOM, { shiftKey: true, ctrlKey: true });
  expect(view.dom.querySelectorAll(".tr-title-fragment").length).toBeGreaterThan(0);
  await p.press(view.contentDOM);
  expect(p.onEdit).toHaveBeenCalledWith(view, "a", "第一 段 最后");
  expect(view.dom.querySelector(".tr-title-fragment")).toBeNull();
  expect(p.onSave).not.toHaveBeenCalled();
});

it("clears collected ranges after Escape, a source change, or switching documents", async () => {
  const p = await mount(); const view = p.makeEditor("a"); await p.activate("a"); view.focus();
  const add = () => act(async () => addSelectionToTitle(view));
  await add();
  await p.press(view.contentDOM, { key: "Escape", code: "Escape" });
  expect(view.dom.querySelector(".tr-title-fragment")).toBeNull();
  await add();
  await act(async () => { view.dispatch({ changes: { from: 0, insert: "新" } }); });
  expect(view.dom.querySelector(".tr-title-fragment")).toBeNull();
  await add();
  await p.activate("b");
  expect(view.dom.querySelector(".tr-title-fragment")).toBeNull();
  expect(p.onEdit).not.toHaveBeenCalled(); expect(p.onSave).not.toHaveBeenCalled();
});

it("previews several selected passages in document order, and adds them all as fragments", async () => {
  const p = await mount();
  const parent = document.createElement("div"); document.body.append(parent);
  const text = "第一\n段\n略过这一行\n最后";
  const view = new EditorView({ parent, state: EditorState.create({ doc: text, extensions: [thoughtRailSelectionPolicy,
    EditorView.editorAttributes.of({ "data-editor-document-id": "multi" })] }) });
  views.push(view); view.focus();
  const passages = () => view.dispatch({ selection: EditorSelection.create(
    [EditorSelection.range(11, 13), EditorSelection.range(0, 4)], 1) });
  passages();
  expect(view.state.selection.ranges).toHaveLength(2);
  await p.press(view.contentDOM);
  expect(p.onEdit).toHaveBeenLastCalledWith(view, "multi", "第一 段 最后");
  expect(p.onSave).not.toHaveBeenCalled();
  passages();
  await p.press(view.contentDOM, { shiftKey: true, ctrlKey: true });
  view.dispatch({ selection: { anchor: 1, head: 7 } });
  await p.press(view.contentDOM, { shiftKey: true, ctrlKey: true });
  await p.press(view.contentDOM);
  // Overlapping fragments merge before the preview joins them.
  expect(p.onEdit).toHaveBeenLastCalledWith(view, "multi", "第一 段 略过 最后");
  expect(view.state.doc.toString()).toBe(text);
});
