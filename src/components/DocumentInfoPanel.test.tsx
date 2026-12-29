// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DocumentRelation, ThoughtDocument } from "../types";
import { DocumentInfoPanel, type DocumentInfoPanelProps } from "./DocumentInfoPanel";
import { addTags } from "./TagField";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const doc = (id: string, title: string, extra: Partial<ThoughtDocument> = {}): ThoughtDocument => ({
  id, title, body: `${title}正文`, folderId: "inbox", kind: "未分类", tags: [], updatedLabel: "今天", updatedAt: 1, sequence: 0,
  viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }, ...extra
});
const current = doc("a", "雨夜列车", { tags: ["列车"], seriesName: "午夜车站", typeLocked: true });
const sequel: DocumentRelation = { id: "r", fromDocumentId: "b", toDocumentId: "a", relationType: "sequel_of", direction: "incoming",
  relatedDocumentId: "b", relatedTitle: "末班车", relatedStatus: "organized", createdAt: 1 };

async function mount(extra: Partial<DocumentInfoPanelProps> = {}) {
  const props: DocumentInfoPanelProps = { document: current, documents: [current, doc("b", "末班车", { tags: ["夜班", "列车"] }), doc("c", "站台")],
    anchor: () => null, saving: false, error: null, relations: [], relationsLoading: false, relationsBusy: false, relationsError: null,
    onSave: vi.fn(async () => true), onCreateRelation: vi.fn(async () => true), onRemoveRelation: vi.fn(async () => true),
    onOpenDocument: vi.fn(), onOpenTrash: vi.fn(), onClose: vi.fn(), ...extra };
  await act(async () => root.render(<DocumentInfoPanel {...props} />));
  return props;
}
const tagInput = () => host.querySelector<HTMLInputElement>("#info-tags")!;
const type = async (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const press = async (target: EventTarget, key: string, extra: KeyboardEventInit = {}) =>
  act(async () => { target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...extra })); });
const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name || item.ariaLabel === name)!;

it("splits pasted tags and drops marks and repeats", () => {
  expect(addTags(["列车"], "#夜班，列车、 悬疑\n夜班,#")).toEqual(["列车", "夜班", "悬疑"]);
});

it("takes the keyboard as it opens, so nothing typed reaches the text behind it", async () => {
  await mount();
  expect(document.activeElement).toBe(tagInput());
});

it("keeps every edit when the panel is dismissed, including a tag still being typed", async () => {
  const props = await mount();
  await type(tagInput(), "悬疑"); await press(tagInput(), "Enter");
  await type(tagInput(), "渡口");
  await act(async () => button("锁定系列").click());
  await act(async () => { host.querySelector(".info-backdrop")!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); });
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith({ documentId: "a", documentType: "未分类", typeLocked: true,
    seriesName: "午夜车站", seriesLocked: true, tags: ["列车", "悬疑", "渡口"] }, { documentId: "a", documentType: "未分类", typeLocked: true,
    seriesName: "午夜车站", seriesLocked: false, tags: ["列车"] });
  expect(props.onClose).toHaveBeenCalledOnce();
});

it("writes nothing for an unchanged document and stays open when saving fails", async () => {
  const unchanged = await mount();
  await press(document.body, "Escape");
  expect(unchanged.onSave).not.toHaveBeenCalled(); expect(unchanged.onClose).toHaveBeenCalledOnce();
  const failing = await mount({ onSave: vi.fn(async () => false) });
  await press(tagInput(), "Backspace");
  await press(tagInput(), "Escape");
  expect(failing.onSave).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ tags: [] }), expect.objectContaining({ tags: ["列车"] }));
  expect(failing.onClose).not.toHaveBeenCalled();
});

it("saves only what was changed here onto what another window has saved meanwhile", async () => {
  const onSave = vi.fn(async () => true);
  await mount({ onSave });
  await type(tagInput(), "悬疑"); await press(tagInput(), "Enter");
  await mount({ onSave, document: { ...current, tags: ["列车", "夜班"], seriesName: "末班车次", kind: "资料" } });
  await press(tagInput(), "Escape");
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ documentId: "a", documentType: "资料", typeLocked: true,
    seriesName: "末班车次", seriesLocked: false, tags: ["列车", "夜班", "悬疑"] }, expect.objectContaining({ documentType: "资料", tags: ["列车", "夜班"] }));
});

it("leaves the input method alone while it is composing", async () => {
  const props = await mount();
  await type(tagInput(), "ye");
  await press(tagInput(), "Enter", { isComposing: true });
  await press(tagInput(), "Escape", { isComposing: true });
  expect(host.querySelectorAll(".info-tag")).toHaveLength(1);
  expect(props.onClose).not.toHaveBeenCalled();
});

it("suggests tags already in the library but not on this document", async () => {
  await mount();
  await type(tagInput(), "车"); expect(host.querySelector(".info-suggestions")).toBeNull();
  await type(tagInput(), "夜"); expect(host.querySelector(".info-suggestions")!.textContent).toBe("#夜班");
  await act(async () => button("#夜班").click());
  expect([...host.querySelectorAll(".info-tag")].map(item => item.textContent)).toEqual(["#列车", "#夜班"]);
});

it("restores a removed relation in its original direction", async () => {
  const props = await mount({ relations: [sequel] });
  await act(async () => button("移除关系：续作《末班车》").click());
  expect(props.onRemoveRelation).toHaveBeenCalledExactlyOnceWith("r");
  await act(async () => button("撤销").click());
  expect(props.onCreateRelation).toHaveBeenCalledExactlyOnceWith("sequel_of", "b", true);
});
