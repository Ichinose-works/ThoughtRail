// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BackdropPreferences } from "../utils/backdrop";
import { DEFAULT_THEME_PREFERENCES, THEME_PRESETS, type ThemePreferences } from "../utils/themePreferences";
import { BackdropSettings } from "./BackdropSettings";

const services = vi.hoisted(() => ({ importBackdrop: vi.fn(), pruneBackdrops: vi.fn(async (_keep: string | null) => undefined) }));
vi.mock("../services/backdrop", () => services);

const light = { ...DEFAULT_THEME_PREFERENCES, accentColor: "#446c94" };
const dark = { ...light, editorBackground: "#192331", bodyColor: "#e2ddd5", selectionBackground: "#564527" };
const picture = (id: string) => ({ image: id.repeat(64), ratio: 1.5, tones: ["#101010", "#f0f0f0"], palettes: [light, dark] });
let host: HTMLElement, root: Root, current: { picture: BackdropPreferences | null; colors: ThemePreferences };

function Harness({ initial }: { initial: ThemePreferences }) {
  const [preferences, change] = useState<BackdropPreferences | null>(null), [colors, setColors] = useState(initial);
  current = { picture: preferences, colors };
  return <BackdropSettings backdrop={{ preferences, change, url: preferences && "blob:x", error: null }} colors={colors} onColorsChange={setColors} />;
}
const button = (name: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent)!.endsWith(name))!;
const click = (name: string) => act(async () => button(name).click());
const choose = (id: string) => act(async () => {
  services.importBackdrop.mockResolvedValueOnce(picture(id));
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "x.png", { type: "image/png" })] });
  input.dispatchEvent(new Event("change", { bubbles: true }));
});

beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("steps aside for a built-in theme and comes back with the colours it was left with", async () => {
  await act(async () => root.render(<Harness initial={DEFAULT_THEME_PREFERENCES} />));
  await choose("a");
  expect(current).toMatchObject({ colors: light, picture: { on: true, paper: true } });
  await click("深色"); await click("正文垫纸"); await click("暖纸");
  expect(current).toMatchObject({ colors: THEME_PRESETS[1].colors, picture: { on: false, paper: false } });
  await click("图片");
  expect(current).toMatchObject({ colors: dark, picture: { on: true, paper: false } });
});

it("brings a replaced or removed picture back, and deletes files only when the settings are left", async () => {
  await act(async () => root.render(<Harness initial={dark} />));
  await choose("a");
  expect(current.colors).toEqual(dark);
  await click("点缀色"); await choose("b");
  expect(current.picture!.image).toBe("b".repeat(64));
  await click("撤销");
  expect(current).toMatchObject({ colors: light, picture: { image: "a".repeat(64) } });
  await click("移除");
  expect(current.picture).toBeNull();
  await click("撤销");
  expect(current.picture!.image).toBe("a".repeat(64));
  expect(services.pruneBackdrops).not.toHaveBeenCalled();
  await act(async () => root.render(null));
  expect(services.pruneBackdrops).toHaveBeenCalledExactlyOnceWith("a".repeat(64));
});

it("keeps a picture that arrives after the settings were left, and only then deletes the old one", async () => {
  await act(async () => root.render(<Harness initial={DEFAULT_THEME_PREFERENCES} />));
  await choose("a"); await click("移除"); await click("撤销");
  let arrive!: (value: ReturnType<typeof picture>) => void;
  services.importBackdrop.mockReturnValueOnce(new Promise(resolve => { arrive = resolve; }));
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { configurable: true, value: [new File(["x"], "x.png", { type: "image/png" })] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => root.render(null));
  expect(services.pruneBackdrops).not.toHaveBeenCalled();
  await act(async () => arrive(picture("b")));
  expect(services.pruneBackdrops).toHaveBeenCalledExactlyOnceWith("b".repeat(64));
});
