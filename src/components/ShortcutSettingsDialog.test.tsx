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

const press = (key: string, code: string, extra: KeyboardEventInit = {}) =>
  act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key, code, ctrlKey: true, bubbles: true, ...extra })); });

it("saves a new binding as soon as it is pressed, and nothing while it clashes", async () => {
  const onSave = vi.fn();
  const onSaveFolderMoveBindings = vi.fn();
  await act(async () => root.render(<ShortcutSettingsDialog embedded libraryId="library-a"
    preferences={DEFAULT_SHORTCUT_PREFERENCES} onSave={onSave} onClose={vi.fn()}
    folderMoveTargets={[{ folderId: "folder-a", operation: "library", label: "想法库 / 改名仍有效" }]}
    onSaveFolderMoveBindings={onSaveFolderMoveBindings} />));
  await act(async () => action("修改想法库 / 改名仍有效移动快捷键").click());
  await press("b", "KeyB");
  expect(container.textContent).toContain("冲突");
  expect(onSaveFolderMoveBindings).not.toHaveBeenCalled(); expect(onSave).not.toHaveBeenCalled();
  await act(async () => action("修改想法库 / 改名仍有效移动快捷键").click());
  await press("1", "Digit1", { altKey: true });
  expect(onSaveFolderMoveBindings).toHaveBeenCalledExactlyOnceWith([
    { libraryId: "library-a", folderId: "folder-a", operation: "library", shortcut: "Ctrl+Alt+1" }
  ]);
  expect(onSave).toHaveBeenCalledExactlyOnceWith(DEFAULT_SHORTCUT_PREFERENCES);
});

it("finds a command by name or key, and can take back a reset", async () => {
  const mine = { ...DEFAULT_SHORTCUT_PREFERENCES, polish: "Ctrl+Alt+9" };
  let saved = mine;
  const render = () => root.render(<ShortcutSettingsDialog embedded preferences={saved} onClose={vi.fn()} onSave={next => { saved = next; }} />);
  await act(async () => render());
  const filter = container.querySelector<HTMLInputElement>('[aria-label="查找快捷键"]')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "alt+9"); filter.dispatchEvent(new Event("input", { bubbles: true })); });
  expect([...container.querySelectorAll(".shortcut-row strong")].map(item => item.textContent)).toEqual(["润色"]);
  await act(async () => action("恢复默认").click()); await act(async () => render());
  expect(saved.polish).toBe(DEFAULT_SHORTCUT_PREFERENCES.polish);
  await act(async () => action("撤销").click()); await act(async () => render());
  expect(saved.polish).toBe("Ctrl+Alt+9");
});

it("retains a missing target for explicit removal without silently redirecting it", async () => {
  const save = vi.fn();
  await act(async () => root.render(<ShortcutSettingsDialog embedded libraryId="library-a"
    preferences={DEFAULT_SHORTCUT_PREFERENCES} onSave={vi.fn()} onClose={vi.fn()}
    folderMoveBindings={[{ libraryId: "library-a", folderId: "missing", operation: "aggregate", shortcut: "Ctrl+Alt+2" }]}
    onSaveFolderMoveBindings={save} />));
  expect(container.textContent).toContain("文件夹已不存在");
  expect(action("修改已失效的文件夹（missing）移动快捷键").disabled).toBe(true);
  await act(async () => action("解除已失效的文件夹（missing）快捷键").click());
  expect(save).toHaveBeenCalledExactlyOnceWith([]);
});
