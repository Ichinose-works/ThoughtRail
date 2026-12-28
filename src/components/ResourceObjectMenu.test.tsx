// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { MarkdownEditor } from "./MarkdownEditor";
import { ResourceObjectMenu } from "./ResourceObjectMenu";
import { copyImageAssetToClipboard } from "../services/imageClipboard";
import type { ImageAsset } from "../types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../services/imageClipboard", () => ({ copyImageAssetToClipboard: vi.fn() }));
const asset: ImageAsset = { id: "00000000-0000-4000-8000-000000000001", sha256: "a", relativePath: "assets/a.png",
  mimeType: "image/png", sizeBytes: 1, createdAt: 1 };
const missing = "00000000-0000-4000-8000-000000000009";
const source = `前文\n![截图](thoughtrail-asset://${asset.id})\n---\n![缺失](thoughtrail-asset://${missing})\n后文`;
let root: Root, host: HTMLDivElement;
function Fixture() {
  const [value, setValue] = useState(source);
  return <div className="app-shell"><MarkdownEditor documentId="menu" value={value} imageAssets={[asset]} onChange={setValue} ariaLabel="正文" />
    <ResourceObjectMenu /></div>;
}
const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menu"] > *')]
  .map(item => item.getAttribute("role") === "menuitem" ? `${item.textContent}${(item as HTMLButtonElement).disabled ? "（停用）" : ""}` : "—");
async function openMenu(selector: string) {
  const target = host.querySelector<HTMLElement>(selector)!;
  await act(async () => { target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 30 })); });
  return target;
}
const item = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(button => button.textContent === name)!;

beforeEach(async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  // The preview stays in its loading state; the menu does not depend on decoding.
  vi.mocked(invoke).mockImplementation(() => new Promise(() => {}));
  vi.mocked(copyImageAssetToClipboard).mockReset();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root.render(<Fixture />));
  await act(async () => { await Promise.resolve(); });
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("puts copy first in the image menu and separates removal", async () => {
  await openMenu(`.tr-image-preview:not(.tr-image-preview--missing)`);
  expect(menuItems()).toEqual(["复制图片", "选择整个对象", "编辑源码", "—", "删除此处图片"]);
  expect(document.activeElement?.textContent).toBe("复制图片");
  vi.mocked(copyImageAssetToClipboard).mockResolvedValue(undefined);
  await act(async () => { item("复制图片").click(); });
  expect(copyImageAssetToClipboard).toHaveBeenCalledWith(asset, { alt: "截图", width: undefined });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  // A successful copy shows no notice.
  await act(async () => { await Promise.resolve(); });
  expect(document.querySelector(".resource-copy-notice")).toBeNull();
  // Keyboard focus returns to the picture for the next action.
  expect(document.activeElement?.classList.contains("tr-image-preview")).toBe(true);
});

it("explains a failed copy until dismissed", async () => {
  await openMenu(`.tr-image-preview:not(.tr-image-preview--missing)`);
  vi.mocked(copyImageAssetToClipboard).mockRejectedValue(new Error("系统剪贴板拒绝写入。请保持本窗口在前台后重试。"));
  await act(async () => { item("复制图片").click(); });
  const alert = document.querySelector('[role="alert"].resource-copy-notice');
  expect(alert?.textContent).toContain("图片未能复制");
  expect(alert?.textContent).toContain("系统剪贴板拒绝写入");
  await act(async () => { [...alert!.querySelectorAll("button")].find(button => button.textContent === "关闭")!.click(); });
  expect(document.querySelector(".resource-copy-notice")).toBeNull();
});

it("disables copy for an unavailable image and keeps the rule menu unchanged", async () => {
  await openMenu(".tr-image-preview--missing");
  expect(menuItems()).toEqual(["复制图片（停用）", "选择整个对象", "编辑源码", "—", "删除此处图片"]);
  expect(document.activeElement?.textContent).toBe("选择整个对象");
  await act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(document.querySelector('[role="menu"]')).toBeNull();
  await openMenu(".tr-horizontal-rule");
  expect(menuItems()).toEqual(["选择整个对象", "编辑源码", "删除此处分隔线"]);
});
