// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ThoughtDocument } from "../types";
import { AskHost } from "./AskDialog";
import { TrashPage } from "./TrashPage";

let host: HTMLDivElement, root: Root;
const calls = { onClose: vi.fn(), onRestore: vi.fn(), onPermanentlyDelete: vi.fn() };
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  for (const call of Object.values(calls)) call.mockClear(); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const doc = (id: string) => ({ id, title: id, body: `${id}的正文`, folderId: "f", updatedLabel: "今天" }) as ThoughtDocument;
const mount = (ids: string[]) => act(async () => root.render(<><TrashPage documents={ids.map(doc)} folderPath={() => "采写 / 渡口"}
  restoringId={null} deletingId={null} error={null} notice={null} {...calls} /><AskHost /></>));
const button = (text: string) => [...host.querySelectorAll("button")].find(item => item.textContent === text)!;
const click = (element: HTMLElement, init: MouseEventInit = {}) => act(async () => { element.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })); });
const option = (id: string) => host.querySelector<HTMLElement>(`#trash-${id}`)!;

it("shows the whole text and where it goes back to before restoring", async () => {
  await mount(["甲", "乙"]);
  expect(host.querySelector(".history-page__text")!.textContent).toBe("甲的正文");
  await click(option("乙"));
  expect(host.querySelector(".history-page__text")!.textContent).toBe("乙的正文");
  expect(host.querySelector(".history-page__changes")!.textContent).toContain("采写 / 渡口");
  await click(button("恢复"));
  expect(calls.onRestore).toHaveBeenCalledExactlyOnceWith("乙");
});

it("deletes exactly what the question named, though another window changes the list meanwhile", async () => {
  await mount(["甲", "乙"]);
  await click(option("乙"), { ctrlKey: true });
  await click(button("彻底删除 2 篇…"));
  expect(host.querySelector(".ask-dialog")!.textContent).toContain("《甲》《乙》");
  await mount(["乙", "丙"]);
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>(".ask-dialog button")].find(item => item.textContent === "彻底删除")!.click());
  expect(calls.onPermanentlyDelete).toHaveBeenCalledExactlyOnceWith(["甲", "乙"]);
});

it("cancelling keeps the marks; Escape first drops them, then leaves", async () => {
  await mount(["甲", "乙", "丙"]);
  await click(option("丙"), { ctrlKey: true }); await click(button("彻底删除 2 篇…")); await click(button("取消"));
  expect(calls.onPermanentlyDelete).not.toHaveBeenCalled(); expect(button("彻底删除 2 篇…")).toBeDefined();
  const escape = () => act(async () => { host.querySelector('[role="listbox"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  await escape(); expect(button("清空…")).toBeDefined(); expect(calls.onClose).not.toHaveBeenCalled();
  await escape(); expect(calls.onClose).toHaveBeenCalledOnce();
});
