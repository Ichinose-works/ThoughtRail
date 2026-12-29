import { describe, expect, it } from "vitest";
import { resolveWorkspaceEmptyState } from "./workspaceEmptyState";

const defaults = {
  loading: false,
  loadError: null,
  query: "",
  selectedFlowOnly: false,
  activeFolderId: "folder-1",
  activeFolderName: "故事",
  totalDocumentCount: 12
};

describe("workspace empty-state context", () => {
  it("closing the last tab does not claim that existing documents or search results are gone", () => {
    expect(resolveWorkspaceEmptyState({ ...defaults, noActiveTab: true, query: "正文" }).title)
      .toBe("尚未打开文档");
    expect(resolveWorkspaceEmptyState({ ...defaults, noActiveTab: true, loadError: "读取失败" }).description)
      .toBe("读取失败");
    expect(resolveWorkspaceEmptyState({ ...defaults, noActiveTab: true, totalDocumentCount: 0 }).title)
      .toBe("还没有想法");
  });
  it("keeps loading and load failures passive", () => {
    expect(resolveWorkspaceEmptyState({ ...defaults, loading: true })).toMatchObject({
      title: "正在打开想法库…",
      primaryAction: null
    });
    expect(resolveWorkspaceEmptyState({ ...defaults, loadError: "数据库不可读" })).toMatchObject({
      title: "想法库暂时无法显示",
      description: "数据库不可读",
      primaryAction: null
    });
  });

  it("gives search feedback priority without changing its current scope", () => {
    const state = resolveWorkspaceEmptyState({
      ...defaults,
      query: "  午夜列车  ",
      selectedFlowOnly: true,
      activeFolderId: "recent"
    });
    expect(state).toMatchObject({
      title: "没有找到「午夜列车」",
      primaryAction: { kind: "clearSearch", label: "清除搜索" },
      secondaryAction: null
    });
    expect(state.description).toBe("只查找了当前范围。");
  });

  it("offers a direct escape from an empty selected-only projection", () => {
    expect(resolveWorkspaceEmptyState({ ...defaults, selectedFlowOnly: true })).toMatchObject({
      title: "选中的文档不在当前范围内",
      primaryAction: { kind: "showAllDocuments" }
    });
  });

  it("distinguishes recent, an empty library, root and a regular folder", () => {
    expect(resolveWorkspaceEmptyState({ ...defaults, activeFolderId: "recent" }).title)
      .toBe("最近 7 天没有修改过文档");
    expect(resolveWorkspaceEmptyState({ ...defaults, totalDocumentCount: 0 }).title)
      .toBe("还没有想法");
    expect(resolveWorkspaceEmptyState({ ...defaults, activeFolderId: "inbox" }).title)
      .toBe("「未整理」里还没有文档");
    expect(resolveWorkspaceEmptyState({ ...defaults, creationFolderName: "故事" })).toMatchObject({
      title: "「故事」里还没有文档", description: "",
      primaryAction: { kind: "quickCapture" },
      secondaryAction: { kind: "import" }
    });
    expect(resolveWorkspaceEmptyState({ ...defaults, creationFolderName: "未整理" }).description)
      .toBe("新建的想法会放进「未整理」。");
  });
});
