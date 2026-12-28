import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { DocumentRelation, ThoughtDocument } from "../types";
import { DocumentRelationsDialog } from "./DocumentRelationsDialog";

function document(id: string, title: string): ThoughtDocument {
  return {
    id,
    title,
    body: `${title}正文`,
    folderId: "inbox",
    kind: "灵感碎片",
    tags: ["列车"],
    updatedLabel: "今天",
    updatedAt: 1,
    sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("DocumentRelationsDialog", () => {
  it("shows creation guidance, directed labels, trash recovery and guarded removal", () => {
    const current = document("current", "故事起点");
    const target = document("target", "后续故事");
    const relation: DocumentRelation = {
      id: "relation",
      fromDocumentId: "target",
      toDocumentId: "current",
      relationType: "sequel_of",
      direction: "incoming",
      relatedDocumentId: "target",
      relatedTitle: "改名后的后续故事",
      relatedStatus: "trashed",
      createdAt: 1
    };
    const markup = renderToStaticMarkup(
      <DocumentRelationsDialog
        document={current}
        documents={[current, target]}
        relations={[relation]}
        loading={false}
        busy={false}
        error={null}
        onCreate={vi.fn(async () => true)}
        onRemove={vi.fn(async () => true)}
        onOpenDocument={vi.fn()}
        onOpenTrash={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("手动建立的关系，改名或移动后仍然有效");
    expect(markup).toContain("当前文档是目标文档的续作");
    expect(markup).toContain("后续故事");
    expect(markup).toContain("续作");
    expect(markup).toContain("改名后的后续故事");
    expect(markup).toContain("在回收站");
    expect(markup).toContain("查看回收站");
    expect(markup).toContain("移除…");
    expect(markup).toContain("彻底删除端点时关系才会一并清理");
  });
});
