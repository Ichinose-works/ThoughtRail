// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ThoughtDocument } from "../types";
import { SingleDocumentView } from "./SingleDocumentView";

const select = vi.hoisted(() => ({ change: undefined as ((selection: { anchor: number; head: number }) => void) | undefined }));
vi.mock("./MarkdownEditor", () => ({ MarkdownEditor: ({ onSelectionChange }: { onSelectionChange: typeof select.change }) => { select.change = onSelectionChange; return <div />; } }));
const doc = (id: string, anchor = 0, head = 0) => ({ id, title: id, body: "晚班船迟到了", folderId: "inbox", kind: "未分类", tags: [], updatedLabel: "刚刚", sequence: 0,
  viewState: { documentId: id, anchor, head, scrollTop: 0, updatedAt: 1 } }) satisfies ThoughtDocument;

it("opens a draft after an empty page and counts only a selection made in it", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const show = (shown: ThoughtDocument | null) => act(async () => root.render(<SingleDocumentView document={shown} onChange={vi.fn()} />));
  const count = () => host.querySelector(".document-statistics-trigger")?.textContent;
  await show(null); expect(count()).toBeUndefined();
  // Saved with three characters selected; the editor reopens with none.
  await show(doc("a", 0, 3)); expect(count()).toBe("6 字");
  await act(async () => select.change!({ anchor: 1, head: 3 }));
  await show(doc("a", 1, 3)); expect(count()).toBe("已选 2 / 6 字");
  await show(doc("b")); await show(doc("a", 1, 3)); expect(count()).toBe("6 字");
  await act(async () => root.unmount()); vi.unstubAllGlobals();
});

it("saves tags still being edited to the draft they were typed for when another one takes its place", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host), saved = vi.fn(async (..._args: unknown[]) => true);
  const show = (shown: ThoughtDocument) => act(async () => root.render(<SingleDocumentView document={shown} onChange={vi.fn()} onOrganize={vi.fn()}
    knownTags={[]} onSaveTags={(tags, base) => saved(shown.id, tags, base)} />));
  await show({ ...doc("a"), tags: ["渡口"] });
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="编辑标签"]')!.click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="移除标签 渡口"]')!.click());
  await show({ ...doc("b"), tags: ["夜班"] });
  expect(saved).toHaveBeenCalledExactlyOnceWith("a", [], ["渡口"]);
  expect(host.querySelector('input[aria-label="添加标签"]')).toBeNull();
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
});
