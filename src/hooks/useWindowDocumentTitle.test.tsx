// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWindowDocumentTitle } from "./useWindowDocumentTitle";
import type { WindowLibraryContext } from "../services/windowing";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
let root: Root;
const context: WindowLibraryContext = { windowId: "w", libraryId: "a", libraryName: "库",
  libraryPath: "test", bindingGeneration: 1 };
function Probe({ ctx = context, quick = false, title = "无标题 9", temporary = false, documentId, tagViewId }: {
  ctx?: WindowLibraryContext | null; quick?: boolean; title?: string | null; temporary?: boolean; documentId?: string; tagViewId?: string
}) { useWindowDocumentTitle(ctx, quick, title, temporary, documentId, tagViewId); return null; }
async function render(props: Parameters<typeof Probe>[0]) {
  await act(async () => root.render(<StrictMode><Probe {...props} /></StrictMode>));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); invoke.mockReset().mockResolvedValue(undefined);
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

describe("current window document title", () => {
  it("associates equal display titles with their actual document for native privacy invalidation", async () => {
    await render({ title: "同名", documentId: "first" });
    await render({ title: "同名", documentId: "second" });
    expect(invoke.mock.calls.map(([, args]) => args.input.documentId)).toEqual(["first", "second"]);
    await render({ title: "一图流 · 写作" });
    expect(invoke.mock.lastCall?.[1].input).toEqual({ libraryId: "a", bindingGeneration: 1, includeLibrary: true, documentTitle: "一图流 · 写作" });
    await render({ title: "一图流 · #A+B", tagViewId: "tag:A%2BB" });
    expect(invoke.mock.lastCall?.[1].input.tagViewId).toBe("tag:A%2BB");
    await render({ title: "一图流 · 未整理" });
    expect(invoke.mock.lastCall?.[1].input).not.toHaveProperty("tagViewId");
  });
  it("adds and clears a first-session marker independently of quick-mode title and document text", async () => {
    await render({ temporary: true });
    expect(invoke.mock.lastCall?.[1].input).toEqual({libraryId: "a", bindingGeneration: 1, documentTitle: "无标题 9", includeLibrary: true, temporary: true});
    await render({ temporary: true, quick: true, title: "无标题 10" });
    expect(invoke.mock.lastCall?.[1].input.documentTitle).toBe("无标题 10");
    await render({ temporary: false, quick: true, title: "人工标题" });
    expect(invoke.mock.lastCall?.[1].input).toEqual({libraryId: "a", bindingGeneration: 1, documentTitle: "人工标题"});
  });
  it("sets one title under StrictMode and updates saved titles, document switches and quick-mode exit", async () => {
    await render({ quick: true });
    expect(invoke).toHaveBeenCalledTimes(1);
    await render({ quick: true, title: "人工新标题" });
    await render({ quick: true, title: "另一篇" });
    await render({ quick: false, title: "另一篇" });
    expect(invoke.mock.calls.map(([, args]) => args.input.documentTitle)).toEqual([
      "无标题 9", "人工新标题", "另一篇", "另一篇"
    ]);
    expect(invoke.mock.lastCall?.[1].input.includeLibrary).toBe(true);
    expect(invoke.mock.calls.every(([command]) => command === "set_window_document_title")).toBe(true);
  });
  it("uses the library display when there is no active document and never submits before binding", async () => {
    await render({ ctx: null, quick: true }); expect(invoke).not.toHaveBeenCalled();
    await render({ quick: true, title: null });
    expect(invoke.mock.lastCall?.[1].input.documentTitle).toBeNull();
    await render({ ctx: { ...context, libraryId: "b", bindingGeneration: 2 }, quick: true, title: "新库文档" });
    expect(invoke.mock.lastCall?.[1].input).toEqual({ libraryId: "b", bindingGeneration: 2, documentTitle: "新库文档" });
  });
  it("serializes delayed IPC and skips obsolete queued changes across library remounts", async () => {
    let finish!: () => void;
    invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }));
    await render({ quick: true });
    await render({ quick: true, title: "过时输入" });
    await render({ ctx: { ...context, libraryId: "b", bindingGeneration: 3 }, quick: false });
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.lastCall?.[1].input).toEqual({ libraryId: "b", bindingGeneration: 3, documentTitle: "无标题 9", includeLibrary: true });
  });
});
