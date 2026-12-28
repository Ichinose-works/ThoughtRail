// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCloseTabShortcut } from "./useCloseTabShortcut";

let root: Root;
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  let state = { enabled: true, activeTabId: "draft-a" as string | null, shortcut: "Ctrl+W", busy: false };
  const onClose = vi.fn();
  function Probe() {
    useCloseTabShortcut({ ...state, blocked: () => state.busy, onClose });
    return <div contentEditable suppressContentEditableWarning>尚未保存的正文</div>;
  }
  const render = async (next: Partial<typeof state> = {}) => {
    state = { ...state, ...next };
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  };
  const press = (extra: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: "w", code: "KeyW", ctrlKey: true, bubbles: true, cancelable: true, ...extra
    });
    host.firstElementChild!.dispatchEvent(event);
    return event;
  };
  return { render, press, onClose };
}

it("routes the current tab once from editor focus under StrictMode, using the latest document", async () => {
  const probe = mount();
  await probe.render();
  expect(probe.press().defaultPrevented).toBe(true);
  expect(probe.onClose.mock.calls).toEqual([["draft-a"]]);
  await probe.render({ activeTabId: "preview-b" });
  probe.press();
  expect(probe.onClose.mock.calls).toEqual([["draft-a"], ["preview-b"]]);
  await probe.render({ activeTabId: null });
  expect(probe.press().defaultPrevented).toBe(true);
  expect(probe.onClose).toHaveBeenCalledTimes(2);
});

it("does not close during saving, repeated keydown, IME or modal editing", async () => {
  const probe = mount();
  await probe.render({ busy: true });
  expect(probe.press().defaultPrevented).toBe(true);
  await probe.render({ busy: false });
  expect(probe.press({ repeat: true }).defaultPrevented).toBe(true);
  expect(probe.press({ isComposing: true }).defaultPrevented).toBe(false);
  expect(probe.press({ key: "Process" }).defaultPrevented).toBe(false);
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true");
  document.body.append(modal);
  expect(probe.press().defaultPrevented).toBe(false);
  expect(probe.onClose).not.toHaveBeenCalled();
});

it("leaves disabled modes alone and follows customized exact bindings", async () => {
  const probe = mount();
  await probe.render({ enabled: false });
  expect(probe.press().defaultPrevented).toBe(false);
  expect(probe.onClose).not.toHaveBeenCalled();
  await probe.render({ enabled: true, shortcut: "Ctrl+Alt+W" });
  expect(probe.press().defaultPrevented).toBe(false);
  expect(probe.press({ altKey: true, shiftKey: true }).defaultPrevented).toBe(false);
  expect(probe.press({ altKey: true }).defaultPrevented).toBe(true);
  expect(probe.onClose.mock.calls).toEqual([["draft-a"]]);
});
