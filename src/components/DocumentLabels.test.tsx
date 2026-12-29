// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { flushLabelEdits } from "../services/labelEdits";
import { DocumentLabels, editTagsInPlace } from "./DocumentLabels";

let host: HTMLDivElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.body.appendChild(document.createElement("div")); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); await flushLabelEdits(() => false); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const doc = { id: "a", updatedLabel: "今天", kind: "未分类", tags: ["列车"], isDraft: false };
const save = vi.fn(async (_tags: string[], _base: readonly string[]) => true), organize = vi.fn();
const mount = (extra: Partial<Parameters<typeof DocumentLabels>[0]> = {}) => act(async () => root.render(
  <DocumentLabels document={doc} onOrganize={organize} onSaveTags={save} knownTags={["夜班", "列车", "夜航"]} {...extra} />));
const button = (name: string) => [...host.querySelectorAll("button")].find(item => (item.ariaLabel ?? item.textContent) === name)!;
const input = () => host.querySelector<HTMLInputElement>('[aria-label="添加标签"]:is(input)')!;
const type = (value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(), value);
  input().dispatchEvent(new Event("input", { bubbles: true }));
});
const press = (key: string, init: KeyboardEventInit = {}) => act(async () => {
  input().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
});
beforeEach(() => { save.mockClear().mockResolvedValue(true); organize.mockClear(); vi.spyOn(document, "hasFocus").mockReturnValue(true); });

it("edits tags on the line itself and saves once when the writer is done", async () => {
  await mount();
  await act(async () => button("编辑标签").click());
  expect(document.activeElement).toBe(input());
  await type("夜"); expect(host.querySelector(".info-suggestions")!.textContent).toBe("#夜班#夜航");
  await act(async () => button("#夜班").click());
  await type("站台"); await press("Enter", { isComposing: true }); expect(host.querySelectorAll(".info-tag")).toHaveLength(2);
  await press("Enter"); await act(async () => button("移除标签 列车").click());
  expect(save).not.toHaveBeenCalled();
  await press("Enter");
  expect(save).toHaveBeenCalledExactlyOnceWith(["夜班", "站台"], ["列车"]);
  expect(host.querySelector(".info-tags")).toBeNull();
});

it("keeps a half-typed tag when the writer clicks elsewhere or the draft is switched, and stays when saving fails", async () => {
  await mount(); await act(async () => button("编辑标签").click());
  await type("渡口"); await act(async () => input().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
  expect(save).toHaveBeenLastCalledWith(["列车", "渡口"], ["列车"]);
  await act(async () => button("编辑标签").click()); await type("夜航"); await act(async () => root.render(null));
  expect(save).toHaveBeenLastCalledWith(["列车", "夜航"], ["列车"]);
  save.mockResolvedValue(false);
  await mount(); await act(async () => button("编辑标签").click()); await type("失败"); await press("Enter"); await press("Enter");
  expect(input()).not.toBeNull();
});

it("goes to the tag that is clicked and edits only from the plus", async () => {
  const openTag = vi.fn(), locate = vi.fn(), openFolder = vi.fn();
  await mount({ onOpenTag: openTag, onLocate: locate, onOpenFolder: openFolder, folderTrail: ["M31", "渡口采写"] });
  await act(async () => button("#列车").click());
  expect(openTag).toHaveBeenCalledExactlyOnceWith("列车"); expect(input()).toBeNull();
  await act(async () => button("渡口采写").click()); expect(locate).toHaveBeenCalledOnce(); expect(openFolder).not.toHaveBeenCalled();
  await act(async () => button("用一图流打开「渡口采写」").click()); expect(openFolder).toHaveBeenCalledOnce();
});

it("completes a tag from the ones in use, and Escape first drops what is half typed", async () => {
  await mount(); await act(async () => button("编辑标签").click());
  const chosen = () => host.querySelector('[role="option"][aria-selected="true"]')?.textContent;
  await type("夜"); expect(chosen()).toBeUndefined();
  await press("ArrowDown"); expect(chosen()).toBe("#夜班");
  await press("ArrowDown"); expect(chosen()).toBe("#夜航");
  await press("ArrowDown"); expect(chosen()).toBeUndefined();
  await press("ArrowUp"); await press("Enter");
  expect(input().value).toBe("");
  await type("夜"); await press("Tab");
  await type("夜半"); await press("Escape");
  expect([input().value, save.mock.calls.length]).toEqual(["", 0]);
  await press("Escape");
  expect(save).toHaveBeenCalledExactlyOnceWith(["列车", "夜航", "夜班"], ["列车"]);
});

it("keeps pasted lines apart as tags of their own", async () => {
  await mount(); await act(async () => button("编辑标签").click()); await type("夜");
  input().setSelectionRange(1, 1);
  const paste = Object.assign(new Event("paste", { bubbles: true, cancelable: true }), { clipboardData: { getData: () => "班\r\n#站台\n列车" } });
  await act(async () => { input().dispatchEvent(paste); });
  expect([paste.defaultPrevented, [...host.querySelectorAll(".info-tag")].map(item => item.textContent), input().value]).toEqual([true, ["#列车", "#夜班", "#站台"], ""]);
});

it("opens for a command elsewhere, but only for the draft it shows", async () => {
  await mount();
  let taken = true;
  await act(async () => { taken = editTagsInPlace("b"); });
  expect([taken, !!input()]).toEqual([false, false]);
  await act(async () => { taken = editTagsInPlace("a"); });
  expect([taken, !!input()]).toEqual([true, true]);
});

it("saves the tags before opening series and relations", async () => {
  await mount(); await act(async () => button("编辑标签").click());
  await type("渡口"); await act(async () => button("系列与关系…").click());
  expect(save).toHaveBeenCalledExactlyOnceWith(["列车", "渡口"], ["列车"]); expect(organize).toHaveBeenCalledOnce();
});

it("holds whoever wants to leave until the tags are saved, and keeps them when they cannot be", async () => {
  let finish!: (done: boolean) => void;
  save.mockImplementation(() => new Promise<boolean>(resolve => { finish = resolve; }));
  await mount(); await act(async () => button("编辑标签").click()); await type("渡口");
  let left: boolean | undefined;
  await act(async () => { void flushLabelEdits().then(done => { left = done; }); });
  expect([left, input().disabled]).toEqual([undefined, true]);
  await act(async () => finish(false));
  expect([left, input().disabled, input().value]).toEqual([false, false, "渡口"]);
  // Taken off the page while it is saving: the next one to leave still waits.
  await act(async () => { void flushLabelEdits(); }); await act(async () => root.render(null));
  await act(async () => { void flushLabelEdits().then(done => { left = done; }); });
  expect(save).toHaveBeenCalledTimes(2);
  await act(async () => finish(true));
  expect(left).toBe(true); expect(await flushLabelEdits()).toBe(true); expect(save).toHaveBeenCalledTimes(2);
});

it("opens again with what could not be saved when its place on the page went", async () => {
  save.mockResolvedValue(false);
  await mount(); await act(async () => button("编辑标签").click()); await type("渡口"); await press("Enter"); await type("夜航");
  await act(async () => root.render(null));
  expect(await flushLabelEdits()).toBe(false);
  await mount();
  expect([[...host.querySelectorAll(".info-tag")].map(item => item.textContent), input().value]).toEqual([["#列车", "#渡口"], "夜航"]);
  save.mockResolvedValue(true);
  await act(async () => { await flushLabelEdits(); }); expect(save).toHaveBeenLastCalledWith(["列车", "渡口", "夜航"], ["列车"]);
  await act(async () => root.render(null)); await mount(); expect(input()).toBeNull();
});
