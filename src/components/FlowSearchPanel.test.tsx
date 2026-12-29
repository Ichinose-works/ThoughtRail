// @vitest-environment jsdom
import { StrictMode, act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMockDocuments } from "../data/mock";
import { FlowSearchPanel } from "./FlowSearchPanel";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { abandonSearchJump, landSearchHit, searchHitExtension } from "../searchHit";
import type { FlowSearchMatch } from "../utils/flowSearchReplace";

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});
async function frames() { await act(async () => { await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); }); }
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(label: string, value: string) {
  const element = document.querySelector<HTMLInputElement>(`input[aria-label='${label}']`)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const scope = () => document.querySelector<HTMLSelectElement>("select[aria-label='查找范围']")!;
const setScope = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(scope(), value);
  scope().dispatchEvent(new Event("change", { bubbles: true }));
});
const named = (name: string) => [...document.querySelectorAll("button")].find(el => (el.ariaLabel ?? el.textContent) === name)!;
let choose: (indexes: number[]) => Promise<void>;
let rewrite: (index: number, body: string) => Promise<void>;
async function mount(open = true, replace = true, bodies?: string[]) {
  const container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  // Stands in for the flow: `lands` is false while a jump is cut short before it reaches the match.
  const flow = { lands: true, editor: new EditorView({ parent: document.body,
    state: EditorState.create({ doc: "字".repeat(99), extensions: searchHitExtension }) }) };
  const reveal = vi.fn((match: FlowSearchMatch) => flow.lands ? landSearchHit(flow.editor, match) : abandonSearchJump()), replaceAll = vi.fn();
  const documents = buildMockDocuments(3).map((doc, i) => ({ ...doc, body: bodies?.[i] ?? `中文 needle ${i} needle` }));
  function Probe() {
    const [docs, setDocs] = useState(documents);
    const [selected, setSelected] = useState([documents[0].id, "outside-current-flow"]);
    choose = indexes => act(async () => setSelected(indexes.map(index => documents[index].id)));
    rewrite = (index, body) => act(async () => setDocs(current => current.map((doc, i) => i === index ? { ...doc, body } : doc)));
    const [shown, setShown] = useState(open);
    const [expanded, setExpanded] = useState(replace);
    const [request, setRequest] = useState({ action: replace ? "replace" as const : "find" as const, requestId: 1 });
    return <div className="app-shell"><button onClick={() => { setShown(true); setRequest(r => ({ ...r, requestId: r.requestId + 1 })); }}>打开</button>
      <textarea aria-label="正文" /><div className="flow-scroll"><FlowSearchPanel open={shown} replaceExpanded={expanded}
        documents={docs} selectedDocumentIds={selected}
        onClose={() => setShown(false)} onReplaceExpandedChange={setExpanded}
        focusRequest={request} onReveal={reveal} onReplaceAll={replaceAll} /></div></div>;
  }
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>)); await frames();
  return { container, reveal, replaceAll, documents, flow };
}

describe("FlowSearchPanel in the shared floating shell", () => {
  it("preserves explicit range text and portals outside the scroll container without a modal", async () => {
    await mount();
    const panel = document.querySelector(".floating-search-panel")!;
    expect(panel.parentElement?.className).toBe("app-shell");
    expect(document.querySelector(".flow-scroll .floating-search-panel")).toBeNull();
    expect([...scope().options].map(option => option.textContent)).toEqual(["全部 3 篇", "选中 1 篇", "仅选区"]);
    expect(scope().value).toBe("selected");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.querySelectorAll(".floating-search-panel")).toHaveLength(1);
  });
  it("renders no panel while closed and focuses the text field to fill next instead of a scope radio", async () => {
    await mount(false);
    expect(document.querySelector(".floating-search-panel")).toBeNull();
    await click(document.querySelector("button")!); await frames();
    // Nothing to look for yet, so the replacement field would be the wrong place to type.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("搜索当前一图流");
    await type("搜索当前一图流", "needle");
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    await click(document.querySelector("button")!); await frames();
    expect(document.activeElement?.getAttribute("aria-label")).toBe("替换为");
  });
  it("retains inputs on body clicks and close/reopen; Escape in the body closes it", async () => {
    await mount(); await type("搜索当前一图流", "needle");
    const body = document.querySelector<HTMLTextAreaElement>("textarea")!;
    await click(body);
    expect(document.querySelector(".floating-search-panel")).not.toBeNull();
    await act(async () => { body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
    expect(document.querySelector(".floating-search-panel")).toBeNull();
    await click(document.querySelector("button")!); await frames();
    expect(document.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe("needle");
  });
  it("ignores composition Escape and defers Escape to an existing modal", async () => {
    await mount();
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true })); });
    expect(document.querySelector(".floating-search-panel")).not.toBeNull();
    const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); document.body.append(modal);
    await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
    expect(document.querySelector(".floating-search-panel")).not.toBeNull();
  });
  it("confirms the existing selected-range plan; cancellation submits nothing", async () => {
    const view = await mount(); await type("搜索当前一图流", "needle"); await type("替换为", "$&");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const button = [...document.querySelectorAll("button")].find(el => el.textContent === "全部替换")!;
    await click(button); expect(view.replaceAll).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("替换 1 篇中的 2 处？"));
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("原文会先存入历史"));
    confirm.mockReturnValue(true); await click(button);
    expect(view.replaceAll).toHaveBeenCalledExactlyOnceWith([{
      documentId: view.documents[0].id, expectedBody: "中文 needle 0 needle", newBody: "中文 $& 0 $&", matchCount: 2
    }], 2);
  });
  it("replaces only the match in view, then moves to the next once the text has caught up", async () => {
    const view = await mount(); await setScope("all");
    await type("搜索当前一图流", "needle"); await type("替换为", "线");
    await click(named("替换"));
    expect(view.replaceAll).not.toHaveBeenCalled(); expect(view.reveal).toHaveBeenCalledTimes(1);
    await click(named("替换"));
    expect(view.replaceAll).toHaveBeenCalledExactlyOnceWith([{ documentId: view.documents[0].id,
      expectedBody: "中文 needle 0 needle", newBody: "中文 线 0 needle", matchCount: 1 }], 1);
    await rewrite(0, "中文 线 0 needle");
    expect(view.reveal).toHaveBeenLastCalledWith(expect.objectContaining({ documentId: view.documents[0].id, anchor: 7 }));
  });
  it("does not take what it has just put in for the next match", async () => {
    const view = await mount(true, true, ["站 站", "无", "无"]); await setScope("all");
    await type("搜索当前一图流", "站"); await type("替换为", "车站");
    await click(named("替换")); await click(named("替换"));
    await rewrite(0, "车站 站");
    expect(view.reveal).toHaveBeenLastCalledWith(expect.objectContaining({ anchor: 3 }));
  });
  it("replaces the match in view in a body stored with Windows line breaks", async () => {
    const body = "第一行\r\n第二行 needle 尾";
    const { replaceAll } = await mount(true, true, ["无", body, "无"]);
    await setScope("all"); await type("搜索当前一图流", "needle"); await type("替换为", "针");
    await click(named("下一个")); await frames();
    await click(named("替换"));
    expect(replaceAll.mock.lastCall![0][0]).toMatchObject({ expectedBody: body, newBody: "第一行\r\n第二行 针 尾" });
  });

  it("retains current-flow navigation and ignores Enter while composing", async () => {
    const view = await mount(); await type("搜索当前一图流", "needle");
    const field = document.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true })); });
    expect(view.reveal).not.toHaveBeenCalled();
    await act(async () => { field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
    expect(view.reveal).toHaveBeenCalledWith(expect.objectContaining({ documentId: view.documents[0].id }));
  });
  it("starts at the first match, and starts over when the range changes", async () => {
    const view = await mount(); await type("搜索当前一图流", "needle");
    const count = () => document.querySelector(".flow-search-panel__count")!.textContent;
    expect(count()).toBe("2 处 · 1 篇");
    await click(named("下一个"));
    expect(view.reveal.mock.lastCall![0]).toMatchObject({ documentId: view.documents[0].id, anchor: 3 });
    expect(count()).toBe("1 / 2 · 1 篇");
    await click(named("下一个"));
    expect(view.reveal.mock.lastCall![0]).toMatchObject({ documentId: view.documents[0].id, anchor: 12 });
    await setScope("all");
    expect(count()).toBe("6 处 · 3 篇");
    await click(named("上一个"));
    expect(view.reveal.mock.lastCall![0]).toMatchObject({ documentId: view.documents[2].id, anchor: 12 });
    expect(count()).toBe("6 / 6 · 3 篇");
  });
  it("keeps the number, the match and the next step together while the range or the text changes", async () => {
    const view = await mount(true, true, ["甲 needle needle", "乙 needle", "丙 needle"]);
    await choose([2]); await type("搜索当前一图流", "needle");
    const count = () => document.querySelector(".flow-search-panel__count")!.textContent;
    const step = async (name: string) => {
      await click(named(name));
      const { documentId, anchor } = view.reveal.mock.lastCall![0];
      return [view.documents.findIndex(doc => doc.id === documentId), anchor];
    };
    expect(await step("下一个")).toEqual([2, 2]);
    expect(count()).toBe("1 / 1 · 1 篇");
    await choose([0, 2]);
    expect(count()).toBe("3 / 3 · 2 篇");
    expect(await step("下一个")).toEqual([0, 2]);
    expect(count()).toBe("1 / 3 · 2 篇");
    // Correct that match by hand: the next step is the one after it, not the one after that.
    await rewrite(0, "甲 修正 needle");
    expect(count()).toBe("2 处 · 2 篇");
    expect(await step("下一个")).toEqual([0, 5]);
    // The document being read leaves the range: go on from there in either direction.
    await choose([1, 2]);
    expect(count()).toBe("2 处 · 2 篇");
    expect(await step("上一个")).toEqual([2, 2]);
    await choose([0, 1]);
    expect(await step("上一个")).toEqual([1, 2]);
    // Out of the range and back in: it is a result again, but no longer the one marked in the text.
    expect(count()).toBe("2 / 2 · 2 篇");
    await choose([0]);
    expect(count()).toBe("1 处 · 1 篇");
    await choose([0, 1]);
    expect(count()).toBe("2 处 · 2 篇");
    expect(await step("下一个")).toEqual([0, 5]);
    await choose([]);
    expect(count()).toBe("没有选中文档");
  });
  it("numbers only the match marked in the text, and does not count a jump that never arrived", async () => {
    const view = await mount(true, true, ["needle needle needle", "", ""]); await type("搜索当前一图流", "needle");
    const state = () => [document.querySelector(".flow-search-panel__count")!.textContent,
      view.flow.editor.dom.querySelectorAll(".cm-searchMatch-selected").length];
    const next = () => click(named("下一个"));
    await next();
    expect(state()).toEqual(["1 / 3 · 1 篇", 1]);
    // The author scrolls while the card is still being laid out.
    view.flow.lands = false; await next();
    expect(state()).toEqual(["1 / 3 · 1 篇", 1]);
    view.flow.lands = true; await next();
    expect(view.reveal.mock.lastCall![0].anchor).toBe(7);
    expect(state()).toEqual(["2 / 3 · 1 篇", 1]);
    // Something else moves the selection, such as a hit opened from the sidebar.
    await act(async () => view.flow.editor.dispatch({ selection: { anchor: 0 } }));
    expect(state()).toEqual(["3 处 · 1 篇", 0]);
    await next();
    expect(state()).toEqual(["3 / 3 · 1 篇", 1]);
    await act(async () => view.flow.editor.destroy());
    expect(state()[0]).toBe("3 处 · 1 篇");
  });
  it("counts matches across documents but reports only the submitted replacement plan", async () => {
    const view = await mount(true, true, ["needle needle", "NEEDLE NEEDLE", "needle needle"]);
    await setScope("all");
    await type("搜索当前一图流", "needle"); await type("替换为", "needle");
    expect(document.querySelector(".flow-search-panel")!.textContent).toContain("6 处 · 3 篇");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await click([...document.querySelectorAll("button")].find(el => el.textContent === "全部替换")!);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("替换 1 篇中的 2 处？"));
    expect(view.replaceAll).toHaveBeenCalledExactlyOnceWith([{
      documentId: view.documents[1].id, expectedBody: "NEEDLE NEEDLE", newBody: "needle needle", matchCount: 2
    }], 2);
  });
});
