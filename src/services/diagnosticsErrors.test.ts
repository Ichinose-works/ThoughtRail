// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
import { scriptLocation, startErrorCapture } from "./diagnostics";
import { loadShortcutPreferences, validateShortcutPreferences, DEFAULT_SHORTCUT_PREFERENCES, SHORTCUT_STORAGE_KEY } from "../utils/shortcutPreferences";

let stop: () => void = () => undefined;
beforeEach(() => { vi.stubGlobal("__TAURI_INTERNALS__", {}); invoke.mockReset(); invoke.mockResolvedValue(undefined); });
afterEach(() => { stop(); vi.unstubAllGlobals(); });

it("keeps only the file name, line and column of a script location", () => {
  expect(scriptLocation("http://tauri.localhost/assets/index-BRGXzzLH.js?v=1#x", 12, 3456)).toBe("index-BRGXzzLH.js:12:3456");
  expect(scriptLocation("C:\\Users\\someone\\app\\main.tsx", 4)).toBe("main.tsx:4");
  expect(scriptLocation(undefined)).toBe("unknown");
  expect(scriptLocation("", 1, 1)).toBe("unknown");
});

it("records uncaught errors and rejections by category and location, never their text, and stops after ten", () => {
  stop = startErrorCapture();
  window.dispatchEvent(new ErrorEvent("error", { message: "secret text in a document", filename: "http://tauri.localhost/assets/index-A.js", lineno: 7, colno: 9 }));
  const reason = new Error("another secret");
  reason.stack = "Error: another secret at C:/private:1:2\n    at run (http://tauri.localhost/assets/chunk-B.js:30:40)";
  const rejection = new Event("unhandledrejection") as PromiseRejectionEvent;
  Object.defineProperty(rejection, "reason", { value: reason });
  window.dispatchEvent(rejection);
  expect(invoke.mock.calls).toEqual([
    ["record_frontend_error", { input: { category: "script_error", location: "index-A.js:7:9" } }],
    ["record_frontend_error", { input: { category: "unhandled_rejection", location: "chunk-B.js:30:40" } }]
  ]);
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("secret");
  for (let i = 0; i < 20; i++) window.dispatchEvent(new ErrorEvent("error", { filename: "x.js", lineno: i + 1 }));
  expect(invoke).toHaveBeenCalledTimes(10);
});

it("binds the marker shortcut by default without displacing a saved custom binding", () => {
  expect(validateShortcutPreferences(DEFAULT_SHORTCUT_PREFERENCES)).toEqual({});
  expect(DEFAULT_SHORTCUT_PREFERENCES.markDiagnosticMoment).toBe("Ctrl+Alt+Shift+D");
  const { markDiagnosticMoment: _unset, ...saved } = { ...DEFAULT_SHORTCUT_PREFERENCES, pasteMarkdown: "Ctrl+Alt+Shift+D" };
  const loaded = loadShortcutPreferences({ getItem: key => key === SHORTCUT_STORAGE_KEY ? JSON.stringify(saved) : null });
  expect(loaded.pasteMarkdown).toBe("Ctrl+Alt+Shift+D");
  expect(loaded.markDiagnosticMoment).not.toBe("Ctrl+Alt+Shift+D");
  expect(validateShortcutPreferences(loaded)).toEqual({});
});
