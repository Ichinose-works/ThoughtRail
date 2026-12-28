// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MarkdownEditor } from "./MarkdownEditor";
import type { ImageAsset } from "../types";
import { copiedImageForPaste } from "../services/vault";

vi.mock("../services/vault", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/vault")>()),
  copiedImageForPaste: vi.fn()
}));

let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  Object.defineProperty(Range.prototype, "getClientRects", { configurable: true, value: () => [] });
  vi.mocked(copiedImageForPaste).mockReset();
});
afterEach(async () => {
  await act(async () => root?.unmount()); document.body.replaceChildren();
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

const ORIGINAL = "22222222-2222-4222-8222-222222222222";
const IMPORTED = "11111111-1111-4111-8111-111111111111";
const SOURCE = "甲甲甲 乙乙乙 丙丙丙";

async function mount() {
  const host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  let body = SOURCE;
  const onImportImage = vi.fn(async () => ({ id: IMPORTED }) as ImageAsset);
  await act(async () => root.render(<MarkdownEditor value={SOURCE} onChange={next => { body = next; }}
    documentId="copied-image" ariaLabel="正文" onImportImage={onImportImage} />));
  const view = EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
  const paste = (files: File[]) => act(async () => {
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { files, items: [], types: ["Files"], getData: () => "" } });
    view.contentDOM.dispatchEvent(event);
  });
  const select = (from: number, to: number) => act(async () => view.dispatch({ selection: EditorSelection.single(from, to) }));
  return { view, body: () => body, onImportImage, paste, select };
}
const png = (name = "image.png") => new File(["png"], name, { type: "image/png" });

it("pastes a picture copied in this library as the original reference with its width", async () => {
  vi.mocked(copiedImageForPaste).mockResolvedValue({ assetId: ORIGINAL, alt: "原图", width: 480 });
  const { view, body, onImportImage, paste, select } = await mount();
  await select(4, 7);
  await paste([png()]);
  await vi.waitFor(() => expect(body()).toBe(`甲甲甲 \n![原图](thoughtrail-asset://${ORIGINAL} "tr-width=480")\n 丙丙丙`));
  expect(onImportImage).not.toHaveBeenCalled();
  await act(async () => { undo(view); });
  expect(body()).toBe(SOURCE);
});

it("imports as before when the clipboard no longer holds the copied picture or holds several", async () => {
  vi.mocked(copiedImageForPaste).mockResolvedValue(null);
  const { body, onImportImage, paste, select } = await mount();
  await select(4, 7);
  await paste([png("截图.png")]);
  await vi.waitFor(() => expect(body()).toBe(`甲甲甲 \n![截图](thoughtrail-asset://${IMPORTED})\n 丙丙丙`));
  expect(onImportImage).toHaveBeenCalledTimes(1);
  // Several pasted files never stand for one copied picture.
  vi.mocked(copiedImageForPaste).mockClear().mockResolvedValue({ assetId: ORIGINAL, alt: "原图", width: 480 });
  await paste([png("一.png"), png("二.png")]);
  await vi.waitFor(() => expect(onImportImage).toHaveBeenCalledTimes(3));
  expect(copiedImageForPaste).not.toHaveBeenCalled();
});

it("falls back to importing when the lookup itself fails", async () => {
  vi.mocked(copiedImageForPaste).mockRejectedValue(new Error("窗口尚未绑定想法库"));
  const { body, onImportImage, paste, select } = await mount();
  await select(0, 3);
  await paste([png("截图.png")]);
  await vi.waitFor(() => expect(body()).toBe(`![截图](thoughtrail-asset://${IMPORTED})\n 乙乙乙 丙丙丙`));
  expect(onImportImage).toHaveBeenCalledTimes(1);
});
