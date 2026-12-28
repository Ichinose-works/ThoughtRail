// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { WorkspaceWindows } from "./WorkspaceWindows";
import type { WorkspaceAction, WorkspaceDocument, WorkspaceOverview, WorkspaceWindow } from "../services/workspaceOrganizer";

const a: WorkspaceDocument = { id: "a", title: "第一篇", proposedTitle: null };
const b: WorkspaceDocument = { id: "b", title: "无标题 7", proposedTitle: "共享草稿" };
const c: WorkspaceDocument = { id: "c", title: "第三篇", proposedTitle: null };
const open: WorkspaceWindow = { id: "w1", libraryId: "lib", libraryName: "甲库", state: "open",
  scope: null, activeId: "a", docs: [a, b], groupId: "group" };
function data(): WorkspaceOverview {
  return { currentWindowId: "w1", pins: [a, b], tabs: [c], groups: [
    { id: "second", name: "阅读", windowIds: [] }, { id: "group", name: "写作", windowIds: ["w2", "w1", "w3", "w4"] }],
    layouts: [{ id: "layout", name: "晨间", windowCount: 3 }], windows: [
      { ...open, id: "w2", libraryId: "other", libraryName: "乙库", activeId: "b", docs: [b] }, open,
      { ...open, id: "w3", state: "parked", activeId: "c", docs: [c, b] }, { ...open, id: "w4", state: "closed" },
      { ...open, id: "w5", groupId: null, scope: "未分组窗口", docs: [] }] };
}
const action = vi.fn<(input: WorkspaceAction) => Promise<boolean>>();
const close = vi.fn();
let root: Root, host: HTMLElement;
async function render(overview = data()) {
  await act(async () => root.render(<WorkspaceWindows overview={overview} currentDocumentId="a" showDraftTitles
    busy={false} error={null} onAction={action} onClose={close} />));
}
function button(name: string, scope: Element = host) {
  const target = [...scope.querySelectorAll("button")].find(element => element.textContent === name || element.getAttribute("aria-label") === name);
  if (!target) throw new Error("Missing button " + name);
  return target;
}
function menuItem(label: string) {
  const item = [...host.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]')].find(button => button.textContent === label || button.firstElementChild?.textContent === label);
  if (!item) throw new Error("Missing menu item " + label);
  return item;
}
const click = (target: HTMLElement) => act(async () => target.click());
async function search(value: string) {
  const input = host.querySelector<HTMLInputElement>(".workspace-window-nav input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  action.mockReset().mockResolvedValue(true); close.mockClear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("opens on the current group and window, showing all live and parked windows once", async () => {
  const overview = data();
  await render(overview);
  expect([...host.querySelectorAll("nav button")].map(el => el.textContent)).toEqual(["工作组", "最近关闭"]);
  expect(host.querySelector("input[type=search]")).toBe(document.activeElement);
  const groups = () => [...host.querySelectorAll<HTMLElement>(".workspace-group")];
  expect(groups().map(group => group.ariaLabel)).toEqual(["写作", "阅读", "未分组"]);
  expect([...groups()[0].querySelectorAll("article")].map(el => el.dataset.windowId)).toEqual(["w1", "w2", "w3"]);
  expect(host.querySelectorAll("article")).toHaveLength(4);
  await click(button("恢复整组", groups()[0]));
  expect(action).toHaveBeenLastCalledWith({ action: "restoreGroup", groupId: "group" });
  await click(button("第三篇", groups()[0]));
  expect(action).toHaveBeenLastCalledWith({ action: "restore", windowId: "w3" });
  await click(button("共享草稿", groups()[0]));
  expect(action).toHaveBeenLastCalledWith({ action: "activate", windowId: "w2" });
  await render({ ...overview, currentWindowId: "w5", windows: overview.windows.filter(item => item.state !== "parked") });
  expect(groups()[0].ariaLabel).toBe("未分组");
  expect(button("恢复整组", groups()[1]).disabled).toBe(true);
  await click(button("最近关闭"));
  expect([...host.querySelectorAll("article")].map(el => el.dataset.windowId)).toEqual(["w4"]);
  await click(button("第三篇"));
  expect(action).toHaveBeenLastCalledWith({ action: "openDocument", documentId: "c", recent: true });
});

it("finds background tabs by their formal title or current proposal, including another library and parked windows", async () => {
  await render();
  await search("无标题");
  expect([...host.querySelectorAll(".workspace-window-tabs button")].map(el => el.textContent)).toEqual(["共享草稿后台标签", "共享草稿活动标签", "共享草稿后台标签"]);
  await search("共享");
  await click(button("共享草稿后台标签"));
  expect(action).toHaveBeenLastCalledWith({ action: "activate", windowId: "w1", documentId: "b" });
  expect(close).toHaveBeenCalledTimes(1);
  await click(button("共享草稿后台标签", host.querySelector('article[aria-label$="已暂存"]')!));
  expect(action).toHaveBeenLastCalledWith({ action: "activate", windowId: "w3", documentId: "b" });
  await search("乙库");
  expect(host.querySelectorAll("article")).toHaveLength(1);
});

it("opens a pinned document in one list and keeps its ordering controls available", async () => {
  await render();
  await click(button("置顶文档"));
  await click(menuItem("管理置顶"));
  const manager = () => host.querySelector<HTMLElement>('[role="menu"][aria-label="管理置顶"]')!;
  await click(manager().querySelector<HTMLButtonElement>('button[data-menu-key="b"]')!);
  await click(menuItem("上移"));
  expect(action).toHaveBeenLastCalledWith({ action: "movePin", documentId: "b", direction: "up" });
  expect(close).not.toHaveBeenCalled();
  await click(button("置顶文档"));
  await click(menuItem("取消置顶当前文档"));
  expect(action).toHaveBeenLastCalledWith({ action: "setPin", documentId: "a", pinned: false });
  await click(button("置顶文档"));
  await click(menuItem("共享草稿"));
  expect(action).toHaveBeenLastCalledWith({ action: "openDocument", documentId: "b" });
});

it("exposes park and group assignment on each window row", async () => {
  await render();
  await click(button("第一篇的窗口操作"));
  await click(menuItem("移到工作组"));
  await click(menuItem("未分组"));
  expect(action).toHaveBeenLastCalledWith({ action: "assignGroup", windowId: "w1", groupId: null });
  await click(button("第一篇的窗口操作"));
  await click(menuItem("暂时关闭"));
  expect(action).toHaveBeenLastCalledWith({ action: "park", windowId: "w1" });
});

it("waits for the group name composition to finish before creating it", async () => {
  await render();
  await click(button("更多窗口操作"));
  await click(menuItem("新建工作组…"));
  const input = host.querySelector<HTMLInputElement>('input[aria-label="工作组名称"]')!;
  const submit = () => input.form!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await act(async () => {
    input.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, " 修订 ");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => submit());
  expect(action).not.toHaveBeenCalled();
  await act(async () => { input.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true })); submit(); });
  expect(action).toHaveBeenCalledExactlyOnceWith({ action: "createGroup", name: "修订" });
});

it("confirms an explicit snapshot replacement in the layouts submenu", async () => {
  await render();
  await click(button("更多窗口操作"));
  await click(menuItem("布局"));
  await click(menuItem("晨间"));
  await click(menuItem("更新布局…"));
  expect(action).not.toHaveBeenCalled();
  await click(button("确认更新布局"));
  expect(action).toHaveBeenLastCalledWith({ action: "updateLayout", layoutId: "layout" });
});
