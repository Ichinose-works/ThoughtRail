import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import { mergeStoredDocumentResult, mergeVaultDocumentSnapshots } from "./windowSync";

function document(id: string, body: string, title = "想法"): ThoughtDocument {
  return {
    id,
    title,
    body,
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("multi-window vault snapshot merge", () => {
  const id = "018f0000-0000-7000-8000-000000000001";

  it("accepts an external body when the local editor is clean", () => {
    const result = mergeVaultDocumentSnapshots({
      localDocuments: [document(id, "旧正文")],
      storedDocuments: [document(id, "窗口 A 已保存", "外部标题")],
      localBodies: new Map([[id, "旧正文"]]),
      persistedBodies: new Map([[id, "旧正文"]]),
      dirtyBodyIds: new Set(),
      dirtyViewStateIds: new Set()
    });

    expect(result.documents[0]).toMatchObject({ title: "外部标题", body: "窗口 A 已保存" });
    expect(result.persistedBodies.get(id)).toBe("窗口 A 已保存");
    expect(result.conflictIds.size).toBe(0);
  });

  it("does not forget first input followed by clear when an older blank snapshot arrives", () => {
    const local = { ...document(id, ""), draftVisible: true };
    const stored = { ...document(id, ""), draftVisible: false };
    const result = mergeVaultDocumentSnapshots({
      localDocuments: [local], storedDocuments: [stored], localBodies: new Map([[id, ""]]),
      persistedBodies: new Map([[id, ""]]), dirtyBodyIds: new Set([id]), dirtyViewStateIds: new Set()
    });
    expect(result.documents[0].draftVisible).toBe(true);
    expect(result.matchedDirtyIds.has(id)).toBe(false);
    expect(result.conflictIds.size).toBe(0);
  });

  it("keeps dirty local text and reports an external divergence", () => {
    const result = mergeVaultDocumentSnapshots({
      localDocuments: [{ ...document(id, "窗口 B 未保存"), displayModifiedAt: 50 }],
      storedDocuments: [document(id, "窗口 A 已保存", "外部标题")],
      localBodies: new Map([[id, "窗口 B 未保存"]]),
      persistedBodies: new Map([[id, "共同起点"]]),
      dirtyBodyIds: new Set([id]),
      dirtyViewStateIds: new Set()
    });

    expect(result.documents[0]).toMatchObject({ title: "外部标题", body: "窗口 B 未保存" });
    expect(result.persistedBodies.get(id)).toBe("共同起点");
    expect(result.documents[0].displayModifiedAt).toBe(50);
    expect(result.conflictIds.has(id)).toBe(true);
  });

  it("recognizes the same externally persisted body as saved", () => {
    const result = mergeVaultDocumentSnapshots({
      localDocuments: [document(id, "相同结果")],
      storedDocuments: [document(id, "相同结果")],
      localBodies: new Map([[id, "相同结果"]]),
      persistedBodies: new Map([[id, "共同起点"]]),
      dirtyBodyIds: new Set([id]),
      dirtyViewStateIds: new Set()
    });

    expect(result.matchedDirtyIds.has(id)).toBe(true);
    expect(result.conflictIds.size).toBe(0);
    expect(result.persistedBodies.get(id)).toBe("相同结果");
  });

  it("retains dirty text when the stored document disappears", () => {
    const result = mergeVaultDocumentSnapshots({
      localDocuments: [document(id, "不能丢失的未保存文字")],
      storedDocuments: [],
      localBodies: new Map([[id, "不能丢失的未保存文字"]]),
      persistedBodies: new Map([[id, "原正文"]]),
      dirtyBodyIds: new Set([id]),
      dirtyViewStateIds: new Set()
    });

    expect(result.documents[0].body).toBe("不能丢失的未保存文字");
    expect(result.conflictIds.has(id)).toBe(true);
    expect(result.removedIds.size).toBe(0);
  });

  it("keeps text typed while an authoritative mutation was awaiting its response", () => {
    const local = document(id, "请求期间继续键入", "旧标题");
    local.displayModifiedAt = 60;
    local.viewState = { documentId: id, anchor: 8, head: 8, scrollTop: 120, updatedAt: 2 };
    const stored = document(id, "命令开始时的正文", "新标题");

    const result = mergeStoredDocumentResult({
      localDocument: local,
      storedDocument: stored,
      localBody: local.body,
      bodyDirty: true,
      viewStateDirty: true
    });

    expect(result.keepBodyDirty).toBe(true);
    expect(result.document).toMatchObject({
      title: "新标题",
      body: "请求期间继续键入",
      displayModifiedAt: 60,
      viewState: { anchor: 8, scrollTop: 120 }
    });
  });

  it("accepts the authoritative body when no newer local text exists", () => {
    const stored = document(id, "恢复后的正文", "恢复标题");
    const result = mergeStoredDocumentResult({
      localDocument: document(id, "恢复前正文"),
      storedDocument: stored,
      localBody: "恢复前正文",
      bodyDirty: false,
      viewStateDirty: false
    });

    expect(result.keepBodyDirty).toBe(false);
    expect(result.document).toEqual(stored);
  });
});
