// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteParagraphShortcut, paragraphReferenceExtension, registerParagraphWorkspace, runParagraphMenuAction } from "./paragraphReferences";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const id = "a3ce864e-4b88-4746-b904-31a93fb54a41";
const token = `[[tr-ref:${id}]]`;
const quote = { id, state: "available", documentId: "source", sideId: null, title: "桥头来信",
  excerpt: "青石", from: 3, to: 5, sourceBody: "😀过青石桥" };
const reveal = vi.fn(async () => true);
const flush = vi.fn(async () => true);
const notice = vi.fn();
const error = vi.fn();
const native = vi.mocked(invoke);
const views: EditorView[] = [];
let unbind: () => void;
let clipboard = "";

function editor(documentId: string, doc: string, from = doc.length, to = from) {
  const view = new EditorView({ parent: document.body, state: EditorState.create({
    doc, selection: { anchor: from, head: to }, extensions: [paragraphReferenceExtension,
      EditorView.editorAttributes.of({ "data-editor-document-id": documentId })]
  }) });
  views.push(view);
  return view;
}
beforeEach(() => {
  clipboard = "";
  vi.clearAllMocks();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    readText: async () => clipboard, writeText: async (text: string) => { clipboard = text; }
  } });
  unbind = registerParagraphWorkspace({ libraryId: "test-library", generation: 1, flush, reveal, notice, error });
  native.mockImplementation(async (cmd, args) => {
    if (cmd === "read_paragraph_references") return [quote];
    if (cmd === "capture_paragraph_reference") {
      const annotate = (args as { input: { annotate: boolean } }).input.annotate;
      return { id, documentId: "source", sideId: annotate ? "notes" : null, noteEnd: annotate ? 48 : null };
    }
    throw Error(String(cmd));
  });
});
afterEach(async () => {
  for (const view of views.splice(0)) view.destroy();
  unbind();
  await Promise.resolve();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  Reflect.deleteProperty(navigator, "clipboard");
});

it("copies the frozen selection, inserts in another editor, and jumps with fresh positions", async () => {
  const source = editor("source", "😀过青石桥", 3, 5);
  await runParagraphMenuAction("copy", source);
  expect(native).toHaveBeenCalledWith("capture_paragraph_reference", { libraryId: "test-library",
    input: { sourceId: "source", expectedBody: "😀过青石桥", from: 3, to: 5, annotate: false } });
  expect(clipboard).toBe(token);
  const destination = editor("other", "引自");
  await runParagraphMenuAction("insert", destination);
  expect(destination.state.doc.toString()).toBe("引自" + token);
  const chip = destination.dom.querySelector<HTMLButtonElement>(".tr-paragraph-reference")!;
  await vi.waitFor(() => expect(chip.textContent).toBe("“青石”"));
  chip.click();
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith({
    documentId: "source", sideId: null, from: 3, to: 5, sourceBody: "😀过青石桥"
  }, expect.any(Function)));
  expect(native).toHaveBeenCalledWith("read_paragraph_references", { libraryId: "test-library", ids: [id], forNavigation: true });
});

it("opens a note from the keyboard and uses the owned side as source when selecting there", async () => {
  const view = editor("side:rough", "侧稿中的段落", 0, 3);
  const side = document.createElement("div");
  side.dataset.sideDraftId = "rough";
  side.dataset.sideOwnerId = "source";
  view.dom.before(side);
  side.append(view.dom);
  expect(noteParagraphShortcut(view)).toBe(true);
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith({ documentId: "source", sideId: "notes", from: 48, to: 48 }, expect.any(Function)));
  expect(native).toHaveBeenCalledWith("capture_paragraph_reference", { libraryId: "test-library",
    input: { sourceId: "rough", expectedBody: "侧稿中的段落", from: 0, to: 3, annotate: true } });
});

it("immediately removes visible text on conceal and rejects a pending preview from before conceal", async () => {
  const view = editor("other", token);
  const button = view.dom.querySelector<HTMLButtonElement>(".tr-paragraph-reference")!;
  await vi.waitFor(() => expect(button.textContent).toBe("“青石”"));
  let delayed!: (value: unknown) => void;
  native.mockImplementationOnce(() => new Promise(resolve => { delayed = resolve; }));
  window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
  await Promise.resolve();
  native.mockResolvedValue([{ ...quote, state: "private", title: null, excerpt: null, from: null, to: null }]);
  window.dispatchEvent(new Event("thoughtrail:privacy-changed"));
  expect(button.textContent).toBe("〔段落引用〕");
  expect(button.title).toBe("");
  await vi.waitFor(() => expect(button.textContent).toBe("〔私密引用〕"));
  delayed([quote]);
  await Promise.resolve();
  expect(button.textContent).toBe("〔私密引用〕");
  expect(button.disabled).toBe(true);
});

it("cancels a source jump if its visibility changes while the saved location is being read", async () => {
  const view = editor("other", token);
  const button = view.dom.querySelector<HTMLButtonElement>(".tr-paragraph-reference")!;
  await vi.waitFor(() => expect(button.disabled).toBe(false));
  let complete!: (value: unknown) => void;
  native.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  button.click();
  await vi.waitFor(() => expect(complete).toBeTypeOf("function"));
  window.dispatchEvent(new Event("thoughtrail:privacy-changed"));
  complete([quote]);
  await vi.waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining("可见性已变化")));
  expect(reveal).not.toHaveBeenCalled();
});
