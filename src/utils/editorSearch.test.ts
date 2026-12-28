import { describe, expect, it, vi } from "vitest";
import {
  EDITOR_SEARCH_EVENT,
  dispatchEditorSearchRequest,
  editorSearchActionFromKeyboardEvent,
  editorSearchRequestDetail
} from "./editorSearch";

function keyboard(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: true,
    isComposing: false,
    key: "f",
    metaKey: false,
    shiftKey: false,
    ...overrides
  } as KeyboardEvent;
}

describe("editor search routing", () => {
  it("reserves only Ctrl+F and Ctrl+H for the current editor", () => {
    expect(editorSearchActionFromKeyboardEvent(keyboard())).toBe("find");
    expect(editorSearchActionFromKeyboardEvent(keyboard({ key: "F" }))).toBe("find");
    expect(editorSearchActionFromKeyboardEvent(keyboard({ key: "h" }))).toBe("replace");
    expect(editorSearchActionFromKeyboardEvent(keyboard({ key: "f", shiftKey: true }))).toBeNull();
    expect(editorSearchActionFromKeyboardEvent(keyboard({ key: "h", altKey: true }))).toBeNull();
    expect(editorSearchActionFromKeyboardEvent(keyboard({ key: "Process", isComposing: true }))).toBeNull();
  });

  it("dispatches a window-local typed request", () => {
    const listener = vi.fn();
    const target = new EventTarget();
    target.addEventListener(EDITOR_SEARCH_EVENT, listener);
    dispatchEditorSearchRequest("replace", target);
    target.removeEventListener(EDITOR_SEARCH_EVENT, listener);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(editorSearchRequestDetail(listener.mock.calls[0][0])).toEqual({ action: "replace" });
    expect(editorSearchRequestDetail(new Event(EDITOR_SEARCH_EVENT))).toBeNull();
  });
});
