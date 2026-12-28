// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { MarkdownEditor } from "./components/MarkdownEditor";
import { FileReferenceDialog } from "./components/FileReferenceDialog";
import { captureResourceInsertion, fileReferenceMarkdown, fileReferences, insertFileReference } from "./fileReferenceExtensions";
import { waitForFileReferenceOperations, type FileSnapshot } from "./services/fileSnapshots";
import { undo, redo } from "@codemirror/commands";
import { importDroppedFiles } from "./services/fileDrop";
import { importResourcesAt, isExternalFileTransfer } from "./resourceDrop";
vi.mock("./services/fileDrop", () => ({ importDroppedFiles: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const old: FileSnapshot = { id: "11111111-1111-4111-8111-111111111111", fileName: "原稿 [甲].txt", sourcePath: "C:\\test\\原稿 [甲].txt",
  relativePath: "assets/files/one.bin", sizeBytes: 11, sha256: "a".repeat(64), createdAt: 1 };
const newer = { ...old, id: "22222222-2222-4222-8222-222222222222", createdAt: 2 };
let root: Root, host: HTMLDivElement, body: string, documentId: string;
function Fixture({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial); body = value;
  return <div className="app-shell"><MarkdownEditor documentId={documentId} value={value} onChange={setValue} ariaLabel="正文" /><FileReferenceDialog /></div>;
}
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find(b => (b.getAttribute("aria-label") ?? b.textContent) === name)!;
const view = () => EditorView.findFromDOM(host.querySelector<HTMLElement>(".cm-editor")!)!;
const click = async (name: string) => act(async () => button(name).click());
async function render(initial: string) { await act(async () => root.render(<Fixture initial={initial} />)); }
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  documentId = crypto.randomUUID(); vi.mocked(invoke).mockReset();
  vi.mocked(importDroppedFiles).mockReset();
  vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
  vi.mocked(invoke).mockImplementation(async (command) => command === "get_file_snapshot" ? old : command === "compare_file_snapshot" ? { status: "equal" } : null);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("path-only cards show their state without snapshot actions or repeated metadata reads on typing", async () => {
  vi.mocked(invoke).mockImplementation(async command => command === "get_file_snapshot" ? { ...old, contentState: "pathOnly" } : null);
  await render(`前文\n${fileReferenceMarkdown(old)}\n末尾`);
  expect(host.querySelector(".tr-file-path-only")?.textContent).toBe("仅链接原文件");
  const reads = vi.mocked(invoke).mock.calls.filter(([name]) => name === "get_file_snapshot").length;
  await act(async () => view().dispatch({ changes: { from: 0, insert: "新增" }, selection: { anchor: 2 } }));
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name === "get_file_snapshot")).toHaveLength(reads);
  await click(`文件选项：${old.fileName}`);
  expect(button("打开原文件")).toBeDefined();
  expect(button("打开快照副本")).toBeUndefined();
  expect(button("从原文件更新快照")).toBeUndefined();
  expect(vi.mocked(invoke).mock.calls.some(([name]) => name === "compare_file_snapshot")).toBe(false);
  expect(body).toBe(`新增前文\n${fileReferenceMarkdown(old)}\n末尾`);
});

it("plain file and rule clicks enter source without changing prose; dragging does not", async () => {
  const initial = `前文\n${fileReferenceMarkdown(old)}\n---\n末尾`;
  await render(initial);
  const pointer = async (target: Element, moved = false) => act(async () => {
    target.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0, clientX: 20, clientY: 20 }));
    target.dispatchEvent(new MouseEvent("pointerup", { bubbles: true, button: 0, clientX: moved ? 80 : 20, clientY: 20 }));
  });
  await pointer(host.querySelector(".tr-file-card")!, true);
  expect(view().state.selection.main.head).toBe(0);
  await pointer(host.querySelector(".tr-file-block")!);
  expect(view().state.selection.main.head).toBe(view().state.doc.lineAt(3).to);
  expect(view().contentDOM.textContent).toContain("thoughtrail-file:");
  await pointer(host.querySelector(".tr-horizontal-rule")!);
  expect(view().state.selection.main.head).toBe(view().state.doc.lineAt(initial.indexOf("---")).to);
  expect(body).toBe(initial);
});

it("dismisses file details when their editor goes private and keeps unrelated details active", async () => {
  await render(fileReferenceMarkdown(old));
  await click(`文件选项：${old.fileName}`);
  const details = () => document.querySelector('[role="dialog"][aria-labelledby="file-reference-title"]');
  expect(details()).not.toBeNull();
  const hide = async (id: string) => act(async () => window.dispatchEvent(new CustomEvent("thoughtrail:privacy-changed", {
    detail: { documentId: id, hidden: true }
  })));
  await hide("other-document");
  expect(details()).not.toBeNull();
  await hide(documentId);
  expect(details()).toBeNull();
});

it("inserts at the original editor bookmark after a full copy and waits before safe close can continue", async () => {
  await render("原正文");
  await act(async () => view().dispatch({ selection: { anchor: 1, head: 2 } }));
  let finish!: (snapshot: FileSnapshot) => void;
  vi.mocked(invoke).mockImplementation((command) => command === "import_file_snapshot"
    ? new Promise(resolve => { finish = resolve as typeof finish; }) : Promise.resolve(null));
  await act(async () => { expect(insertFileReference(documentId)).toBe(true); });
  expect(vi.mocked(invoke).mock.calls.filter(([name]) => name !== "get_window_library_context")).toEqual([]);
  await click("选择本地文件…");
  let closed = false;
  const waiting = waitForFileReferenceOperations().then(ok => { closed = ok; });
  expect(closed).toBe(false); expect(body).toBe("原正文");
  await act(async () => { finish(old); await waiting; });
  expect(closed).toBe(true);
  expect(body).toBe(`原正\n${fileReferenceMarkdown(old)}\n文`);
  expect(host.querySelector(".tr-file-card")?.textContent).toContain("原稿 [甲].txt");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => { expect(undo(view())).toBe(true); }); expect(body).toBe("原正文");
  await act(async () => { expect(redo(view())).toBe(true); }); expect(fileReferences(body)).toHaveLength(1);
});

it("viewing or closing file options sends no open/update request, and explicit actions choose original or copy", async () => {
  await render(fileReferenceMarkdown(old));
  await click(`文件选项：${old.fileName}`);
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toContain("compare_file_snapshot");
  expect(vi.mocked(invoke).mock.calls.every(([name]) => ["get_window_library_context", "get_file_snapshot", "compare_file_snapshot"].includes(name))).toBe(true);
  await click("打开原文件");
  expect(invoke).toHaveBeenLastCalledWith("open_file_snapshot", { input: { id: old.id, snapshot: false } });
  await click("打开快照");
  expect(invoke).toHaveBeenLastCalledWith("open_file_snapshot", { input: { id: old.id, snapshot: true } });
  expect(document.body.textContent).toContain("编辑不会自动回写库内快照");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  expect(body).toBe(fileReferenceMarkdown(old)); expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("right-click reuses file actions, reports a copied snapshot and never writes body or opens files implicitly", async () => {
  const initial = `正文\n${fileReferenceMarkdown(old)}\n结尾`;
  await render(initial);
  await act(async () => { host.querySelector(".tr-file-card")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 900, clientY: 700 })); });
  expect(document.querySelector('[role="menu"]')?.textContent).toContain("在资源管理器中定位原文件");
  expect(invoke).not.toHaveBeenCalledWith("open_file_snapshot", expect.anything());
  vi.mocked(invoke).mockResolvedValue(true);
  await click("复制文件");
  expect(invoke).toHaveBeenLastCalledWith("copy_file_snapshot", { input: { id: old.id } });
  expect(document.body.textContent).toContain("快照的临时副本");
  expect(document.querySelector('[role="menu"]')).toBeNull(); expect(body).toBe(initial);
});

it("removes only the chosen file occurrence, keeps adjacent prose and maps the open menu through typing", async () => {
  const syntax = fileReferenceMarkdown(old);
  const initial = ["前文", syntax, "甲" + syntax + "乙", "", "后文"].join("\n");
  await render(initial);
  await act(async () => host.querySelectorAll(".tr-file-card")[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })));
  await act(async () => view().dispatch({ changes: { from: 0, insert: "新增" }, userEvent: "input.type" }));
  await click("删除此处文件引用");
  expect(body).toBe(["新增前文", syntax, "甲乙", "", "后文"].join("\n"));
  await act(async () => { expect(undo(view())).toBe(true); });
  expect(body).toBe("新增" + initial);
  expect(invoke).not.toHaveBeenCalledWith("open_file_snapshot", expect.anything());
});

it("updates only the chosen occurrence, preserves history, and refuses an externally changed target", async () => {
  const initial = `${fileReferenceMarkdown(old)}\n${fileReferenceMarkdown(old)}`;
  await render(initial);
  vi.mocked(invoke).mockImplementation(async (command) => command === "update_file_snapshot" ? newer : old);
  await click(`文件选项：${old.fileName}`); await click("从原文件更新快照");
  expect(body).toBe(`${fileReferenceMarkdown(newer)}\n${fileReferenceMarkdown(old)}`);
  await act(async () => { undo(view()); }); expect(body).toBe(initial);
  await click(`文件选项：${old.fileName}`);
  await act(async () => view().dispatch({ changes: { from: 0, to: view().state.doc.length, insert: "来自其他窗口的新正文" } }));
  await click("从原文件更新快照");
  expect(body).toBe("来自其他窗口的新正文"); expect(document.querySelector('[role="alert"]')?.textContent).toContain("未覆盖当前正文");
});

it("keeps the body and selection when copying fails or the picker is cancelled", async () => {
  await render("正文");
  await act(async () => { insertFileReference(documentId); });
  vi.mocked(invoke).mockResolvedValue(null); await click("选择本地文件…"); expect(body).toBe("正文");
  vi.mocked(invoke).mockRejectedValue(new Error("文件快照未能完整写入")); await click("选择本地文件…");
  expect(body).toBe("正文"); expect(document.querySelector('[role="alert"]')?.textContent).toContain("未能完整写入");
  expect(host.querySelector(".tr-file-card")).toBeNull(); expect(view().state.selection.main.head).toBe(0);
});

it("double click opens only the original, and a failure opens options with its reason without falling back to a copy", async () => {
  await render(`正文\n${fileReferenceMarkdown(old)}`);
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "open_file_snapshot") throw new Error("源文件不可访问");
    return command === "get_file_snapshot" ? old : { status: "unavailable", reason: "文件已移动" };
  });
  await act(async () => host.querySelector(".tr-file-card")!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
  expect(invoke).toHaveBeenCalledWith("open_file_snapshot", { input: { id: old.id, snapshot: false } });
  expect(vi.mocked(invoke).mock.calls.filter(([command]) => command === "open_file_snapshot")).toHaveLength(1);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("源文件不可访问");
  expect(document.body.textContent).toContain("无法检查：文件已移动");
  await click("编辑引用源码");
  expect(view().state.selection.main.head).toBe(view().state.doc.lineAt(3).to);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("background comparison can finish after closing without re-opening options or blocking editing", async () => {
  await render(fileReferenceMarkdown(old));
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(command => command === "get_file_snapshot" ? Promise.resolve(old) : new Promise(resolve => { finish = resolve; }));
  await click(`文件选项：${old.fileName}`);
  expect(document.body.textContent).toContain("正在比对");
  await act(async () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })));
  await act(async () => { finish({ status: "changed" }); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(body).toBe(fileReferenceMarkdown(old));
});

it("a delayed resource insertion maps typing and keeps new resources within the same footnote, as one undo", async () => {
  const initial = "正文[^a]\n\n[^a]: 第一段\n    第二段";
  await render(initial);
  const insertion = captureResourceInsertion(view(), initial.indexOf("第二段") + 1);
  await act(async () => view().dispatch({ changes: { from: 0, insert: "新增" } }));
  await act(async () => insertion.apply(fileReferenceMarkdown(old)));
  expect(body).toContain(`第\n    ${fileReferenceMarkdown(old)}\n    二段`);
  await act(async () => { undo(view()); }); expect(body).toBe(`新增${initial}`);
  await act(async () => { redo(view()); }); expect(fileReferences(body)).toHaveLength(1);
});

it("mixed external files retain order, full snapshot references, and the captured insertion despite typing", async () => {
  await render("头尾");
  let finish!: (value: Awaited<ReturnType<typeof importDroppedFiles>>) => void;
  vi.mocked(importDroppedFiles).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const image = new File(["image"], "图.png", { type: "image/png" });
  const file = new File(["body is never imported"], "稿.txt", { type: "text/plain" });
  const importer = vi.fn().mockResolvedValue({ id: newer.id });
  let pending!: Promise<boolean>;
  await act(async () => { pending = importResourcesAt(view(), [image, file], 1, importer); });
  await act(async () => view().dispatch({ changes: { from: 0, insert: "前" } }));
  let closeReady = false;
  const close = waitForFileReferenceOperations().then(ok => { closeReady = ok; });
  expect(closeReady).toBe(false);
  await act(async () => { finish({ snapshots: [old], indices: [0], errors: [] }); await pending; await close; });
  expect(closeReady).toBe(true);
  expect(body).toBe(`前头\n![图](thoughtrail-asset://${newer.id})\n${fileReferenceMarkdown(old)}\n尾`);
  await act(async () => { undo(view()); }); expect(body).toBe("前头尾");
  expect(isExternalFileTransfer({ types: ["text/plain", "application/x-thoughtrail-document"] } as unknown as DataTransfer)).toBe(false);
});

it("a removed editor cannot receive a late drop or write to the next document", async () => {
  await render("原文");
  let finish!: (value: Awaited<ReturnType<typeof importDroppedFiles>>) => void;
  vi.mocked(importDroppedFiles).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  let pending!: Promise<boolean>;
  await act(async () => { pending = importResourcesAt(view(), [new File(["x"], "a.txt")], 1); });
  await act(async () => root.render(<FileReferenceDialog />));
  await act(async () => { finish({ snapshots: [old], indices: [0], errors: [] }); expect(await pending).toBe(false); });
  expect(body).toBe("原文"); expect(document.querySelector('[role="alert"]')?.textContent).toContain("目标编辑器已关闭");
});
