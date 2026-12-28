import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type {
  AggregateSnapshot,
  SavedCollection,
  ThoughtDocument,
  ThoughtFolder
} from "../types";
import { RECENT_FOLDER_ID } from "../utils/library";
import {
  documentContextIds,
  documentOpenHint,
  eligibleDocumentContextIds,
  isFixedUnorganizedFolder,
  SIDEBAR_FOLDER_SORT_OPTIONS,
  SIDEBAR_REGION_COLLAPSE_LABELS,
  sidebarAutoExpandedAncestorIds,
  sidebarDocumentClickIntent,
  sidebarDocumentContainer,
  sidebarDocumentContainerExpanded,
  sidebarDocumentNavigation,
  shouldClearSidebarSearch,
  shouldFocusSidebarFromPointer,
  updateExpandedSidebarGroups,
  Sidebar
} from "./Sidebar";

const folders: ThoughtFolder[] = [
  {
    id: "inbox",
    name: "收件箱",
    parentId: null,
    rank: "a0",
    sortMode: "manual",
    accent: "#df7c20"
  }
];

const document: ThoughtDocument = {
  id: "018f0000-0000-7000-8000-000000000001",
  title: "雨夜列车",
  body: "正文",
  folderId: "inbox",
  kind: "灵感碎片",
  tags: ["列车"],
  updatedLabel: "今天",
  sequence: 0,
  viewState: {
    documentId: "018f0000-0000-7000-8000-000000000001",
    anchor: 0,
    head: 0,
    scrollTop: 0,
    updatedAt: 0
  }
};

const collection: SavedCollection = {
  id: "018f0000-0000-7000-8000-000000000002",
  name: "列车想法",
  sourceKind: "tag",
  sourceId: "018f0000-0000-7000-8000-000000000003",
  sourceLabel: "列车",
  sourceAvailable: true,
  sortMode: "manual",
  orderedDocumentIds: [document.id],
  createdAt: 1,
  updatedAt: 1
};

const aggregateSnapshot: AggregateSnapshot = {
  rootId: "aggregate-root",
  rootName: "总集",
  settings: {
    capacityLimit: 20,
    activeFolderId: "aggregate-folder",
    rootSortMode: "manual",
    updatedAt: 1
  },
  folders: [{
    id: "aggregate-folder",
    parentId: null,
    name: "2026-08-31 集合 01",
    sortMode: "manual",
    treeRank: 0,
    directDocumentCount: 1,
    createdAt: 1,
    updatedAt: 1
  }],
  memberships: [{
    documentId: document.id,
    folderId: "aggregate-folder",
    treeRank: 0,
    createdAt: 1,
    updatedAt: 1
  }]
};

describe("Sidebar unified library tree", () => {
  it("marks only applied AI title origins when explicitly enabled, including search results", () => {
    for (const query of ["", "雨夜"]) {
      for (const titleOrigin of ["ai", "manual", "temporary"] as const) {
        for (const enabled of [false, true]) {
          const markup = renderToStaticMarkup(<Sidebar documents={[{ ...document, titleOrigin }]} folders={folders}
            activeFolderId="inbox" activeDocumentId={document.id} previewGuideHeld={false} query={query}
            showAiTitleOrigin={enabled} onFolderChange={vi.fn()} onPreview={vi.fn()} onPin={vi.fn()} onPeek={vi.fn()} />);
          expect(markup.includes('aria-label="AI 标题来源"')).toBe(enabled && titleOrigin === "ai");
          expect(markup.replace(/<\/?mark>/g, "")).toContain("雨夜列车");
        }
      }
    }
  });
  it("shows inbox documents under the fixed unorganized folder and keeps legacy collections hidden", () => {
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[document]}
        folders={folders}
        collections={[collection, {
          ...collection,
          id: "018f0000-0000-7000-8000-000000000004",
          name: "旧目录",
          sourceKind: "folder",
          sourceId: null,
          sourceLabel: "已删除目录",
          sourceAvailable: false,
          orderedDocumentIds: []
        }]}
        activeFolderId="inbox"
        activeDocumentId={document.id}
        previewGuideHeld={false}
        trashedCount={2}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
        onOpenTrash={vi.fn()}
        onFolderSortModeChange={vi.fn()}
      />
    );

    expect(markup).toContain("sidebar__fixed-header");
    expect(markup).toContain('tabindex="-1"');
    expect(markup.match(/sidebar__scroll-body/g)).toHaveLength(1);
    expect(markup).toContain('aria-label="常用操作"');
    expect(markup).toContain('aria-label="搜索资料库"');
    expect(markup).toContain('aria-label="新建空白想法"');
    expect(markup).toContain('aria-label="打开回收站"');
    expect(markup).toContain('title="搜索资料库（Ctrl+Shift+F）"');
    expect(markup).toContain('title="新建空白想法（Ctrl+N）"');
    expect(markup).toContain('title="打开回收站"');
    expect(markup).toContain("最近修改");
    expect(markup).toContain("未整理");
    expect(markup).toContain('aria-label="未整理，已展开"');
    expect(markup).toContain("雨夜列车");
    expect(markup).toContain("sidebar-tree__document is-active");
    expect(markup).toContain("#列车");
    expect(markup).not.toContain("sidebar-action-count");
    expect(markup).toMatch(/aria-label="搜索资料库"[^>]*><svg\b.*?<\/svg>搜索<\/button>/s);
    expect(markup).toMatch(/aria-label="新建空白想法"[^>]*><svg\b.*?<\/svg>新建<\/button>/s);
    expect(markup).not.toContain(">回收站</button>");
    expect(markup).not.toContain("全部想法");
    expect(markup).not.toContain(">收件箱<");
    expect(markup).not.toContain('aria-label="当前文件夹排序方式"');
    expect(markup).not.toContain("document-row__dot");
    expect(markup).not.toContain("folder-entry__toggle");
    expect(markup).not.toContain("folder-entry__menu");
    expect(markup).not.toContain("保存的筛选集合");
    expect(markup).not.toContain("列车想法");
    expect(markup).not.toContain("旧目录");
  });

  it("projects aggregate second ownership without cloning or moving the source document", () => {
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[document]}
        folders={folders}
        aggregateSnapshot={aggregateSnapshot}
        activeFolderId="aggregate:aggregate-folder"
        activeDocumentId={document.id}
        previewGuideHeld={false}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onNavigateAggregateDocument={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
        onAggregateSortModeChange={vi.fn()}
      />
    );

    expect(markup).toContain('aria-label="总集文件树"');
    expect(markup).toContain('aria-label="总集，已展开"');
    expect(markup).toContain("2026-08-31 集合 01");
    expect(markup).toContain("雨夜列车");
    expect(markup).toContain("sidebar-tree__document--aggregate");
    expect(markup).not.toContain("展开全部 1 篇");
    expect(document.folderId).toBe("inbox");
  });

  it("keeps aggregate and tag groups independently expandable and collapsible", () => {
    let expanded = new Set<string>();
    expanded = updateExpandedSidebarGroups(expanded, "tag:列车", "expand");
    expanded = updateExpandedSidebarGroups(expanded, "tag:雨夜", "expand");
    expect([...expanded]).toEqual(["tag:列车", "tag:雨夜"]);

    expanded = updateExpandedSidebarGroups(expanded, "tag:列车", "toggle");
    expect([...expanded]).toEqual(["tag:雨夜"]);
    expanded = updateExpandedSidebarGroups(expanded, "aggregate:folder-a", "expand");
    expect([...expanded]).toEqual(["tag:雨夜", "aggregate:folder-a"]);
  });

  it("focuses the sidebar only from non-interactive primary-button surfaces", () => {
    const blankTarget = { closest: vi.fn(() => null) };
    const buttonTarget = { closest: vi.fn(() => ({ tagName: "BUTTON" })) };

    expect(shouldFocusSidebarFromPointer(0, blankTarget)).toBe(true);
    expect(shouldFocusSidebarFromPointer(0, buttonTarget)).toBe(false);
    expect(shouldFocusSidebarFromPointer(2, blankTarget)).toBe(false);
    expect(shouldFocusSidebarFromPointer(0, null)).toBe(false);
  });

  it("keeps each blank-area collapse menu scoped to one navigation projection", () => {
    expect(SIDEBAR_REGION_COLLAPSE_LABELS).toEqual({
      all: "折叠侧栏全部列表",
      recent: "折叠最近修改列表",
      library: "折叠所有文件夹",
      aggregate: "折叠总集及全部子文件夹",
      tags: "折叠所有标签"
    });
    expect(new Set(Object.values(SIDEBAR_REGION_COLLAPSE_LABELS)).size).toBe(5);
  });

  it("keeps draft rows visible but excludes them from direct reorder", () => {
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[{ ...document, isDraft: true }]}
        folders={folders}
        activeFolderId={RECENT_FOLDER_ID}
        activeDocumentId={document.id}
        previewGuideHeld={false}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
        onReorderDocumentInFolder={vi.fn()}
      />
    );

    expect(markup).toContain("雨夜列车");
    expect(markup).toContain('data-reorder-disabled="true"');
  });

  it("keeps documents in other folders visible while selecting without checkboxes or a mode button", () => {
    const projectFolder: ThoughtFolder = {
      id: "project",
      name: "项目文件夹",
      parentId: null,
      rank: "b0",
      sortMode: "manual",
      accent: "#58a"
    };
    const projectDocument: ThoughtDocument = {
      ...document,
      id: "018f0000-0000-7000-8000-000000000010",
      title: "项目内文档",
      folderId: projectFolder.id,
      viewState: {
        ...document.viewState,
        documentId: "018f0000-0000-7000-8000-000000000010"
      }
    };
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[document, projectDocument]}
        folders={[...folders, projectFolder]}
        activeFolderId={projectFolder.id}
        activeDocumentId={projectDocument.id}
        previewGuideHeld={false}
        selectionMode
        selectedDocumentIds={[projectDocument.id]}
        visibleDocuments={[projectDocument]}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
      />
    );

    expect(markup).toContain("项目内文档");
    expect(markup).toContain("雨夜列车");
    expect(markup).not.toContain("已选 1 篇");
    expect(markup).not.toContain("全选当前");
    expect(markup).not.toContain("一图流查看 1");
    expect(markup).not.toContain("document-row__checkbox");
    expect(markup).not.toContain("批量选择");
  });

  it("initially expands visible folders so their recent documents are discoverable", () => {
    const projectFolder: ThoughtFolder = {
      id: "project",
      name: "项目文件夹",
      parentId: null,
      rank: "b0",
      sortMode: "manual",
      accent: "#58a"
    };
    const projectDocument: ThoughtDocument = {
      ...document,
      id: "018f0000-0000-7000-8000-000000000011",
      title: "默认可见的近期文档",
      folderId: projectFolder.id,
      viewState: {
        ...document.viewState,
        documentId: "018f0000-0000-7000-8000-000000000011"
      }
    };
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[projectDocument]}
        folders={[...folders, projectFolder]}
        activeFolderId="inbox"
        activeDocumentId={null}
        previewGuideHeld={false}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
      />
    );

    expect(markup).toContain('aria-label="项目文件夹，已展开"');
    expect(markup).toContain("默认可见的近期文档");
  });

  it("shows every document without an expansion control when a folder has at most five", () => {
    const parent = { ...folders[0], id: "parent", name: "父文件夹", rank: "b0" };
    const children = Array.from({ length: 5 }, (_, index): ThoughtFolder => ({
      ...folders[0],
      id: `child-${index}`,
      name: `子文件夹 ${index + 1}`,
      parentId: parent.id,
      rank: `a${index}`
    }));
    const parentDocuments = [0, 1].map((index): ThoughtDocument => ({
      ...document,
      id: `018f0000-0000-7000-8000-00000000002${index}`,
      title: `摘要外文档 ${index + 1}`,
      folderId: parent.id,
      sequence: index,
      updatedAt: index,
      viewState: {
        ...document.viewState,
        documentId: `018f0000-0000-7000-8000-00000000002${index}`
      }
    }));
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={parentDocuments}
        folders={[...folders, parent, ...children]}
        activeFolderId="inbox"
        activeDocumentId={null}
        previewGuideHeld={false}
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
      />
    );

    for (const child of children) expect(markup).toContain(child.name);
    expect(markup).toContain("摘要外文档 1");
    expect(markup).toContain("摘要外文档 2");
    expect(markup).not.toContain("展开全部 2 篇");
  });

  it("makes the complete-window double-click action discoverable", () => {
    expect(documentOpenHint(false, true, true)).toBe(
      "单击临时预览，双击固定"
    );
    expect(documentOpenHint(false, false, true)).toBe("单击临时预览，双击固定");
    expect(documentOpenHint(true, true, true)).toBe("单击打开，Ctrl+单击增减选择");
    expect(sidebarDocumentClickIntent(false, true)).toBe("toggle-selection");
    expect(sidebarDocumentClickIntent(true, true)).toBe("toggle-selection");
    expect(sidebarDocumentClickIntent(true, false)).toBe("open-and-clear-selection");
    expect(sidebarDocumentClickIntent(false, false)).toBe("open");
  });

  it("keeps the unorganized folder fixed and exposes every folder sort mode through the menu model", () => {
    expect(isFixedUnorganizedFolder("inbox")).toBe(true);
    expect(isFixedUnorganizedFolder("project")).toBe(false);
    expect(SIDEBAR_FOLDER_SORT_OPTIONS.map(({ value }) => value)).toEqual([
      "manual",
      "updated",
      "created",
      "title"
    ]);
  });

  it("keeps document context expansion bound to its rendered projection", () => {
    expect(sidebarDocumentContainer("project", false, null)).toEqual({
      kind: "folder",
      folderId: "project"
    });
    expect(sidebarDocumentContainer("project", true, "aggregate:batch-a")).toEqual({
      kind: "aggregate-folder",
      folderId: "batch-a"
    });
    expect(sidebarDocumentContainer("project", true, "tag:列车")).toEqual({
      kind: "tag",
      viewId: "tag:列车"
    });
    expect(sidebarDocumentContainer("project", true, null)).toBeNull();

    const aggregateContainer = sidebarDocumentContainer("project", true, "aggregate:batch-a");
    const tagContainer = sidebarDocumentContainer("project", true, "tag:列车");
    expect(aggregateContainer && sidebarDocumentContainerExpanded(
      aggregateContainer,
      new Set(["project"]),
      new Set(["batch-a"]),
      new Set()
    )).toBe(true);
    expect(tagContainer && sidebarDocumentContainerExpanded(
      tagContainer,
      new Set(["project"]),
      new Set(),
      new Set(["tag:列车"])
    )).toBe(true);
  });

  it("auto-expands only ancestors so activating a container cannot undo its click toggle", () => {
    expect(sidebarAutoExpandedAncestorIds(["root", "child"], "child")).toEqual(["root"]);
    expect(sidebarAutoExpandedAncestorIds(["active-tag"], "active-tag")).toEqual([]);
    expect(sidebarAutoExpandedAncestorIds(["child", "root"], "child")).toEqual(["root"]);
  });

  it("targets the whole selected set only when the clicked row belongs to it", () => {
    expect(documentContextIds(true, ["a", "b"], "b")).toEqual(["a", "b"]);
    expect(documentContextIds(true, ["a", "b"], "c")).toEqual(["c"]);
    expect(documentContextIds(false, ["a", "b"], "b")).toEqual(["b"]);
  });

  it("filters selected context targets through a prebuilt document index", () => {
    const documentById = new Map<string, Pick<ThoughtDocument, "isDraft">>([
      ["saved-a", { isDraft: false }],
      ["draft", { isDraft: true }],
      ["saved-b", {}]
    ]);

    expect(eligibleDocumentContextIds(
      ["saved-b", "missing", "draft", "saved-a"],
      documentById
    )).toEqual(["saved-b", "saved-a"]);
  });

  it("keeps filtered results in place while tree rows request atomic navigation", () => {
    expect(sidebarDocumentNavigation("project-a", "project-b", false)).toBe("navigate");
    expect(sidebarDocumentNavigation("project-a", "project-a", false)).toBe("preview");
    expect(sidebarDocumentNavigation(RECENT_FOLDER_ID, "project-b", true)).toBe("preview");
  });

  it("offers a discoverable search exit without intercepting IME composition", () => {
    const markup = renderToStaticMarkup(
      <Sidebar
        documents={[document]}
        folders={folders}
        activeFolderId="inbox"
        activeDocumentId={document.id}
        previewGuideHeld={false}
        query="列车"
        onFolderChange={vi.fn()}
        onPreview={vi.fn()}
        onPin={vi.fn()}
        onPeek={vi.fn()}
      />
    );

    expect(markup).toContain('aria-label="清除搜索"');
    expect(shouldClearSidebarSearch("Escape", "列车")).toBe(true);
    expect(shouldClearSidebarSearch("Escape", "列车", true)).toBe(false);
    expect(shouldClearSidebarSearch("Enter", "列车")).toBe(false);
    expect(shouldClearSidebarSearch("Escape", "")).toBe(false);
  });
});
