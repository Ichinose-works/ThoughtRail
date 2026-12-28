// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ShortcutSettingsDialog } from "./ShortcutSettingsDialog";
import { DEFAULT_SHORTCUT_PREFERENCES } from "../utils/shortcutPreferences";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const action = (label: string) => {
  const button = [...container.querySelectorAll<HTMLButtonElement>("button")].find(item => item.getAttribute("aria-label") === label || item.textContent === label);
  expect(button, label).toBeTruthy();
  return button!;
};

it("captures and saves folder bindings with the existing command settings, refusing conflicts", async () => {
  const onSave = vi.fn();
  const onSaveFolderMoveBindings = vi.fn();
  await act(async () => root.render(<ShortcutSettingsDialog embedded libraryId="library-a"
    preferences={DEFAULT_SHORTCUT_PREFERENCES} onSave={onSave} onClose={vi.fn()}
    folderMoveTargets={[{ folderId: "folder-a", operation: "library", label: "想法库 / 改名仍有效" }]}
    onSaveFolderMoveBindings={onSaveFolderMoveBindings} />));
  await act(async () => action("修改想法库 / 改名仍有效移动快捷键").click());
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", ctrlKey: true, bubbles: true })));
  expect(action("保存").disabled).toBe(true);
  expect(container.textContent).toContain("冲突");
  await act(async () => action("修改想法库 / 改名仍有效移动快捷键").click());
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "1", code: "Digit1", ctrlKey: true, altKey: true, bubbles: true })));
  expect(action("保存").disabled).toBe(false);
  await act(async () => action("保存").click());
  expect(onSaveFolderMoveBindings).toHaveBeenCalledExactlyOnceWith([
    { libraryId: "library-a", folderId: "folder-a", operation: "library", shortcut: "Ctrl+Alt+1" }
  ]);
  expect(onSave).toHaveBeenCalledExactlyOnceWith(DEFAULT_SHORTCUT_PREFERENCES);
});

it("retains a missing target for explicit removal without silently redirecting it", async () => {
  const save = vi.fn();
  await act(async () => root.render(<ShortcutSettingsDialog embedded libraryId="library-a"
    preferences={DEFAULT_SHORTCUT_PREFERENCES} onSave={vi.fn()} onClose={vi.fn()}
    folderMoveBindings={[{ libraryId: "library-a", folderId: "missing", operation: "aggregate", shortcut: "Ctrl+Alt+2" }]}
    onSaveFolderMoveBindings={save} />));
  expect(container.textContent).toContain("目标已不存在");
  expect(action("修改已失效的文件夹（missing）移动快捷键").disabled).toBe(true);
  await act(async () => action("解除已失效的文件夹（missing）快捷键").click());
  await act(async () => action("保存").click());
  expect(save).toHaveBeenCalledExactlyOnceWith([]);
});
