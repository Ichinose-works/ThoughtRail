// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { CommandPalette } from "./CommandPalette";

let host: HTMLElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const doc = (id: string, title: string, body: string, updatedAt: number): ThoughtDocument => ({ id, title, body, folderId: "ferry", kind: "未分类", tags: [],
  updatedLabel: "", updatedAt, sequence: 0, viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } });
const folder = { id: "ferry", name: "渡口采写", parentId: null, rank: "a", accent: "" } as unknown as ThoughtFolder;
const documents = [doc("a", "历史课笔记", "晚班船", 3), doc("b", "渡口晚班", "潮痕", 2), doc("c", "站台", "清早的渡口还没开闸", 1)];
const history = { label: "历史", icon: "history" as const, shortcut: "Ctrl+1", run: vi.fn() };
const blocked = { label: "历史（不可用）", disabled: true, run: vi.fn() };
const labels = { label: "标签与关系", words: "整理 分类", run: vi.fn() };

async function mount() {
  const props = { onOpenDocument: vi.fn(), onOpenFolder: vi.fn(), onSearchLibrary: vi.fn(), onClose: vi.fn() };
  await act(async () => root.render(<CommandPalette documents={documents} folders={[folder]} recentIds={["c"]} commands={[history, blocked, labels]} {...props} />));
  return props;
}
const field = () => host.querySelector("input")!;
const names = () => [...host.querySelectorAll(".palette__name")].map(item => item.firstChild?.nodeName === "SMALL" ? "" : item.textContent);
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(), value);
  field().dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (key: string, extra: KeyboardEventInit = {}) =>
  act(async () => { field().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })); await new Promise(done => setTimeout(done)); });

it("starts from what was open last and from the commands that can run now", async () => {
  await mount();
  expect(document.activeElement).toBe(field());
  expect(names()).toEqual(["站台", "历史课笔记", "渡口晚班", "历史", "标签与关系"]);
});

it("ranks names before other words and body text, and opens a body match where it was found", async () => {
  const props = await mount();
  await type("历史"); expect(names().slice(0, 2)).toEqual(["历史课笔记", "历史"]);
  await type("分类"); expect(names()[0]).toBe("标签与关系");
  await type("渡口"); expect(names()).toEqual(["渡口晚班", "渡口采写", "站台清早的渡口还没开闸", "在目录中搜索「渡口」"]);
  await press("ArrowDown"); await press("ArrowDown"); await press("Enter");
  expect(props.onClose).toHaveBeenCalledOnce();
  expect(props.onOpenDocument).toHaveBeenCalledExactlyOnceWith("c", expect.objectContaining({ field: "body", documentStart: 3, documentEnd: 5 }));
});

it("runs a command only after the palette has closed", async () => {
  const props = await mount();
  history.run.mockImplementation(() => expect(props.onClose).toHaveBeenCalled());
  await type("历史"); await press("ArrowDown"); await press("Enter");
  expect(history.run).toHaveBeenCalledOnce();
});

it("wraps to the full search and leaves the input method's own keys alone", async () => {
  const props = await mount();
  await type("晚");
  await press("Enter", { isComposing: true }); await press("Escape", { isComposing: true });
  expect(props.onClose).not.toHaveBeenCalled();
  await press("ArrowUp"); await press("Enter");
  expect(props.onSearchLibrary).toHaveBeenCalledExactlyOnceWith("晚");
});
