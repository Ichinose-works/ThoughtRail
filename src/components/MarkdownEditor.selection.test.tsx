// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { undo, undoDepth } from "@codemirror/commands";
import { openSearchPanel, setSearchQuery, SearchQuery } from "@codemirror/search";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
});
afterEach(async () => {
  await act(async () => root?.unmount()); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it.each([true, false])("reconfigures selection matching without remounting, changing text or losing history (single=%s)", async single => {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const onChange = vi.fn();
  const render = async (enabled = false) => {
    await act(async () => root.render(<MarkdownEditor value="测试 测试 ()" onChange={onChange}
      documentId={`matching-${single}`} ariaLabel="正文" activeForSearch={single}
      highlightMatchingSelection={enabled} />));
  };
  await render();
  const editor = host.querySelector<HTMLElement>(".cm-editor")!;
  const view = EditorView.findFromDOM(editor)!;
  await act(async () => view.dispatch({ selection: { anchor: 0, head: 2 } }));
  expect(host.querySelectorAll(".cm-selectionMatch")).toHaveLength(0);
  await render(true);
  expect(host.querySelectorAll(".cm-selectionMatch").length).toBeGreaterThan(0);
  await act(async () => view.dispatch({ changes: { from: view.state.doc.length, insert: "续写" }, userEvent: "input.type" }));
  expect(undoDepth(view.state)).toBe(1);
  await render(false);
  expect(host.querySelector(".cm-editor")).toBe(editor);
  expect(host.querySelectorAll(".cm-selectionMatch")).toHaveLength(0);
  expect(view.state.doc.toString()).toBe("测试 测试 ()续写");
  expect(undoDepth(view.state)).toBe(1);
  await act(async () => { undo(view); });
  expect(view.state.doc.toString()).toBe("测试 测试 ()");
  expect(view.state.selection.main).toMatchObject({ anchor: 0, head: 2 });
  if (single) {
    await act(async () => {
      openSearchPanel(view);
      view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "测试" })) });
    });
    expect(host.querySelectorAll(".cm-searchMatch").length).toBeGreaterThan(0);
    expect(host.querySelectorAll(".cm-selectionMatch")).toHaveLength(0);
  }
  await act(async () => view.dispatch({ selection: { anchor: 7 } }));
  expect(host.querySelectorAll(".cm-matchingBracket").length).toBeGreaterThan(0);
});

it("turns off both symbol wrapping and list continuation without losing history or footnote support", async () => {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  let value = "- 正文";
  const render = async (autoCompletion: boolean) => act(async () => root.render(<MarkdownEditor value={value}
    onChange={next => { value = next; }} documentId="completion-setting" ariaLabel="正文" autoCompletion={autoCompletion} />));
  await render(true);
  const element = host.querySelector<HTMLElement>(".cm-editor")!;
  const view = EditorView.findFromDOM(element)!;
  const enter = async () => act(async () => {
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.contentDOM.dispatchEvent(new KeyboardEvent("keydown",{ key:"Enter",code:"Enter",bubbles:true,cancelable:true }));
  });
  await enter();
  expect(value).toBe("- 正文\n- ");
  await act(async () => { undo(view); });
  await render(false);
  expect(host.querySelector(".cm-editor")).toBe(element);
  await enter();
  expect(value).toBe("- 正文\n");
  await act(async () => {
    view.dispatch({ selection: { anchor:2,head:4 } });
    view.dispatch({ changes: { from:2,to:4,insert:"(" },userEvent:"input.type" });
  });
  expect(value).toBe("- (\n");
  await act(async () => { undo(view); });
  await render(true);
  await act(async () => {
    view.dispatch({ selection: { anchor:2,head:4 } });
    view.dispatch({ changes: { from:2,to:4,insert:"(" },userEvent:"input.type" });
  });
  expect(value).toBe("- (正文)\n");
  await render(false);
  await act(async () => view.dispatch({ changes: { from:0,to:view.state.doc.length,insert:"引用[^1]" },userEvent:"input.type" }));
  expect(value).toContain("[^1]:");
});
