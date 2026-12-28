// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { DocumentTitleDisplayPreference } from "../hooks/useDocumentTitleDisplay";
import { PrivateVaultPanel } from "./PrivateVaultPanel";

const events = vi.hoisted(() => new Map<string, (event: { payload: unknown }) => void>());
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: (event: { payload: unknown }) => void) => {
    events.set(name, cb); return () => { events.delete(name); };
  })
}));

let root: Root;
let host: HTMLElement;
const doc = { id: "private", title: "封存", body: "独有旧稿" };
let stored: typeof doc & { proposedTitle?: string | null };
const prepare = vi.fn(async () => true);
const hotkey = (letter: string) => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown",
  { code: "Key"+letter, key: letter, ctrlKey: true, altKey: true, shiftKey: true, bubbles: true })); });
function fill(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  return act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const click = (label: string) => act(async () => {
  [...host.querySelectorAll("button")].find(el => el.textContent === label)!.click();
});
const renderPanel = (showDraftTitles = false) => act(async () => {
  root.render(<DocumentTitleDisplayPreference.Provider value={showDraftTitles}>
    <PrivateVaultPanel libraryId="sample" activeId="active" prepare={prepare} visibility={vi.fn()} onError={vi.fn()} />
  </DocumentTitleDisplayPreference.Provider>);
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  stored = { ...doc };
  vi.mocked(invoke).mockImplementation(async (name, args) => {
    const data = args as Record<string, unknown> | undefined;
    if (name === "private_shortcuts") return { openKey: "Ctrl+Alt+Shift+J", depositKey: "Ctrl+Alt+Shift+H" };
    if (name === "unlock_private_panel") {
      if (data?.phrase !== "黑洞") throw new Error("确认词不匹配");
      return "window-only-token";
    }
    if (name === "search_private_documents") return [stored];
    if (name === "read_private_document") return stored;
    if (name === "save_private_document") {
      const edit = data?.edit as typeof doc & { promoteTitle?: boolean };
      const proposedTitle = edit.body === stored.body && !edit.promoteTitle ? stored.proposedTitle : null;
      stored = { id: edit.id, title: edit.title, body: edit.body, proposedTitle };
      return stored;
    }
  });
  await renderPanel();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("requires the confirmation phrase, keeps body search local to a session and settles edits before locking", async () => {
  expect(host.textContent).toBe("");
  await hotkey("J"); await click("进入");
  expect(host.textContent).not.toContain(doc.title);
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "search_private_documents")).toBe(false);
  await fill(host.querySelector("input")!, "黑洞"); await click("进入");
  expect(invoke).toHaveBeenCalledWith("search_private_documents", { token: "window-only-token", query: "", searchBody: false, showDraftTitles: false });
  await act(async () => host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click());
  expect(invoke).toHaveBeenCalledWith("search_private_documents", { token: "window-only-token", query: "", searchBody: true, showDraftTitles: false });
  await click(doc.title); await fill(host.querySelector("textarea")!, "私密改稿"); await click("关闭并锁上");
  expect(invoke).toHaveBeenCalledWith("save_private_document", { token: "window-only-token",
    edit: { id: doc.id, title: doc.title, body: "私密改稿", expectedTitle: doc.title, expectedBody: doc.body } });
  expect(invoke).toHaveBeenCalledWith("lock_private_panel", { token: "window-only-token" });
  expect(host.textContent).toBe("");
  await hotkey("J"); await fill(host.querySelector("input")!, "黑洞"); await click("进入");
  expect(host.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(false);
});

it("routes a deposit without exposing a title and acknowledges only requests for the same library", async () => {
  await hotkey("H");
  expect(invoke).toHaveBeenCalledWith("deposit_private_document", { libraryId: "sample", documentId: "active" });
  const request = { requestId: "request", documentId: "active", libraryId: "elsewhere" };
  await act(async () => events.get("thoughtrail-private-prepare")!({ payload: request }));
  expect(prepare).not.toHaveBeenCalled();
  await act(async () => events.get("thoughtrail-private-prepare")!({ payload: { ...request, libraryId: "sample" } }));
  expect(prepare).toHaveBeenCalledWith("active");
  expect(invoke).toHaveBeenCalledWith("acknowledge_private_deposit", { requestId: "request", saved: true });
  expect(host.textContent).not.toContain(doc.title);
  await act(async () => events.get("thoughtrail-private-finished")!({ payload: { ...request, libraryId: "sample" } }));
  expect(host.textContent).toBe("");
});

it("vetoes a deposit during composition and locks input until concurrent preparations both finish", async () => {
  const request = { libraryId: "sample", documentId: "active", requestId: "first" };
  const notify = async (event: string, requestId: string) => {
    await act(async () => events.get(event)!({ payload: { ...request, requestId } }));
  };
  window.dispatchEvent(new Event("compositionstart"));
  await notify("thoughtrail-private-prepare", "first");
  expect(prepare).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledWith("acknowledge_private_deposit", { requestId: "first", saved: false });
  window.dispatchEvent(new Event("compositionend"));

  await notify("thoughtrail-private-prepare", "first");
  await notify("thoughtrail-private-prepare", "second");
  await notify("thoughtrail-private-finished", "first");
  const input = () => new Event("beforeinput", { bubbles: true, cancelable: true });
  expect(document.body.dispatchEvent(input())).toBe(false);
  await notify("thoughtrail-private-finished", "second");
  expect(document.body.dispatchEvent(input())).toBe(true);
});

it("retains a conflicting draft until its author explicitly reloads the saved copy", async () => {
  await hotkey("J");
  await fill(host.querySelector("input")!, "黑洞");
  await click("进入");
  await click(doc.title);
  await fill(host.querySelector("textarea")!, "还需要核对的草稿");
  vi.mocked(invoke).mockRejectedValueOnce(new Error("另一扇窗口已修改这篇文档"));
  await click("关闭并锁上");
  expect(host.querySelector("textarea")!.value).toBe("还需要核对的草稿");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("另一扇窗口");
  await click("重新读取已保存版本…");
  await click("保留改动");
  expect(host.querySelector("textarea")!.value).toBe("还需要核对的草稿");
  await click("重新读取已保存版本…");
  await click("确认重新读取");
  expect(host.querySelector("textarea")!.value).toBe(doc.body);
  await click("关闭并锁上");
  expect(host.textContent).toBe("");
});

it("switches title display in the open panel, and saving only a new body preserves the official title", async () => {
  stored.proposedTitle = "当前正文的私密拟题";
  await hotkey("J");
  await fill(host.querySelector("input")!, "黑洞");
  await click("进入");
  await click(doc.title);
  const title = host.querySelector<HTMLInputElement>('input[aria-label="标题"]')!;
  expect(title.value).toBe(doc.title);
  await renderPanel(true);
  expect(title.value).toBe(stored.proposedTitle);
  expect(host.querySelector('nav button')?.textContent?.trim()).toBe(stored.proposedTitle);
  expect(invoke).toHaveBeenCalledWith("search_private_documents", {
    token: "window-only-token", query: "", searchBody: false, showDraftTitles: true,
  });
  await click("保存");
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "save_private_document")).toHaveLength(0);
  await fill(host.querySelector("textarea")!, "变更后的正文");
  expect(title.value).toBe(doc.title);
  await click("关闭并锁上");
  expect(invoke).toHaveBeenCalledWith("save_private_document", { token: "window-only-token", edit: {
    id: doc.id, title: doc.title, body: "变更后的正文", expectedTitle: doc.title, expectedBody: doc.body,
  } });
  expect(stored.title).toBe(doc.title);
  expect(stored.proposedTitle).toBeNull();
});

it("makes an explicitly edited visible proposal the official private title", async () => {
  stored.proposedTitle = "私密拟题原稿";
  await renderPanel(true);
  expect(host.textContent).toBe("");
  await hotkey("J");
  expect(host.textContent).not.toContain(stored.proposedTitle);
  await fill(host.querySelector("input")!, "黑洞");
  await click("进入");
  await click(stored.proposedTitle);
  await fill(host.querySelector<HTMLInputElement>('input[aria-label="标题"]')!, "亲手定下的正式名");
  await click("保存");
  expect(invoke).toHaveBeenCalledWith("save_private_document", { token: "window-only-token", edit: {
    id: doc.id, title: "亲手定下的正式名", body: doc.body, expectedTitle: doc.title,
    expectedBody: doc.body, promoteTitle: true,
  } });
  expect(stored.title).toBe("亲手定下的正式名");
  expect(stored.proposedTitle).toBeNull();
  await click("关闭并锁上");
  expect(host.textContent).toBe("");
});
