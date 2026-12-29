// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { FolderDraftRow, placeFolderDraft, type SidebarTreeNode } from "./UnifiedSidebar";

const folder = (id: string, depth: number) => ({ kind: "folder", key: `folder:${id}`, canReorder: true,
  branch: { folder: { id } as ThoughtFolder, depth, children: [] } }) as SidebarTreeNode;
const draft = (id: string, depth: number) => ({ kind: "document", key: `document:${id}`, canReorder: true, depth, document: { id } as ThoughtDocument }) as SidebarTreeNode;
const tree = () => [folder("inbox", 0), draft("x", 1), folder("a", 0), folder("b", 1), draft("in-b", 2), draft("in-a", 1), folder("c", 0)];
function placed(input: Parameters<typeof placeFolderDraft>[1]) {
  const nodes = tree(); placeFolderDraft(nodes, input);
  const at = nodes.findIndex(node => node.kind === "folder-draft"), node = nodes[at];
  return [nodes[at - 1]?.key, node.kind === "folder-draft" && node.depth, nodes[at + 1]?.key];
}

it("stands where the folder will be: first in its parent, or beside the row that was clicked", () => {
  expect(placed({ parentId: "a" })).toEqual(["folder:a", 1, "folder:b"]);
  expect(placed({ parentId: null })).toEqual(["document:x", 0, "folder:a"]);
  expect(placed({ parentId: "a", near: { id: "in-a", after: false } })).toEqual(["document:in-b", 1, "document:in-a"]);
  // Below an open folder, not in the middle of what it holds.
  expect(placed({ parentId: "a", near: { id: "b", after: true } })).toEqual(["document:in-b", 1, "document:in-a"]);
  expect(placed({ parentId: null, near: { id: "c", after: true } })).toEqual(["folder:c", 0, undefined]);
});

it("creates once, on Enter or when the writer moves on; Escape and composition create nothing", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const submit = vi.fn(), cancel = vi.fn();
  const mount = async () => {
    const root = createRoot(host);
    await act(async () => root.render(<FolderDraftRow depth={1} onSubmit={submit} onCancel={cancel} />));
    const input = host.querySelector("input")!;
    const press = (key: string, init: KeyboardEventInit = {}) => act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })); });
    return { input, press, done: () => act(async () => root.unmount()) };
  };
  try {
    const first = await mount(); first.input.value = "北岸";
    await first.press("Enter", { isComposing: true }); expect(submit).not.toHaveBeenCalled();
    await first.press("Enter"); await act(async () => first.input.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(submit).toHaveBeenCalledExactlyOnceWith("北岸"); await first.done();
    const second = await mount(); second.input.value = "不要"; await second.press("Escape");
    expect(cancel).toHaveBeenCalledOnce(); expect(submit).toHaveBeenCalledOnce(); await second.done();
  } finally { host.remove(); vi.unstubAllGlobals(); }
});
