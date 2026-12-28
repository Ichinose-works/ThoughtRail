// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import type { ThoughtDocument } from "../types";
import { TrashDialog } from "./TrashDialog";

const trashedDocument: ThoughtDocument = {
  id: "trashed-document",
  title: "待恢复想法",
  body: "正文",
  folderId: "story-folder",
  kind: "未分类",
  tags: [],
  status: "trashed",
  updatedLabel: "刚刚",
  sequence: 0,
  viewState: {
    documentId: "trashed-document",
    anchor: 0,
    head: 0,
    scrollTop: 0,
    updatedAt: 0
  }
};

describe("TrashDialog", () => {
  it("describes restoration without promising an inbox move", () => {
    const markup = renderToStaticMarkup(
      <TrashDialog
        documents={[trashedDocument]}
        restoringId={null}
        deletingId={null}
        error={null}
        notice={null}
        onRestore={vi.fn()}
        onPermanentlyDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toMatch(/<button[^>]*>恢复<\/button>/);
    expect(markup).toContain("彻底删除…");
    expect(markup).toContain("清空均须明确确认");
    expect(markup).not.toContain("恢复到收件箱");
  });

  it("uses the shared visible-grapheme word count instead of UTF-16 length", () => {
    const markup = renderToStaticMarkup(
      <TrashDialog
        documents={[{ ...trashedDocument, body: "你😀 \n" }]}
        restoringId={null}
        deletingId={null}
        error={null}
        notice={null}
        onRestore={vi.fn()}
        onPermanentlyDelete={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("2 字 · ");
    expect(markup).not.toContain("字符");
  });
});

it("uses an explicit selection mode, row toggles exclude actions, and confirmation freezes IDs", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  const restore = vi.fn(), remove = vi.fn();
  let documents = [trashedDocument, { ...trashedDocument, id:"blank", title:"空白文档", body:"" }];
  const render = async () => act(async () => root.render(<TrashDialog documents={documents} restoringId={null} deletingId={null} error={null} notice={null} onRestore={restore} onPermanentlyDelete={remove} onClose={()=>{}} />));
  const click = async (element: Element) => act(async () => element.dispatchEvent(new MouseEvent("click",{bubbles:true})));
  const button = (text: string) => [...host.querySelectorAll("button")].find(element => element.textContent === text)!;
  try {
    await render(); expect(host.querySelector('input[type=checkbox]')).toBeNull();
    await click(host.querySelector("article strong")!); expect(host.querySelector(".is-selected")).toBeNull();
    await click(button("多选文档")); await click(host.querySelectorAll("article p")[1]);
    expect(host.querySelectorAll("article.is-selected")).toHaveLength(1);
    await click(host.querySelectorAll("article button")[2]); expect(restore).toHaveBeenCalledWith("blank");
    expect(host.querySelectorAll("article.is-selected")).toHaveLength(1);
    await click(button("彻底删除所选…"));
    documents = [...documents, {...trashedDocument,id:"new",title:"后来回收"}]; await render();
    await click(button("确认彻底删除")); expect(remove).toHaveBeenCalledExactlyOnceWith(["blank"]);
    await click(button("退出多选")); expect(host.querySelector('input[type=checkbox]')).toBeNull();
    expect(host.querySelector(".is-selected")).toBeNull();
  } finally { await act(async()=>root.unmount()); vi.unstubAllGlobals(); }
});
