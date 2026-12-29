// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_THEME_PREFERENCES, THEME_PRESETS } from "../utils/themePreferences";
import { ThemeSettings } from "./ThemeSettings";

let host: HTMLElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const color = (label: string, value: string) => act(async () => {
  const input = host.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

it("applies a preset with one click", async () => {
  const change = vi.fn();
  await act(async () => root.render(<ThemeSettings preferences={DEFAULT_THEME_PREFERENCES} onChange={change} />));
  const names = [...host.querySelectorAll('[aria-label="内置主题"] button')];
  expect(names.map(item => [item.textContent?.slice(1), item.getAttribute("aria-pressed")])).toEqual([["深蓝轨道", "true"], ["暖纸", "false"], ["雾蓝", "false"]]);
  await act(async () => (names[0] as HTMLElement).click()); expect(change).not.toHaveBeenCalled();
  await act(async () => (names[1] as HTMLElement).click());
  expect(change).toHaveBeenCalledExactlyOnceWith(THEME_PRESETS[1].colors);
});

it("applies readable colours at once and holds back ones that would hide the text", async () => {
  const change = vi.fn();
  await act(async () => root.render(<ThemeSettings preferences={DEFAULT_THEME_PREFERENCES} onChange={change} />));
  await color("文字", "#f0f0f0");
  expect(change).not.toHaveBeenCalled();
  expect(host.querySelector('[role="alert"]')!.textContent).toMatch(/对比度/);
  await color("文字", "#101010");
  expect(change).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_THEME_PREFERENCES, bodyColor: "#101010" });
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
