// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, expect, it, vi } from "vitest";
import { watchEditorScrollAnchor } from "./editorScrollAnchor";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function scrollFixture() {
  const frames = new Map<number, FrameRequestCallback>();
  let frameId = 0;
  let resize: () => void = () => undefined;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++frameId, callback);
    return frameId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });

  const root = document.createElement("main");
  root.innerHTML = '<article class="single-document"><div class="cm-editor" data-editor-document-id="note"><div class="cm-line"></div></div></article>';
  const editor = root.querySelector<HTMLElement>(".cm-editor")!;
  const line = root.querySelector<HTMLElement>(".cm-line")!;
  let lineTop = 825;
  vi.spyOn(line, "getBoundingClientRect").mockImplementation(() =>
    new DOMRect(0, lineTop - root.scrollTop, 300, 25)
  );
  vi.spyOn(EditorView, "findFromDOM").mockReturnValue({
    dom: editor,
    contentDOM: editor,
    state: { doc: { length: 100 } },
    get documentTop() { return -root.scrollTop; },
    lineBlockAt: (pos: number) => ({ top: pos === 50 ? lineTop : 0 }),
    posAtDOM: () => 50
  } as unknown as EditorView);

  function settleResize() {
    resize();
    for (let step = 0; step < 3; step++) {
      const pending = [...frames.values()];
      frames.clear();
      pending.forEach(callback => callback(step));
    }
  }

  return { root, settleResize, shiftLine: (amount: number) => { lineTop += amount; } };
}

it("tracks an explicit jump across resize without restoring the old reading anchor", () => {
  const { root, settleResize, shiftLine } = scrollFixture();
  const onChange = vi.fn();
  const stop = watchEditorScrollAnchor(root, {
    documentId: "note", reveal: true, initial: { position: 0, offset: 0 }, initialScrollTop: 0, onChange
  });
  root.scrollTop = 750; // The editor has completed a jump just before the first resize delivery.
  settleResize();
  expect(root.scrollTop).toBe(750);
  expect(onChange).toHaveBeenLastCalledWith(750, { position: 50, offset: 75 });

  shiftLine(100);
  settleResize();
  expect(root.scrollTop).toBe(850);
  expect(onChange).toHaveBeenLastCalledWith(850, { position: 50, offset: 75 });
  stop();
});

it("restores the previous reading anchor on ordinary open", () => {
  const { root, settleResize } = scrollFixture();
  const stop = watchEditorScrollAnchor(root, {
    documentId: "note", initial: { position: 50, offset: 75 }, initialScrollTop: 0, onChange: vi.fn()
  });
  settleResize();
  expect(root.scrollTop).toBe(750);
  stop();
});

it("does not persist a scroll reset from an editor that was replaced", () => {
  const { root, settleResize } = scrollFixture();
  const onChange = vi.fn();
  const stop = watchEditorScrollAnchor(root, {
    documentId: "note", reveal: true, initialScrollTop: 0, onChange
  });
  root.scrollTop = 750;
  settleResize();
  expect(onChange).toHaveBeenCalledOnce();

  root.scrollTop = 0;
  root.dispatchEvent(new Event("scroll"));
  root.querySelector<HTMLElement>(".cm-editor")!.dataset.editorDocumentId = "another-note";
  settleResize();
  expect(onChange).toHaveBeenCalledOnce();
  stop();
});

it("keeps the physical page top when a heading appears above the first visible line", () => {
  const { root, settleResize, shiftLine } = scrollFixture();
  const stop = watchEditorScrollAnchor(root, {documentId:"note",initialScrollTop:0,onChange:vi.fn()});
  settleResize();
  shiftLine(92);
  settleResize();
  expect(root.scrollTop).toBe(0);
  stop();
});
