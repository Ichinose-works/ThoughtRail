// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCycleTabShortcut } from "./useCycleTabShortcut";
import { orderedDocumentTabIds } from "../utils/windowState";

let root: Root;
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  await act(async () => root?.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals();
});
async function mount() {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  let state = { enabled: true, tabIds: ["preview", "a", "b"], activeTabId: "b" as string | null,
    nextShortcut: "Ctrl+Tab", previousShortcut: "Ctrl+Shift+Tab", busy: false };
  const onActivate = vi.fn<(id: string) => Promise<unknown> | void>();
  const onError = vi.fn();
  function Probe() {
    useCycleTabShortcut({ ...state, blocked: () => state.busy, onActivate, onError }); return <input />;
  }
  const render = async (patch: Partial<typeof state> = {}) => {
    state = { ...state, ...patch };
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  };
  const press = async (extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { code: "Tab", key: "Tab", ctrlKey: true,
      bubbles: true, cancelable: true, ...extra });
    await act(async () => { host.firstElementChild!.dispatchEvent(event); }); return event;
  };
  await render(); return { render, press, onActivate, onError };
}

it("follows actual preview/pinned order, wrapping in either direction without a close or reorder", async () => {
  const ids = orderedDocumentTabIds("preview", ["a", "gone", "b"], new Map(["preview", "a", "b"].map(id => [id, {}])));
  expect(ids).toEqual(["preview", "a", "b"]);
  expect(orderedDocumentTabIds("a", ["a", "b"], new Map([["a", {}], ["b", {}]]))).toEqual(["a", "b"]);
  const probe = await mount();
  await probe.render({ tabIds: ids, activeTabId: "preview" });
  expect((await probe.press()).defaultPrevented).toBe(true);
  expect(probe.onActivate).toHaveBeenLastCalledWith("a");
  await probe.render({ activeTabId: "a" });
  await probe.press({ shiftKey: true }); expect(probe.onActivate).toHaveBeenLastCalledWith("preview");
  await probe.render({ activeTabId: "a" });
  await probe.press(); expect(probe.onActivate).toHaveBeenLastCalledWith("b");
  expect(ids).toEqual(["preview", "a", "b"]);
});

it("does not navigate during IME, a modal, saving, held repetition or disabled mode", async () => {
  const p = await mount();
  expect((await p.press({ isComposing: true })).defaultPrevented).toBe(false);
  await p.press({ repeat: true }); await p.render({ busy: true }); await p.press();
  await p.render({ busy: false, enabled: false }); await p.press();
  await p.render({ enabled: true });
  const modal = document.createElement("div"); modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true"); document.body.append(modal);
  await p.press(); expect(p.onActivate).not.toHaveBeenCalled(); modal.remove();
  await p.render({ nextShortcut: "Ctrl+Alt+N" }); await p.press();
  await p.press({ code: "KeyN", key: "n", altKey: true });
  expect(p.onActivate).toHaveBeenCalledTimes(1);
});

it("waits for the original activation result and reports failures without a second navigation", async () => {
  const p = await mount();
  let reject!: (error: unknown) => void;
  p.onActivate.mockImplementationOnce(() => new Promise((_resolve, no) => { reject = no; }));
  await p.press(); await p.press(); expect(p.onActivate).toHaveBeenCalledTimes(1);
  await act(async () => reject(new Error("保存失败")));
  expect(p.onError).toHaveBeenCalledTimes(1);
  await p.press(); expect(p.onActivate).toHaveBeenCalledTimes(2);
});
