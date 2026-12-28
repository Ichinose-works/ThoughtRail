// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useDocumentSelectionDismissal } from "./useDocumentSelectionDismissal";

let root: Root;
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
async function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const dismiss = vi.fn(), editorPointer = vi.fn();
  function Probe() {
    useDocumentSelectionDismissal(true, dismiss);
    return <div className="app-shell"><div className="cm-content" contentEditable onPointerDown={editorPointer} />
      <aside className="sidebar"><button data-reorder-kind="document">文档</button><div data-blank /></aside>
      <button>批量操作</button><div role="menu"><span>菜单</span></div>
      <div className="floating-search-panel"><span>搜索</span></div><input /><div data-scroll /></div>;
  }
  await act(async () => root.render(<Probe />));
  const press = async (selector: string, options: MouseEventInit = {}) => {
    const event = new MouseEvent("pointerdown", { bubbles: true, cancelable: true, button: 0, ...options });
    await act(async () => { host.querySelector(selector)!.dispatchEvent(event); }); return event;
  };
  return { host, dismiss, editorPointer, press };
}
it("clears selection on editor/blank input without consuming pointer placement", async () => {
  const p = await mount();
  expect((await p.press(".cm-content")).defaultPrevented).toBe(false);
  expect(p.editorPointer).toHaveBeenCalledTimes(1); expect(p.dismiss).toHaveBeenCalledTimes(1);
  await p.press("[data-blank]"); expect(p.dismiss).toHaveBeenCalledTimes(2);
});
it("preserves modifiers, controls, menus, panels, drags and native scrollbar hits", async () => {
  const p = await mount();
  for (const selector of ["button", "[role=menu] span", ".floating-search-panel span", "input"]) await p.press(selector);
  for (const key of ["ctrlKey", "altKey", "shiftKey", "metaKey"]) await p.press(".cm-content", { [key]: true });
  p.host.querySelector("button")!.classList.add("is-dragging"); await p.press("[data-blank]");
  p.host.querySelector("button")!.classList.remove("is-dragging");
  const scroller = p.host.querySelector<HTMLElement>("[data-scroll]")!;
  Object.defineProperties(scroller, { offsetWidth: { value: 200 }, clientWidth: { value: 185 },
    offsetHeight: { value: 200 }, clientHeight: { value: 200 } });
  scroller.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 }) as DOMRect;
  await p.press("[data-scroll]", { clientX: 192, clientY: 70 });
  expect(p.dismiss).not.toHaveBeenCalled();
  await p.press("[data-scroll]", { clientX: 100, clientY: 70 }); expect(p.dismiss).toHaveBeenCalledOnce();
});
