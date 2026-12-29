// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ask, AskHost, askText, tell } from "./AskDialog";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLDivElement, root: Root, opener: HTMLButtonElement;
const dialog = () => document.querySelector<HTMLElement>(".ask-dialog");
const button = (label: string) => [...dialog()!.querySelectorAll("button")].find(item => item.textContent === label)!;
const press = (key: string, init: KeyboardEventInit = {}) => act(async () => {
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }));
});
async function open<T>(start: () => Promise<T>) {
  const settled = vi.fn();
  await act(async () => { void start().then(settled); });
  return settled;
}
const type = (value: string) => act(async () => {
  const input = dialog()!.querySelector("input")!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(async () => {
  opener = document.body.appendChild(document.createElement("button")); opener.focus();
  host = document.body.appendChild(document.createElement("div")); root = createRoot(host);
  await act(async () => root.render(<AskHost />));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); opener.remove(); vi.restoreAllMocks(); });

it("answers once, hands the focus back and starts on the safe side of something destructive", async () => {
  const settled = await open(() => ask({ title: "删除？", confirm: "删除", danger: true }));
  expect(document.activeElement).toBe(button("取消"));
  await act(async () => button("删除").click());
  expect(settled).toHaveBeenCalledExactlyOnceWith(true);
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(opener);
});

it("closes on Escape ahead of the panel underneath, but not while composing", async () => {
  const under = vi.fn(); window.addEventListener("keydown", under);
  const settled = await open(() => ask({ title: "继续？" }));
  await press("Escape", { isComposing: true });
  expect(dialog()).not.toBeNull(); under.mockClear();
  await press("Escape");
  expect(settled).toHaveBeenCalledExactlyOnceWith(false); expect(under).not.toHaveBeenCalled();
  window.removeEventListener("keydown", under);
});

it("takes a checked line of text; Enter during composition does not submit", async () => {
  const settled = await open(() => askText({ title: "多少篇？", initial: "20", check: text => /^\d+$/.test(text) ? null : "请输入整数" }));
  await type("二十");
  expect(dialog()!.textContent).toContain("请输入整数"); expect(button("确定").disabled).toBe(true);
  await type(" 30 "); await press("Enter", { isComposing: true });
  expect(settled).not.toHaveBeenCalled();
  await press("Enter");
  expect(settled).toHaveBeenCalledExactlyOnceWith("30");
});

it("asks one thing at a time", async () => {
  const first = await open(() => ask({ title: "第一问" })), second = await open(() => tell("第二件"));
  expect(dialog()!.textContent).toContain("第一问");
  await act(async () => button("确定").click());
  expect(first).toHaveBeenCalledOnce(); expect(second).not.toHaveBeenCalled();
  expect([...dialog()!.querySelectorAll("button")].map(item => item.textContent)).toEqual(["知道了"]);
  await act(async () => button("知道了").click());
  expect(second).toHaveBeenCalledOnce();
});
