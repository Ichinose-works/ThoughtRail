import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  findFolderMoveShortcutBinding,
  getFolderMoveShortcutId,
  loadFolderMoveShortcutBindings,
  loadShortcutPreferences,
  persistFolderMoveShortcutBindings,
  persistShortcutPreferences,
  previewShortcutReleasedByKeyboardEvent,
  shortcutFromKeyboardEvent,
  shortcutToCodeMirrorKey,
  validateFolderMoveShortcutBindings,
  type FolderMoveShortcutBinding,
  validateShortcutPreferences
} from "./shortcutPreferences";

function keyboardEvent(overrides: Partial<KeyboardEvent>): KeyboardEvent {
  return {
    altKey: false,
    code: "KeyA",
    ctrlKey: false,
    isComposing: false,
    key: "a",
    metaKey: false,
    shiftKey: false,
    ...overrides
  } as KeyboardEvent;
}

describe("shortcutPreferences", () => {
  it("captures tab cycling and adds word/tab defaults without overriding existing custom keys", () => {
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "Tab", key: "Tab", ctrlKey: true, shiftKey: true })))
      .toBe("Ctrl+Shift+Tab");
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "", key: "Tab", ctrlKey: true }))).toBe("Ctrl+Tab");
    const old: Partial<typeof DEFAULT_SHORTCUT_PREFERENCES> = {
      ...DEFAULT_SHORTCUT_PREFERENCES, focusSearch: "Ctrl+Tab", polish: "Ctrl+ArrowLeft"
    };
    delete old.nextDocumentTab; delete old.moveWordLeft;
    const loaded = loadShortcutPreferences({ getItem: () => JSON.stringify(old) });
    expect(loaded.focusSearch).toBe("Ctrl+Tab"); expect(loaded.polish).toBe("Ctrl+ArrowLeft");
    expect(validateShortcutPreferences(loaded)).toEqual({});
    expect(loaded.nextDocumentTab).not.toBe("Ctrl+Tab"); expect(loaded.moveWordLeft).not.toBe("Ctrl+ArrowLeft");
  });
  it("adds Ctrl+W without replacing an older custom binding and checks conflicts", () => {
    expect(DEFAULT_SHORTCUT_PREFERENCES.closeDocumentTab).toBe("Ctrl+W");
    const old = { ...DEFAULT_SHORTCUT_PREFERENCES, focusSearch: "Ctrl+W", polish: "Ctrl+Alt+R" } as Partial<typeof DEFAULT_SHORTCUT_PREFERENCES>;
    delete old.closeDocumentTab; delete old.openFlow;
    const loaded = loadShortcutPreferences({ getItem: () => JSON.stringify(old) });
    expect(loaded.focusSearch).toBe("Ctrl+W");
    expect(loaded.closeDocumentTab).toBe("Ctrl+Alt+W");
    expect([loaded.polish, loaded.openFlow]).toEqual(["Ctrl+Alt+R", "Ctrl+Alt+Shift+R"]);
    expect(validateShortcutPreferences(loaded)).toEqual({});
    expect(validateShortcutPreferences({ ...loaded, closeDocumentTab: "Ctrl+W" }).closeDocumentTab).toContain("冲突");
  });
  it("adds editable line/strike defaults and recognizes arrows without accepting plain symbol commands", () => {
    expect(shortcutFromKeyboardEvent(keyboardEvent({ key: "ArrowUp", code: "ArrowUp", ctrlKey: true }))).toBe("Ctrl+ArrowUp");
    expect(shortcutToCodeMirrorKey(DEFAULT_SHORTCUT_PREFERENCES.moveLineDown)).toBe("Ctrl-Shift-ArrowDown");
    expect(DEFAULT_SHORTCUT_PREFERENCES.strike).toBe("Ctrl+Shift+X");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, strike: "Shift+~" }).strike).toBeTruthy();
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, moveLineUp: "Ctrl+B" }).moveLineUp).toContain("冲突");
  });

  it("preserves older custom choices when a newly added default is already occupied", () => {
    const old = { ...DEFAULT_SHORTCUT_PREFERENCES, polish: "Ctrl+Shift+X" } as Partial<typeof DEFAULT_SHORTCUT_PREFERENCES>;
    delete old.strike; delete old.moveLineUp; delete old.moveLineDown;
    const loaded = loadShortcutPreferences({ getItem: () => JSON.stringify(old) });
    expect(loaded.polish).toBe("Ctrl+Shift+X");
    expect(loaded.strike).not.toBe(loaded.polish);
    expect(validateShortcutPreferences(loaded)).toEqual({});
  });
  it("recognizes F2 from Windows input with an empty code while retaining IME and physical-key guards", () => {
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "", key: "F2" }))).toBe("F2");
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "Unidentified", key: "F2" }))).toBe("F2");
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "", key: "F2", isComposing: true }))).toBeNull();
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "KeyA", key: "F2" }))).toBe("A");
  });
  it("uses physical key codes so IME output does not change a shortcut", () => {
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "KeyT", key: "Process", ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "KeyT", key: "て", ctrlKey: true, shiftKey: true }))).toBe("Ctrl+Shift+T");
    expect(shortcutFromKeyboardEvent(keyboardEvent({ code: "AltLeft", key: "Alt", altKey: true }))).toBe("Alt");
  });

  it("rejects duplicates, OS/IME reservations and common destructive conflicts", () => {
    expect(validateShortcutPreferences(DEFAULT_SHORTCUT_PREFERENCES)).toEqual({});
    const duplicate = { ...DEFAULT_SHORTCUT_PREFERENCES, polish: "Ctrl+Shift+T" };
    expect(validateShortcutPreferences(duplicate).polish).toContain("冲突");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, editTitle: "Alt+F4" }).editTitle).toContain("保留");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, editTitle: "F7" }).editTitle).toContain("输入法");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, polish: "Ctrl+V" }).polish).toContain("编辑");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, redo: "Ctrl+A" }).redo).toContain("编辑");
    expect(validateShortcutPreferences({ ...DEFAULT_SHORTCUT_PREFERENCES, previewGuide: "Space" }).previewGuide).toContain("Alt");
  });

  it("falls back atomically when stored settings are corrupt", () => {
    const storage = { getItem: () => JSON.stringify({ polish: "Ctrl+Shift+T" }) };
    expect(loadShortcutPreferences(storage)).toEqual(DEFAULT_SHORTCUT_PREFERENCES);
    expect(loadShortcutPreferences({ getItem: () => "{" })).toEqual(DEFAULT_SHORTCUT_PREFERENCES);
    expect(loadShortcutPreferences({ getItem: () => { throw new Error("blocked"); } })).toEqual(
      DEFAULT_SHORTCUT_PREFERENCES
    );
    expect(loadShortcutPreferences(null)).toEqual(DEFAULT_SHORTCUT_PREFERENCES);
  });

  it("does not let unavailable browser storage break shortcut editing", () => {
    expect(() => persistShortcutPreferences(DEFAULT_SHORTCUT_PREFERENCES, {
      setItem: () => { throw new Error("quota exceeded"); }
    })).not.toThrow();
    expect(() => persistShortcutPreferences(DEFAULT_SHORTCUT_PREFERENCES, null)).not.toThrow();
  });

  it("ends preview only when a key belonging to its shortcut is released", () => {
    expect(previewShortcutReleasedByKeyboardEvent("Alt", keyboardEvent({
      code: "AltLeft",
      key: "Alt"
    }))).toBe(true);
    expect(previewShortcutReleasedByKeyboardEvent("Alt", keyboardEvent({
      code: "KeyA",
      key: "a"
    }))).toBe(false);
    expect(previewShortcutReleasedByKeyboardEvent("Ctrl+K", keyboardEvent({
      code: "ControlLeft",
      key: "Control"
    }))).toBe(true);
    expect(previewShortcutReleasedByKeyboardEvent("Ctrl+K", keyboardEvent({
      code: "KeyK",
      key: "k"
    }))).toBe(true);
    expect(previewShortcutReleasedByKeyboardEvent("Ctrl+K", keyboardEvent({
      code: "ShiftLeft",
      key: "Shift"
    }))).toBe(false);
    expect(previewShortcutReleasedByKeyboardEvent("Ctrl+K", keyboardEvent({
      code: "KeyK",
      isComposing: true,
      key: "Process"
    }))).toBe(false);
  });

  it("converts display bindings for CodeMirror", () => {
    expect(shortcutToCodeMirrorKey("Ctrl+Shift+B")).toBe("Ctrl-Shift-b");
    expect(shortcutToCodeMirrorKey("Ctrl+`")).toBe("Ctrl-`");
    expect(DEFAULT_SHORTCUT_PREFERENCES.redo).toBe("Ctrl+Y");
    expect(DEFAULT_SHORTCUT_PREFERENCES.alternateRedo).toBe("Ctrl+Shift+Z");
    expect(DEFAULT_SHORTCUT_PREFERENCES.switchLibrary).toBe("Ctrl+Shift+P");
    expect(validateShortcutPreferences({
      ...DEFAULT_SHORTCUT_PREFERENCES,
      alternateRedo: "Ctrl+Y"
    }).alternateRedo).toContain("冲突");
  });
});

describe("folder move shortcut preferences", () => {
  function binding(overrides: Partial<FolderMoveShortcutBinding> = {}): FolderMoveShortcutBinding {
    return { libraryId: "library-a", folderId: "folder-a", operation: "library", shortcut: "Ctrl+Alt+1", ...overrides };
  }

  it("persists destinations by library, stable folder ID and operation rather than name", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } };
    const ordinary = binding();
    const aggregate = binding({ operation: "aggregate", shortcut: "Ctrl+Alt+2" });
    persistFolderMoveShortcutBindings("library-a", [ordinary, aggregate], storage);
    persistFolderMoveShortcutBindings("library-b", [binding({ libraryId: "library-b", folderId: "folder-b" })], storage);
    expect(loadFolderMoveShortcutBindings("library-a", storage)).toEqual([ordinary, aggregate]);
    expect(loadFolderMoveShortcutBindings("library-b", storage)).toEqual([binding({ libraryId: "library-b", folderId: "folder-b" })]);
    expect(getFolderMoveShortcutId(ordinary)).not.toBe(getFolderMoveShortcutId(aggregate));
    expect([...data.values()].every(value => !value.includes("label"))).toBe(true);
  });

  it("keeps a deleted target for explanation without needing a current folder list", () => {
    const missing = binding({ folderId: "deleted-folder" });
    const saved = JSON.stringify({ version: 1, libraryId: "library-a", bindings: [missing] });
    expect(loadFolderMoveShortcutBindings("library-a", { getItem: () => saved })).toEqual([missing]);
  });

  it("falls back safely for foreign-library, corrupt, old and oversized persisted data", () => {
    const values = ["{", JSON.stringify({ version: 0, libraryId: "library-a", bindings: [binding()] }),
      JSON.stringify({ version: 1, libraryId: "library-b", bindings: [binding()] }),
      JSON.stringify({ version: 1, libraryId: "library-a", bindings: [binding({ libraryId: "library-b" })] }),
      JSON.stringify({ version: 1, libraryId: "library-a", bindings: Array.from({ length: 257 }, () => binding()) }),
      " ".repeat(131_073)];
    for (const saved of values) expect(loadFolderMoveShortcutBindings("library-a", { getItem: () => saved })).toEqual([]);
    expect(loadFolderMoveShortcutBindings("library-a", { getItem: () => { throw new Error("blocked"); } })).toEqual([]);
    expect(() => persistFolderMoveShortcutBindings("library-a", [binding()], { setItem: () => { throw new Error("full"); } })).not.toThrow();
    const setItem = vi.fn();
    persistFolderMoveShortcutBindings("library-a", [binding({ libraryId: "library-b" })], { setItem });
    expect(setItem).not.toHaveBeenCalled();
  });

  it("shares conflicts with existing commands and refuses editor, system, IME and malformed bindings", () => {
    for (const shortcut of ["Ctrl+N", "Ctrl+B", "Ctrl+V", "Ctrl+Y", "Ctrl+ArrowLeft", "Ctrl+Shift+ArrowRight",
      "Ctrl+Tab", "Alt+F4", "Ctrl+Space", "F7", "Alt", "Shift+X", "Ctrl+Unrecognized"]) {
      const candidate = binding({ shortcut });
      expect(validateFolderMoveShortcutBindings([candidate], DEFAULT_SHORTCUT_PREFERENCES)[getFolderMoveShortcutId(candidate)], shortcut).toBeTruthy();
    }
    expect(validateFolderMoveShortcutBindings([binding()], DEFAULT_SHORTCUT_PREFERENCES)).toEqual({});
    expect(validateFolderMoveShortcutBindings([binding()], { ...DEFAULT_SHORTCUT_PREFERENCES, polish: "Ctrl+Alt+1" })["library:folder-a"]).toContain("冲突");
  });

  it("rejects duplicate target or key bindings and recognizes valid events without intercepting IME", () => {
    const one = binding();
    const two = binding({ folderId: "folder-b" });
    expect(Object.keys(validateFolderMoveShortcutBindings([one, two], DEFAULT_SHORTCUT_PREFERENCES))).toHaveLength(2);
    expect(validateFolderMoveShortcutBindings([one, binding({ shortcut: "Ctrl+Alt+2" })], DEFAULT_SHORTCUT_PREFERENCES)[getFolderMoveShortcutId(one)]).toContain("一个快捷键");
    const key = keyboardEvent({ code: "Digit1", key: "1", ctrlKey: true, altKey: true });
    expect(findFolderMoveShortcutBinding(key, [one], DEFAULT_SHORTCUT_PREFERENCES)).toEqual(one);
    expect(findFolderMoveShortcutBinding({ ...key, isComposing: true }, [one], DEFAULT_SHORTCUT_PREFERENCES)).toBeUndefined();
    expect(findFolderMoveShortcutBinding(key, [one, two], DEFAULT_SHORTCUT_PREFERENCES)).toBeUndefined();
    expect(findFolderMoveShortcutBinding(key, [one], { ...DEFAULT_SHORTCUT_PREFERENCES, polish: one.shortcut })).toBeUndefined();
  });
});
