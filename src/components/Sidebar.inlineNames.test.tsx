// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";
import { useTitleDrafts } from "../hooks/useTitleDrafts";
import { buildMockDocuments } from "../data/mock";
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
});
afterEach(async () => { await act(async () => root?.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function click(element: HTMLElement) { await act(async () => element.click()); }
async function type(input: HTMLInputElement, value: string) { await act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}); }
async function key(input: HTMLElement, value: string) { await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: value, bubbles: true })); }); }
async function menu(row: HTMLElement, label: string) {
  await act(async () => { row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true })); });
  await click([...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === label)!);
}
it("edits only the clicked sidebar occurrence; failure retains draft and Escape does not navigate", async () => {
  const host = document.createElement("div"); host.className = "app-shell"; document.body.append(host); root = createRoot(host);
  const doc = { ...buildMockDocuments(1)[0], folderId: "inbox", updatedAt: Date.now() }, save = vi.fn().mockRejectedValueOnce(new Error("标题冲突")), navigate = vi.fn();
  let controller!: ReturnType<typeof useTitleDrafts>;
  function Probe() {
    controller = useTitleDrafts(save);
    return <Sidebar nameEditing={controller} documents={[doc]} folders={[{ id: "inbox", name: "未整理", rank: "a0", parentId: null, accent: "#888", sortMode: "manual" }]}
      activeFolderId="inbox" activeDocumentId={doc.id} previewGuideHeld={false} onFolderChange={navigate} onPreview={navigate} onPin={navigate} onPeek={navigate} onEditDocumentTitle={navigate} />;
  }
  await act(async () => root.render(<Probe />));
  await click(host.querySelector<HTMLButtonElement>(".sidebar-recent > button")!);
  navigate.mockClear();
  const row = host.querySelector<HTMLElement>('.sidebar-recent [data-reorder-kind="document"]')!;
  await menu(row, "修改标题");
  expect(document.querySelectorAll('input[aria-label="侧栏文档标题"]')).toHaveLength(1);
  let input = document.querySelector<HTMLInputElement>('input[aria-label="侧栏文档标题"]')!;
  await type(input, " "); await key(input, "Enter");
  expect(save).not.toHaveBeenCalled(); expect(host.textContent).toContain("不能为空");
  await type(input, "新标题"); await key(input, "Enter");
  expect(save).toHaveBeenCalledExactlyOnceWith(`document:${doc.id}`, "新标题");
  expect(controller.drafts.get(`document:${doc.id}`)?.value).toBe("新标题");
  expect(host.textContent).toContain("标题冲突");
  input = document.querySelector<HTMLInputElement>('input[aria-label="侧栏文档标题"]')!;
  await key(input, "Escape"); expect(controller.drafts.size).toBe(0); expect(navigate).not.toHaveBeenCalled();
});

it("prefills the displayed proposal and only promotes an edited, saved name", async () => {
  const host = document.createElement("div");
  host.className = "app-shell"; document.body.append(host); root = createRoot(host);
  const doc = { ...buildMockDocuments(1)[0], title: "无标题 29", proposedTitle: "窗外的雨", folderId: "inbox", updatedAt: Date.now() };
  const save = vi.fn().mockResolvedValue(undefined);
  function Probe() {
    const controller = useTitleDrafts(save);
    return <Sidebar showDraftTitles nameEditing={controller} documents={[doc]} folders={[]}
      activeFolderId="inbox" activeDocumentId={doc.id} previewGuideHeld={false}
      onFolderChange={vi.fn()} onPreview={vi.fn()} onPin={vi.fn()} onPeek={vi.fn()} onEditDocumentTitle={vi.fn()} />;
  }
  await act(async () => root.render(<Probe />));
  await click(host.querySelector<HTMLButtonElement>(".sidebar-recent > button")!);
  const row = host.querySelector<HTMLElement>(".sidebar-recent .document-row")!;
  expect(row.querySelector(".document-row__title-text")?.textContent).toBe("窗外的雨");
  const edit = async () => {
    await menu(row, "修改标题");
    const input = row.querySelector<HTMLInputElement>('input[aria-label="侧栏文档标题"]')!;
    expect(input.value).toBe("窗外的雨");
    return input;
  };
  await key(await edit(), "Enter");
  const cancel = await edit();
  await type(cancel, "取消的标题"); await key(cancel, "Escape");
  expect(save).not.toHaveBeenCalled();
  const confirm = await edit();
  await type(confirm, "窗外的第一场雨"); await key(confirm, "Enter");
  expect(save).toHaveBeenCalledExactlyOnceWith(`document:${doc.id}`, "窗外的第一场雨");
});
