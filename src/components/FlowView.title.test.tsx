// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FlowView } from "./FlowView";
import { SingleDocumentView } from "./SingleDocumentView";
import { useTitleDrafts, type TitleDraftController } from "../hooks/useTitleDrafts";
import type { EditorRevealRequest, ThoughtDocument } from "../types";

vi.mock("./MarkdownEditor", () => ({
  MarkdownEditor: ({ ariaLabel, value }: { ariaLabel: string; value: string }) =>
    <textarea aria-label={ariaLabel} defaultValue={value} />
}));

const documents: ThoughtDocument[] = Array.from({ length: 40 }, (_, i) => ({
  id: `doc-${i}`, title: `想法 ${i}`, body: `正文 ${i}`, folderId: "inbox", kind: "未分类",
  tags: [], updatedLabel: "今天", sequence: i,
  viewState: { documentId: `doc-${i}`, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
}));
const roots = new Set<Root>();
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("flow-scroll") ? 600 : 190;
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(900);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return Math.max(600, parseFloat(this.querySelector<HTMLElement>(".flow-canvas")?.style.height ?? "0"));
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", { configurable: true, value: function (
    this: HTMLElement, options: ScrollToOptions
  ) {
    const next = options.top ?? 0;
    if (this.scrollTop === next) return;
    this.scrollTop = next;
    // Browser scroll events arrive after layout, not synchronously during React's commit.
    queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
  } });
});
afterEach(async () => {
  await act(async () => { roots.forEach((root) => root.unmount()); });
  roots.clear(); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollTo;
});
async function frames() {
  await act(async () => { await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
}
async function mount(save = vi.fn(async (_id: string, _title: string): Promise<void> => undefined)) {
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.add(root);
  let controller!: TitleDraftController;
  let mode: "flow" | "single" | "hidden" = "flow";
  let items = documents;
  let active = documents[0].id;
  let searchReveal: EditorRevealRequest | null = null;
  const activate = vi.fn();
  const viewport = vi.fn();
  function Probe() {
    controller = useTitleDrafts(save);
    return mode === "flow" ? <FlowView documents={items} viewKey="inbox" activeDocumentId={active}
      searchRevealRequest={searchReveal}
      titleEditing={controller} onEditTitle={(id) => controller.start(id, items.find((doc) => doc.id === id)!.title)}
      onActivate={activate} onViewportChange={viewport} onChange={vi.fn()} /> : mode === "single" ?
      <SingleDocumentView document={items[0]} titleEditor={controller.editorProps(items[0].id)}
        onEditTitle={(id) => controller.start(id, items[0].title)} onChange={vi.fn()} /> : null;
  }
  async function render(nextMode = mode, nextItems = items, nextActive = active, nextSearchReveal = searchReveal) {
    mode = nextMode; items = nextItems; active = nextActive;
    searchReveal = nextSearchReveal;
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
    await frames();
  }
  await render();
  return { container, save, render, activate, viewport, get current() { return controller; } };
}
function input(container: Element) { return container.querySelector<HTMLInputElement>('input[aria-label="文档标题"]')!; }
async function type(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function key(element: HTMLElement, key: string, isComposing = false) {
  await act(async () => { element.dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true })); });
}
async function begin(container: Element) {
  await act(async () => {
    container.querySelector("h2, h1")!.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  await frames(); await frames(); await frames();
  expect(input(container)).not.toBeNull();
}

describe("shared inline titles in a real virtualized flow", () => {
  it("renders a new search scope after a pinned navigation target leaves the results", async () => {
    const view = await mount();
    await view.render("flow", documents, "doc-39", { documentId: "doc-39", anchor: 0, head: 2, requestId: 1 });
    expect(view.activate).toHaveBeenLastCalledWith("doc-39");
    await view.render("flow", []);
    expect(view.container.querySelector(".flow-scroll")).toBeNull();
    await view.render("flow", [documents[0]]);
    expect(view.container.querySelector('[data-reorder-document-id="doc-0"]')).not.toBeNull();
    expect(view.container.querySelector('[data-reorder-document-id="doc-39"]')).toBeNull();
  });

  it("waits for selection-title saving through the same close flush without opening an input", async () => {
    let finish!: () => void;
    const save = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    const view = await mount(save);
    let saving!: Promise<void>, closing!: Promise<boolean>;
    let closed = false;
    await act(async () => {
      saving = view.current.saveSelection("doc-0", "想法 0", "选区标题");
      closing = view.current.flush().then(result => { closed = result; return result; });
    });
    expect(save).toHaveBeenCalledTimes(1); expect(closed).toBe(false);
    expect(input(view.container)).toBeNull();
    await act(async () => { finish(); await saving; expect(await closing).toBe(true); });
    expect(view.current.drafts.size).toBe(0);
  });

  it("keeps failed selection-title input for close protection and a later explicit retry", async () => {
    const save = vi.fn(async () => { throw new Error("正文保存失败"); });
    const view = await mount(save);
    await act(async () => {
      await expect(view.current.saveSelection("doc-0", "想法 0", "选区标题")).rejects.toThrow("正文保存失败");
      expect(await view.current.flush()).toBe(false);
    });
    expect(view.current.drafts.get("doc-0")?.value).toBe("选区标题");
    expect(input(view.container)).toBeNull();
    await act(async () => view.current.start("doc-0", "想法 0"));
    expect(input(view.container).value).toBe("选区标题");
    await act(async () => {
      await expect(view.current.saveSelection("doc-0", "想法 0", "其他选区")).rejects.toThrow("已有的标题输入");
    });
    expect(input(view.container).value).toBe("选区标题");
  });

  it("keeps the focused title's card active during viewport measurements", async () => {
    const view = await mount(); await begin(view.container);
    expect(view.activate).toHaveBeenLastCalledWith("doc-0");
    view.viewport.mockClear();
    const scroll = view.container.querySelector<HTMLElement>(".flow-scroll")!;
    await act(async () => { scroll.scrollTop = 200; scroll.dispatchEvent(new Event("scroll")); });
    expect(document.activeElement).toBe(input(view.container));
    expect(view.viewport).not.toHaveBeenCalled();
  });
  it("clicks a title in place, saves a trimmed title once on Enter plus blur, and leaves the body intact", async () => {
    const view = await mount();
    await begin(view.container);
    expect(view.container.querySelector('main[aria-label="一图流编辑"]')).not.toBeNull();
    await type(input(view.container), "  原位新标题  ");
    const editor = input(view.container);
    await act(async () => {
      editor.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      editor.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(view.save).toHaveBeenCalledExactlyOnceWith("doc-0", "原位新标题");
    expect(input(view.container)).toBeNull();
    expect(view.container.querySelector("textarea")!.value).toBe("正文 0");
    expect(view.container.querySelector('[role="dialog"]')).toBeNull();
  });

  it("cancels with Escape and commits valid text when clicking into the body", async () => {
    const view = await mount(); await begin(view.container);
    await type(input(view.container), "取消文字"); await key(input(view.container), "Escape");
    expect(view.save).not.toHaveBeenCalled(); expect(input(view.container)).toBeNull();
    await begin(view.container); await type(input(view.container), "点击外部保存");
    await act(async () => { view.container.querySelector("textarea")!.focus(); });
    expect(view.save).toHaveBeenCalledExactlyOnceWith("doc-0", "点击外部保存");
  });

  it("keeps an invalid title with a lightweight error and blocks close until it is fixed or cancelled", async () => {
    const view = await mount(); await begin(view.container);
    await type(input(view.container), "   "); await key(input(view.container), "Enter");
    expect(view.container.querySelector('[role="alert"]')!.textContent).toBe("标题不能为空。");
    await act(async () => { expect(await view.current.flush()).toBe(false); });
    expect(view.save).not.toHaveBeenCalled();
    await type(input(view.container), "有效标题");
    await act(async () => { expect(await view.current.flush()).toBe(true); });
    expect(view.save).toHaveBeenCalledExactlyOnceWith("doc-0", "有效标题");
  });

  it("does not submit or cancel an IME composition on Enter or Escape", async () => {
    const view = await mount(); await begin(view.container);
    await type(input(view.container), "拼音组合中");
    await key(input(view.container), "Enter", true); await key(input(view.container), "Escape", true);
    expect(view.save).not.toHaveBeenCalled(); expect(input(view.container).value).toBe("拼音组合中");
    await key(input(view.container), "Enter"); expect(view.save).toHaveBeenCalledTimes(1);
  });

  it("retains input after actual virtual card unmount, restores it on return, and does not steal focus", async () => {
    const view = await mount(); await begin(view.container); await type(input(view.container), "滚动未提交");
    const scroll = view.container.querySelector<HTMLElement>(".flow-scroll")!;
    await act(async () => { scroll.scrollTop = 7000; scroll.dispatchEvent(new Event("scroll")); });
    expect(view.container.querySelector('[data-reorder-document-id="doc-0"]')).toBeNull();
    expect(view.current.drafts.get("doc-0")!.value).toBe("滚动未提交");
    expect(view.save).not.toHaveBeenCalled();
    await act(async () => { scroll.scrollTop = 0; scroll.dispatchEvent(new Event("scroll")); });
    await frames();
    expect(input(view.container).value).toBe("滚动未提交");
    expect(document.activeElement).not.toBe(input(view.container));
    await key(input(view.container), "Enter"); expect(view.save).toHaveBeenCalledTimes(1);
  });

  it("reveals an offscreen card on an explicit title request without changing the flow range", async () => {
    const view = await mount();
    expect(view.container.querySelector('[data-reorder-document-id="doc-30"]')).toBeNull();
    await act(async () => { view.current.start("doc-30", "想法 30"); });
    await frames(); await frames(); await frames();
    expect(view.container.querySelector('[data-reorder-document-id="doc-30"] input')).not.toBeNull();
    expect(document.activeElement).toBe(input(view.container));
    expect(input(view.container).selectionStart).toBe(0);
    expect(input(view.container).selectionEnd).toBe("想法 30".length);
    expect(view.container.querySelector('main[aria-label="一图流编辑"]')).not.toBeNull();
  });

  it("keeps a distant target mounted while cold card measurements change the estimated scroll position", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.classList.contains("flow-scroll") ? 600 : Number(this.dataset.index) % 3 === 0 ? 820 : 280;
    });
    const view = await mount();
    await act(async () => { view.current.start("doc-38", "想法 38"); });
    for (let frame = 0; frame < 8; frame += 1) await frames();
    const title = view.container.querySelector<HTMLInputElement>('[data-reorder-document-id="doc-38"] input')!;
    expect(title).not.toBeNull();
    expect(document.activeElement).toBe(title);
    expect(title.selectionEnd).toBe("想法 38".length);
    await frames(); await frames();
    expect(document.activeElement).toBe(title);
    expect(view.current.drafts.get("doc-38")!.focusPending).toBe(false);
  });

  it("keeps drafts across view/range/active-card changes and external title refreshes", async () => {
    const view = await mount(); await begin(view.container); await type(input(view.container), "本窗输入");
    await view.render("hidden", documents, "doc-5");
    await view.render("single", [{ ...documents[0], title: "其他窗口已改名" }], "doc-0");
    expect(input(view.container).value).toBe("本窗输入");
    await view.render("flow", documents); expect(input(view.container).value).toBe("本窗输入");
    await key(input(view.container), "Escape"); expect(view.save).not.toHaveBeenCalled();
  });

  it("keeps concurrent window buffers independent", async () => {
    const a = await mount(); const b = await mount();
    await act(async () => { a.current.start("doc-0", "想法 0"); b.current.start("doc-0", "想法 0"); });
    await act(async () => { a.current.change("doc-0", "窗口 A"); b.current.change("doc-0", "窗口 B"); });
    await act(async () => { expect(await a.current.flush()).toBe(true); });
    expect(a.save).toHaveBeenCalledExactlyOnceWith("doc-0", "窗口 A");
    expect(b.save).not.toHaveBeenCalled(); expect(b.current.drafts.get("doc-0")!.value).toBe("窗口 B");
  });

  it("awaits the same in-flight save for safe close and retains failed input for retry", async () => {
    let reject!: (error: Error) => void;
    const save = vi.fn(async (_id: string, _title: string): Promise<void> => undefined)
      .mockImplementationOnce(() => new Promise<void>((_yes, no) => { reject = no; }));
    const view = await mount(save); await begin(view.container); await type(input(view.container), "磁盘恢复后重试");
    let closing!: Promise<boolean>;
    await act(async () => { void view.current.commit("doc-0"); closing = view.current.flush(); });
    expect(input(view.container).disabled).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => { reject(new Error("磁盘不可写")); expect(await closing).toBe(false); });
    expect(input(view.container).value).toBe("磁盘恢复后重试");
    expect(view.container.querySelector('[role="alert"]')!.textContent).toContain("磁盘不可写");
    await key(input(view.container), "Enter"); expect(save).toHaveBeenCalledTimes(2);
  });

  it("holds multiple offscreen drafts and flushes each exactly once in order under StrictMode", async () => {
    const view = await mount();
    await act(async () => {
      view.current.start("doc-0", "想法 0"); view.current.change("doc-0", "新标题 0");
      view.current.start("doc-30", "想法 30"); view.current.change("doc-30", "新标题 30");
    });
    await view.render("hidden");
    await act(async () => { expect(await view.current.flush()).toBe(true); expect(await view.current.flush()).toBe(true); });
    expect(view.save.mock.calls).toEqual([["doc-0", "新标题 0"], ["doc-30", "新标题 30"]]);
    expect(view.current.drafts.size).toBe(0);
  });

  it("does not overwrite a remote title when an unchanged local edit is dismissed", async () => {
    const view = await mount(); await begin(view.container);
    await view.render("flow", [{ ...documents[0], title: "跨窗口新标题" }, ...documents.slice(1)]);
    await key(input(view.container), "Enter");
    expect(view.save).not.toHaveBeenCalled();
    expect(view.container.querySelector("h2")!.textContent).toBe("跨窗口新标题");
  });

  it("does not replay a finished title reveal when returning to flow later", async () => {
    const view = await mount(); await begin(view.container);
    await key(input(view.container), "Escape");
    await view.render("hidden");
    await view.render("flow", documents, "doc-20");
    await frames(); await frames();
    const card = view.container.querySelector<HTMLElement>('[data-reorder-document-id="doc-20"]')!;
    const top = Number(card.style.transform.match(/translateY\(([^p]+)px\)/)![1]);
    // The card rests just below the top edge, with the same gap that separates cards.
    expect(view.container.querySelector<HTMLElement>(".flow-scroll")!.scrollTop).toBe(top - 12);
    expect(input(view.container)).toBeNull();
  });
});
