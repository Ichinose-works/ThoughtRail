// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEditorSearchShortcuts } from "./useEditorSearchShortcuts";
import { EDITOR_SEARCH_EVENT, dispatchEditorSearchRequest } from "../utils/editorSearch";

let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
function mount() {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const onFlowSearch = vi.fn();
  let active = true, flow = false, blocked = false;
  function Probe() { useEditorSearchShortcuts({ active, flow, blocked: () => blocked, onFlowSearch }); return <input />; }
  const render = async (next: { active?: boolean; flow?: boolean; blocked?: boolean } = {}) => {
    active = next.active ?? active; flow = next.flow ?? flow; blocked = next.blocked ?? blocked;
    await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  };
  return { render, onFlowSearch, host };
}
function press(key: string, overrides: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, ctrlKey: true, bubbles: true, cancelable: true, ...overrides });
  document.querySelector("input")!.dispatchEvent(event); return event;
}
describe("window-owned editor search shortcuts", () => {
  it("routes exact Ctrl+F/H once under StrictMode and changes to the flow route on view switches", async () => {
    const probe = mount(); await probe.render();
    const listener = vi.fn(); window.addEventListener(EDITOR_SEARCH_EVENT, listener);
    try {
      expect(press("f").defaultPrevented).toBe(true); expect(press("h").defaultPrevented).toBe(true);
      expect(listener.mock.calls.map(([event]) => event.detail.action)).toEqual(["find", "replace"]);
      expect(probe.onFlowSearch).not.toHaveBeenCalled();
      await probe.render({ flow: true });
      press("f"); press("h");
      expect(probe.onFlowSearch.mock.calls).toEqual([["find"], ["replace"]]);
      expect(listener).toHaveBeenCalledTimes(2);
      dispatchEditorSearchRequest("find"); expect(probe.onFlowSearch).toHaveBeenCalledTimes(3);
    } finally { window.removeEventListener(EDITOR_SEARCH_EVENT, listener); }
  });
  it("keeps IME, library search and other key combinations out of the editor route", async () => {
    const probe = mount(); await probe.render({ flow: true });
    for (const extra of [{ shiftKey: true }, { altKey: true }, { metaKey: true }, { isComposing: true }, { ctrlKey: false }])
      expect(press("f", extra).defaultPrevented).toBe(false);
    expect(probe.onFlowSearch).not.toHaveBeenCalled();
  });
  it("does not route during modal, safe-close or missing-document states", async () => {
    const probe = mount(); await probe.render({ flow: true });
    const modal = document.createElement("div"); modal.setAttribute("role", "dialog"); modal.setAttribute("aria-modal", "true"); document.body.append(modal);
    expect(press("f").defaultPrevented).toBe(false); modal.remove();
    await probe.render({ blocked: true }); expect(press("h").defaultPrevented).toBe(false);
    await probe.render({ blocked: false, active: false }); expect(press("f").defaultPrevented).toBe(false);
    expect(probe.onFlowSearch).not.toHaveBeenCalled();
  });
});
