// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AggregateSnapshot, ThoughtDocument, ThoughtFolder } from "../types";
import { Sidebar, type SidebarProps } from "./Sidebar";
import { RECENT_FOLDER_ID } from "../utils/library";
import {
  SidebarExpansionSession, defaultSidebarExpansion, loadSidebarExpansion,
  parseSidebarExpansion, persistSidebarExpansion, publishSidebarWindowSeed,
  receiveSidebarWindowSeed, sidebarExpansionKey, type SidebarExpansionSnapshot
} from "../utils/sidebarExpansionPreferences";

const LIBRARY_A = "11111111-1111-4111-8111-111111111111";
const LIBRARY_B = "22222222-2222-4222-8222-222222222222";
const CHILD = "33333333-3333-4333-8333-333333333333";
const folders: ThoughtFolder[] = [
  { id: "inbox", name: "未整理", parentId: null, rank: "a0", sortMode: "manual", accent: "#df7c20" },
  { id: "folder", name: "测试目录", parentId: null, rank: "a1", sortMode: "manual", accent: "#df7c20" }
];
const documents: ThoughtDocument[] = Array.from({ length: 7 }, (_, index) => ({
  id: `document-${index}`, title: `测试想法 ${index}`, body: "测试正文", folderId: "inbox",
  kind: "灵感碎片", tags: ["测试"], updatedLabel: "今天", updatedAt: Date.now() - index * 1000, sequence: index,
  viewState: { documentId: `document-${index}`, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
}));
const aggregate: AggregateSnapshot = {
  rootId: "aggregate-root", rootName: "总集",
  settings: { capacityLimit: 20, activeFolderId: "aggregate-folder", rootSortMode: "manual", updatedAt: 1 },
  folders: [{ id: "aggregate-folder", name: "测试总集子目录", parentId: null, sortMode: "manual", treeRank: 0,
    directDocumentCount: 7, createdAt: 1, updatedAt: 1 }],
  memberships: documents.map(({ id }, index) => ({ documentId: id, folderId: "aggregate-folder", treeRank: index, createdAt: 1, updatedAt: 1 }))
};
const views = { folders, documents, aggregate };
const tag = "tag:%E6%B5%8B%E8%AF%95";
const collapsed: SidebarExpansionSnapshot = {
  folders: [], aggregateRoot: false, aggregateFolders: [], tags: [], recent: false, documentGroups: []
};
const expanded: SidebarExpansionSnapshot = {
  ...defaultSidebarExpansion(views, "recent"), aggregateRoot: true, tags: [tag],
  documentGroups: ["inbox", "folder", "aggregate:aggregate-folder", tag, "__recent__"]
};
const roots = new Set<Root>();
const disposers: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear(); sessionStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom omits CSS.escape; fixture IDs contain only selector-safe ASCII.
  vi.stubGlobal("CSS", { escape: (value: string) => value });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(async () => {
  await act(async () => { roots.forEach((root) => root.unmount()); });
  roots.clear();
  disposers.splice(0).forEach((dispose) => dispose());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function session(libraryId = LIBRARY_A) {
  const result = new SidebarExpansionSession(libraryId);
  result.reconcile(views, "inbox");
  return result;
}
async function mount(overrides: Partial<SidebarProps> = {}, strict = false) {
  const container = document.createElement("div");
  container.className = "app-shell";
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  const onPreview = vi.fn();
  let props: SidebarProps = {
    folders, documents, aggregateSnapshot: aggregate,
    activeFolderId: "inbox", activeDocumentId: "document-0", previewGuideHeld: false,
    onFolderChange: vi.fn(), onPreview, onPin: vi.fn(), onPeek: vi.fn(),
    onCreateFolder: vi.fn(), onEditDocumentTitle: vi.fn(), ...overrides
  };
  async function render(next: Partial<SidebarProps> = {}) {
    props = { ...props, ...next };
    await act(async () => { root.render(strict ? <StrictMode><Sidebar {...props} /></StrictMode> : <Sidebar {...props} />); });
  }
  await render();
  return { container, render, onPreview, close: async () => {
    await act(async () => root.unmount()); roots.delete(root);
  } };
}
function query(container: Element, selector: string) {
  const result = container.querySelector<HTMLElement>(selector);
  expect(result, selector).not.toBeNull();
  return result!;
}
async function click(target: HTMLElement) { await act(async () => target.click()); }

it("explains a local search miss and only expands the scope on request", async () => {
  const onSearchWholeLibraryChange = vi.fn();
  const onQueryChange = vi.fn();
  const view = await mount({
    query: "只在另一目录", visibleDocuments: [], searchScopeName: "测试目录", libraryName: "合成库",
    onSearchWholeLibraryChange, onQueryChange
  });
  const input = query(view.container, '[aria-label="搜索文档"]') as HTMLInputElement;
  const scope = document.getElementById(input.getAttribute("aria-describedby")!);
  expect(scope?.textContent).toContain("测试目录");
  expect(view.container.textContent).toContain("此范围内没有匹配文档");
  expect(onSearchWholeLibraryChange).not.toHaveBeenCalled();
  await click(query(view.container, ".sidebar-search-feedback button"));
  expect(onSearchWholeLibraryChange).toHaveBeenCalledExactlyOnceWith(true);
  expect(onQueryChange).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(input);

  await view.render({ searchWholeLibrary: true, searchPending: true });
  expect(scope?.textContent).toContain("全库 · 合成库");
  expect(view.container.textContent).not.toContain("没有匹配文档");
  await view.render({ searchPending: false });
  expect(view.container.textContent).toContain("整个想法库中没有匹配文档");
  expect(input.value).toBe("只在另一目录");
});

it("shows local matches under the selected folder and keeps the local tree scroll", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
  const expansion = session();
  const expandedFolder = { ...expanded, folders: ["inbox", "folder"] };
  expansion.update(() => expandedFolder);
  const match = { ...documents[0], folderId: "folder", body: "唯一关键词" };
  const nonmatch = { ...documents[1], folderId: "folder" };
  const view = await mount({
    expansionSession: expansion, documents: [match, nonmatch, ...documents.slice(2)],
    activeFolderId: "folder", searchScopeName: "测试目录"
  });
  const tree = query(view.container, ".sidebar-library");
  const body = query(view.container, ".sidebar__scroll-body");
  body.scrollTop = 110;
  await act(async () => { body.dispatchEvent(new Event("scroll")); });
  await view.render({ query: "唯一关键词" });
  expect(view.container.querySelector(".sidebar-search-results")).toBeNull();
  const row = query(tree, '[data-reorder-id="document-0"][data-reorder-parent-id="folder"]');
  expect(row.querySelector("mark")?.textContent).toBe("唯一关键词");
  expect(tree.querySelector('[data-reorder-id="document-1"]')).toBeNull();
  expect(body.scrollTop).toBe(110);
  expect(expansion.exportSnapshot()?.folders).toEqual(expandedFolder.folders);
  await view.render({ query: "" });
  expect(tree.querySelector('[data-reorder-id="document-1"]')).not.toBeNull();
  expect(body.scrollTop).toBe(110);
});

it("keeps a local folder collapsed until its matches are explicitly revealed in the tree", async () => {
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
  const expansion = session();
  expansion.update(() => collapsed);
  const before = expansion.exportSnapshot();
  const folderDocument = { ...documents[0], folderId: "folder" };
  const view = await mount({
    expansionSession: expansion, documents: [...documents.slice(1), folderDocument],
    activeFolderId: "folder", searchScopeName: "测试目录", query: "测试正文"
  });
  const tree = query(view.container, ".sidebar-library");
  expect(tree.querySelector('[data-reorder-id="document-0"]')).toBeNull();
  expect(view.container.textContent).toContain("匹配 1 篇");
  expect(expansion.exportSnapshot()).toEqual(before);
  const reveal = query(view.container, ".sidebar-search-feedback button");
  expect(reveal.textContent).toBe("展开查看");
  await click(reveal);
  expect(tree.querySelector('[data-reorder-id="document-0"][data-reorder-parent-id="folder"]')).not.toBeNull();
  expect(view.onPreview).not.toHaveBeenCalled();
});

it("keeps local aggregate-root results under their aggregate folders", async () => {
  const expansion = session();
  expansion.update(() => ({ ...collapsed, aggregateRoot: true, aggregateFolders: ["aggregate-folder"] }));
  const onNavigateAggregateDocument = vi.fn();
  const view = await mount({ expansionSession: expansion, activeFolderId: "aggregate-root",
    query: "测试正文", visibleDocuments: [documents[0]], onNavigateAggregateDocument });
  const aggregateTree = query(view.container, ".sidebar-aggregate-tree");
  const result = query(aggregateTree, '[data-reorder-id="document-0"][data-reorder-parent-id="aggregate-folder"]');
  expect(result.querySelector("mark")?.textContent).toBe("测试正文");
  expect(aggregateTree.querySelectorAll(".document-row")).toHaveLength(1);
  expect(view.container.querySelector(".sidebar-search-results")).toBeNull();
  await click(query(result, ".document-row__main"));
  expect(view.onPreview).toHaveBeenCalledExactlyOnceWith("document-0", expect.objectContaining({ field: "body" }));
  expect(onNavigateAggregateDocument).not.toHaveBeenCalled();
});

it("paginates every actual occurrence and keeps semantic-only candidates separate", async () => {
  const lexical = { ...documents[0], body: "针 ".repeat(45) };
  const semantic = { ...documents[1], body: "缝补衣物" };
  const toggle = vi.fn();
  const view = await mount({ documents: [lexical, semantic], query: "针", searchWholeLibrary: true,
    visibleDocuments: [lexical, semantic], semanticHits: [{ documentId: semantic.id, score: 0.9, snippet: semantic.body, startOffset: 0, endOffset: 4 }],
    fuzzySearchEnabled: true, onFuzzySearchChange: toggle });
  const results = query(view.container, ".sidebar-search-results");
  const row = query(results, `[data-reorder-id="${lexical.id}"]`);
  await click(query(row, '[aria-label="展开 45 处命中"]'));
  expect(row.querySelectorAll('button[aria-label^="第 "]')).toHaveLength(20);
  await click(query(row, '[aria-label="下一页命中"]'));
  await click(query(row, '[aria-label="下一页命中"]'));
  await click(query(row, '[aria-label^="第 45 处"]'));
  expect(view.onPreview).toHaveBeenCalledWith(lexical.id, expect.objectContaining({ documentStart: 88, documentEnd: 89 }));
  const semanticRow = query(results, `[data-reorder-id="${semantic.id}"]`);
  expect(semanticRow.textContent).toContain("语义");
  expect(semanticRow.querySelector(".document-row__hit-count")).toBeNull();
  await click(query(view.container, '.sidebar-search-options label[title*="意思相近"] input'));
  expect(toggle).toHaveBeenCalledExactlyOnceWith(false);
});

it("shows the number of hits on the row and explains an unavailable index before typing", async () => {
  const doc = { ...documents[0], title: "海港", body: "海边的海风" };
  const configure = vi.fn();
  const view = await mount({ documents: [doc], visibleDocuments: [doc], query: "海", searchWholeLibrary: true,
    fuzzySearchEnabled: true, onFuzzySearchChange: vi.fn(), fuzzySearchHint: "当前库尚未建立语义索引", onConfigureFuzzySearch: configure });
  const row = query(view.container, ".sidebar-search-results .document-row");
  expect(query(row, ".document-row__hit-count").title).toBe("标题 1 · 正文 2");
  expect(query(row, ".document-row__hit-count").getAttribute("aria-label")).toBe("展开 3 处命中");
  await view.render({ query: "" });
  expect(query(view.container, ".sidebar-search-index-status").textContent).toContain("当前库尚未建立语义索引");
  await click(query(view.container, ".sidebar-search-index"));
  expect(configure).toHaveBeenCalledOnce();
});

it("leaves recent documents as ordinary links when searching a different folder", async () => {
  const expansion = session();
  expansion.update(() => ({ ...collapsed, recent: true }));
  const otherDocument = { ...documents[0], folderId: "folder", body: "仅在另一个目录" };
  const view = await mount({ expansionSession: expansion, documents: [otherDocument, ...documents.slice(1)],
    query: "仅在另一个目录" });
  const row = query(view.container, '.sidebar-recent [data-reorder-id="document-0"]');
  expect(view.container.textContent).toContain("此范围内没有匹配文档");
  expect(row.querySelector("mark")).toBeNull();
  await click(query(row, ".document-row__main"));
  expect(view.onPreview).toHaveBeenCalledExactlyOnceWith(otherDocument.id, undefined);

  await view.render({ activeFolderId: RECENT_FOLDER_ID });
  expect(query(view.container, '.sidebar-recent [data-reorder-id="document-0"]').querySelector("mark")?.textContent).toBe("仅在另一个目录");
});

it("flat library search preserves expansion and scroll, deduplicates results and shows ordinary paths", async () => {
  const expansion = session();
  const view = await mount({ expansionSession: expansion });
  const before = expansion.exportSnapshot();
  const body = view.container.querySelector<HTMLElement>(".sidebar__scroll-body")!;
  body.scrollTop = 110;
  await act(async () => { body.dispatchEvent(new Event("scroll")); });
  await view.render({ query: "正文", searchWholeLibrary: true, visibleDocuments: [documents[0], documents[0], { ...documents[1], folderId: "folder" }] });
  const results = view.container.querySelector<HTMLElement>('[aria-label="全库搜索结果"]')!;
  expect(results.querySelectorAll(".document-row")).toHaveLength(2);
  expect(results.textContent).toContain("未整理"); expect(results.textContent).toContain("测试目录");
  expect(expansion.exportSnapshot()).toEqual(before);
  body.scrollTop = 18;
  await act(async () => { body.dispatchEvent(new Event("scroll")); });
  await view.render({ query: "", visibleDocuments: undefined });
  expect(body.scrollTop).toBe(110);
  expect(expansion.exportSnapshot()).toEqual(before);
});
async function rightClick(target: HTMLElement, coordinates = { clientX: 20, clientY: 40 }) {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...coordinates });
  await act(async () => { target.dispatchEvent(event); });
  return event;
}

describe("selected document drag sessions", () => {
  it("starts preview under a stationary pointer and restarts only on a fresh key press", async () => {
    const onPeek = vi.fn(), own = session(); own.update(() => expanded);
    const mounted = await mount({ expansionSession: own, onPeek });
    const row = query(mounted.container, '.sidebar-recent [data-reorder-id="document-2"]');
    await act(async () => { row.dispatchEvent(new MouseEvent("mouseover", { bubbles: true })); });
    expect(onPeek).not.toHaveBeenCalled();
    await mounted.render({ previewGuideHeld: true });
    expect(onPeek).toHaveBeenCalledExactlyOnceWith("document-2");
    await mounted.render({ onPeek: id => onPeek(id) });
    expect(onPeek).toHaveBeenCalledTimes(1);
    await mounted.render({ previewGuideHeld: false });
    await mounted.render({ previewGuideHeld: true });
    expect(onPeek).toHaveBeenCalledTimes(2);
    await act(async () => row.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body })));
    await mounted.render({ previewGuideHeld: false });
    await mounted.render({ previewGuideHeld: true });
    expect(onPeek).toHaveBeenCalledTimes(2);
  });

  it("selects a Shift range without opening documents, including when ordinary click is disabled", async () => {
    const onSelectVisibleDocuments = vi.fn(), onSelectionModeChange = vi.fn();
    const own = session(); own.update(() => expanded);
    const mounted = await mount({ expansionSession: own, singleClickOpens: false, onSelectVisibleDocuments, onSelectionModeChange });
    const row = (id: number) => query(mounted.container, `.sidebar-recent [data-reorder-id="document-${id}"] button`);
    await click(row(1));
    await act(async () => row(4).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(onSelectVisibleDocuments).toHaveBeenLastCalledWith(["document-1", "document-2", "document-3", "document-4"]);
    await act(async () => row(0).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true })));
    expect(onSelectVisibleDocuments).toHaveBeenLastCalledWith(["document-0", "document-1"]);
    expect(onSelectionModeChange).toHaveBeenLastCalledWith(true);
    expect(mounted.onPreview).not.toHaveBeenCalled();
  });
  it.each([true, false])("disabled single click keeps focus and selection unchanged; explicit opening retains window rules (tabs=%s)", async multiTabEnabled => {
    const onPin = vi.fn(), onOpenInNewWindow = vi.fn(), onToggleDocumentSelection = vi.fn();
    const onSelectionModeChange = vi.fn();
    const own = session(); own.update(() => expanded);
    const p = await mount({ expansionSession: own, singleClickOpens: false, multiTabEnabled, onPin,
      onOpenInNewWindow, onToggleDocumentSelection, onSelectionModeChange });
    const row = query(p.container, '.sidebar-recent .document-row__main');
    const input = document.createElement("textarea"); document.body.append(input); input.focus();
    const down = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    await act(async () => { row.dispatchEvent(down); });
    expect(down.defaultPrevented).toBe(true);
    await click(row);
    expect(document.activeElement).toBe(input);
    expect(onToggleDocumentSelection).not.toHaveBeenCalled();
    expect(onSelectionModeChange).not.toHaveBeenCalled();
    expect(p.onPreview).not.toHaveBeenCalled(); expect(onPin).not.toHaveBeenCalled();
    await act(async () => { row.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true })); });
    expect(onToggleDocumentSelection).toHaveBeenCalledWith("document-0");
    await p.render({ selectionMode: true, selectedDocumentIds: ["document-0"] });
    await act(async () => row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })));
    expect(multiTabEnabled ? onPin : onOpenInNewWindow).toHaveBeenCalledWith("document-0");
    expect(onSelectionModeChange).toHaveBeenLastCalledWith(false);
    await rightClick(row);
    const open = Array.from(p.container.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
      .find(button => button.textContent === "打开")!;
    expect(open).toBeTruthy(); await click(open);
    if (!multiTabEnabled) expect(p.onPreview).toHaveBeenCalledWith("document-0");
  });

  it.each([false, true])("keeps Alt preview out of formal navigation and selection (selection=%s)", async selectionMode => {
    const onPeek = vi.fn();
    const onFolderChange = vi.fn();
    const onNavigateDocument = vi.fn();
    const onPin = vi.fn();
    const onOpenInNewWindow = vi.fn();
    const own = session(); own.update(() => expanded);
    const onToggleDocumentSelection = vi.fn(), onSelectionModeChange = vi.fn();
    const mounted = await mount({ expansionSession: own, previewGuideHeld: true, selectionMode,
      selectedDocumentIds: selectionMode ? ["document-0"] : [], onToggleDocumentSelection, onSelectionModeChange,
      onPeek, onFolderChange, onNavigateDocument, onPin, onOpenInNewWindow, multiTabEnabled: true });
    const row = query(mounted.container, '.sidebar-recent [data-reorder-id="document-2"] button');
    await act(async () => {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
      row.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, altKey: true }));
    });
    expect(onPeek).toHaveBeenCalledWith("document-2");
    expect(mounted.onPreview).not.toHaveBeenCalled();
    expect(onFolderChange).not.toHaveBeenCalled();
    expect(onNavigateDocument).not.toHaveBeenCalled();
    expect(onPin).not.toHaveBeenCalled();
    expect(onOpenInNewWindow).not.toHaveBeenCalled();
    expect(onToggleDocumentSelection).not.toHaveBeenCalled(); expect(onSelectionModeChange).not.toHaveBeenCalled();
    await mounted.render({ previewGuideHeld: false });
    await click(query(mounted.container, '.sidebar-recent [data-reorder-id="document-2"] button'));
    expect(mounted.onPreview).toHaveBeenCalledWith("document-2", undefined);
  });
  it.each(["document-0", "document-2"])("captures the right group when dragging %s without changing the selection", async id => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(260);
    const own = session();
    own.update(() => ({ ...expanded, folders: ["inbox", "folder"] }));
    const onMoveTreeItem = vi.fn();
    const onToggleDocumentSelection = vi.fn();
    const onSelectionModeChange = vi.fn();
    const mounted = await mount({ expansionSession: own, onMoveTreeItem,
      selectionMode: true, selectedDocumentIds: ["document-0", "document-1"],
      onToggleDocumentSelection, onSelectionModeChange });
    const source = query(mounted.container, `.sidebar-tree [data-reorder-id="${id}"] .document-row__main`);
    const destination = query(mounted.container, '.sidebar-tree [data-reorder-kind="folder"][data-reorder-id="folder"]');
    vi.spyOn(destination, "getBoundingClientRect").mockReturnValue({ top: 100, height: 40 } as DOMRect);
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [destination] });
    disposers.push(() => { Reflect.deleteProperty(document, "elementsFromPoint"); });
    const pointer = (type: string, clientY: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: 20, clientY });
      Object.defineProperty(event, "pointerId", { value: 1 });
      return event;
    };
    await act(async () => {
      source.dispatchEvent(pointer("pointerdown", 10));
      window.dispatchEvent(pointer("pointermove", 120));
      window.dispatchEvent(pointer("pointerup", 120));
      source.click();
    });
    expect(onMoveTreeItem).toHaveBeenCalledOnce();
    expect(onMoveTreeItem.mock.calls[0][0].documentIds).toEqual(id === "document-0" ? ["document-0", "document-1"] : ["document-2"]);
    expect(onMoveTreeItem.mock.calls[0][1]).toMatchObject({ id: "folder", placement: "inside" });
    expect(onToggleDocumentSelection).not.toHaveBeenCalled();
    expect(onSelectionModeChange).not.toHaveBeenCalled();
    expect(mounted.onPreview).not.toHaveBeenCalled();
  });
});

describe("library sidebar recovery and window-local expansion", () => {
  it.each(["library", "aggregate"])("%s summary is a projection of the complete configured order, including the active extra document", async space => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
    const own = session(); own.update(() => ({ ...expanded, documentGroups: [] }));
    // Deliberately oppose updated time and configured title order.
    const many = Array.from({ length: 23 }, (_, i) => ({ ...documents[0], id: `document-${i}`, updatedAt: Date.now() - i * 1000 }));
    const docs = many.map((doc, i) => ({ ...doc, title: `顺序 ${String(22 - i).padStart(2, "0")}` }));
    const sortedFolders = folders.map(folder => ({ ...folder, sortMode: "title" as const }));
    const sortedAggregate = { ...aggregate, folders: aggregate.folders.map(folder => ({ ...folder, sortMode: "title" as const })),
      memberships: many.map(({ id }, i) => ({ ...aggregate.memberships[0], documentId: id, treeRank: i })) };
    const p = await mount({ documents: docs, folders: sortedFolders, aggregateSnapshot: sortedAggregate,
      expansionSession: own, activeDocumentId: "document-0", documentSortMode: "title" });
    const region = query(p.container, space === "library" ? ".sidebar-library" : ".sidebar-aggregate-tree");
    const ids = () => [...region.querySelectorAll<HTMLElement>('[data-reorder-kind="document"]')].map(el => el.dataset.reorderId);
    const inOrder = Array.from({ length: 23 }, (_, i) => `document-${22 - i}`);
    expect(ids()).toEqual([...inOrder.slice(0, 20), "document-0"]);
    await click(query(region, ".sidebar-tree__expand-documents"));
    expect(ids()).toEqual(inOrder);
    expect(region.querySelector(".sidebar-tree__expand-documents")).toBeNull();
  });

  it("waits for a new draft to become visible before revealing it, without taking editor focus or navigating", async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
    const own = session(); own.update(() => collapsed);
    const onFolderChange = vi.fn();
    const input = document.createElement("textarea"); document.body.append(input); input.focus();
    const p = await mount({ expansionSession: own, onFolderChange,
      revealRequest: { id: "new", kind: "document", space: "library", requestId: "creation" } });
    expect(own.getSnapshot()!.folders).toEqual([]);
    await p.render({ documents: [...documents, { ...documents[0], id: "new", folderId: "folder" }] });
    expect(own.getSnapshot()!.folders).toContain("folder");
    expect(own.getSnapshot()!.documentGroups).toContain("folder");
    expect(document.activeElement).toBe(input);
    expect(onFolderChange).not.toHaveBeenCalled(); expect(p.onPreview).not.toHaveBeenCalled();
  });

  it("folder menu only toggles its own list and resets its summary without clearing descendant preferences", async () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ top: 0, left: 0, width: 260, height: 36, right: 260, bottom: 36 } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(720);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
    const own = session();
    own.update(() => expanded);
    const onFolderChange = vi.fn();
    const a = await mount({ expansionSession: own, onFolderChange });
    await rightClick(query(a.container, '[data-reorder-id="inbox"] button'));
    let action = query(a.container, '[role="menuitem"]');
    expect(action.textContent).toBe('收起文件夹');
    await click(action);
    expect(onFolderChange).not.toHaveBeenCalled();
    expect(own.exportSnapshot()!.documentGroups).not.toContain('inbox');
    expect(own.exportSnapshot()!.documentGroups).toContain('folder');
    expect(own.exportSnapshot()!.documentGroups).toContain('aggregate:aggregate-folder');
    await rightClick(query(a.container, '[data-reorder-id="inbox"] button'));
    action = query(a.container, '[role="menuitem"]');
    expect(action.textContent).toBe('展开文件夹');
    await click(action);
    expect(a.container.querySelectorAll('.sidebar-tree .document-row')).toHaveLength(7);
    expect(onFolderChange).not.toHaveBeenCalled();
    await rightClick(query(a.container, '.sidebar-tree__folder--aggregate-root button'));
    expect(query(a.container, '[role="menuitem"]').textContent).toBe('收起文件夹');
    await click(query(a.container, '[role="menuitem"]'));
    expect(own.exportSnapshot()!.aggregateRoot).toBe(false);
    expect(onFolderChange).not.toHaveBeenCalled();
  });

  it("pins sidebar double clicks in multitab mode and keeps the explicit new-window menu second", async () => {
    const onPin = vi.fn(), onOpenInNewWindow = vi.fn();
    const a = await mount({ multiTabEnabled: true, onPin, onOpenInNewWindow });
    const row = query(a.container, '.document-row button');
    await act(async () => { row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(onPin).toHaveBeenCalledWith('document-0');
    expect(onOpenInNewWindow).not.toHaveBeenCalled();
    await rightClick(row);
    const menu = query(a.container, '[role="menu"]');
    expect(menu.closest('.sidebar')).toBeNull();
    const actions = menu.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect([...actions].slice(0, 2).map(el => el.textContent)).toEqual(['打开', '在新窗口中打开']);
    await click(actions[1]);
    expect(onOpenInNewWindow).toHaveBeenCalledWith('document-0');
    await a.render({ multiTabEnabled: false });
    onPin.mockClear(); onOpenInNewWindow.mockClear();
    await act(async () => { query(a.container, '.document-row button').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); });
    expect(onPin).not.toHaveBeenCalled();
    expect(onOpenInNewWindow).toHaveBeenCalledWith('document-0');
  });

  it("proposes a title for the clicked eligible document and keeps batch commands on the frozen selection", async () => {
    const onFolderDocumentAction = vi.fn(), onPairDocuments = vi.fn();
    const docs = documents.map((doc, index) => ({ ...doc, titleOrigin: "temporary" as const, titleLocked: index === 1 }));
    const view = await mount({ documents: docs, activeFolderId: "recent", onFolderDocumentAction, onPairDocuments });
    const row = (id: string) => query(view.container, `.sidebar-recent [data-reorder-id="${id}"] .document-row__main`);
    const action = (name: string) => view.container.querySelector<HTMLButtonElement>(`[data-menu-key="${name}"]`);
    await rightClick(row("document-0"));
    expect(action("AI 拟题")).toBeNull();
    await click(action("更多")!);
    await click(action("AI 拟题")!);
    expect(onFolderDocumentAction).toHaveBeenCalledExactlyOnceWith("inbox", "propose", "document-0");
    await rightClick(row("document-1"));
    await click(action("更多")!);
    expect(action("AI 拟题")?.disabled).toBe(true);
    await view.render({ selectionMode: true, selectedDocumentIds: ["document-0", "document-1"] });
    await rightClick(row("document-1"));
    expect(action("AI 拟题")).toBeNull();
    await click(action("拼接两篇")!);
    expect(onPairDocuments).toHaveBeenCalledExactlyOnceWith(["document-0", "document-1"]);
    expect(onFolderDocumentAction).toHaveBeenCalledTimes(1);
  });

  it("opens the complete scrollable destination list beside its parent and moves to its last entry", async () => {
    const onMoveDocument = vi.fn();
    const destinations = Array.from({ length: 15 }, (_, i) => ({
      ...folders[1], id: `dest-${i}`, name: `目标 ${i}`, rank: String(i).padStart(2, "0")
    }));
    const view = await mount({ activeFolderId: "recent", folders: [folders[0], ...destinations], onMoveDocument });
    await rightClick(query(view.container, '.sidebar-recent [data-reorder-id="document-0"] .document-row__main'));
    const trigger = query(view.container, '[data-menu-key="移动到"]');
    const root = trigger.closest('[role="menu"]');
    await click(trigger);
    const submenu = query(view.container, '[role="menu"][aria-label="移动到"]');
    expect(trigger.closest('[role="menu"]')).toBe(root);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(submenu.querySelectorAll("[data-menu-key]")).toHaveLength(16);
    await click(trigger);
    expect(view.container.querySelectorAll('[role="menu"]')).toHaveLength(1);
    await click(trigger);
    await click(query(view.container, '[data-menu-key="dest-14"]'));
    expect(onMoveDocument).toHaveBeenCalledExactlyOnceWith("document-0", "dest-14");
    expect(view.container.querySelector('[role="menu"]')).toBeNull();
  });

  it.each([false, true])("restores the last closed window in either close order (reverse=%s)", async (reverse) => {
    const a = session();
    const b = session();
    a.update(() => collapsed);
    b.update(() => expanded);
    expect(loadSidebarExpansion(LIBRARY_A)).toBeNull();
    const order = reverse ? [b, a] : [a, b];
    await order[0].closeWindow(async () => {});
    expect(a.getSnapshot()).toEqual(collapsed);
    expect(b.getSnapshot()).toEqual(expanded);
    await order[1].closeWindow(async () => {});
    expect(session().getSnapshot()).toEqual(reverse ? collapsed : expanded);
  });

  it("rolls back a failed native close and leaves the window state intact", async () => {
    persistSidebarExpansion(LIBRARY_A, expanded);
    const a = session();
    a.update(() => collapsed);
    const destroy = vi.fn().mockRejectedValue(new Error("native close rejected"));
    await expect(a.closeWindow(destroy)).rejects.toThrow("native close rejected");
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(loadSidebarExpansion(LIBRARY_A)).toEqual(expanded);
    expect(a.getSnapshot()).toEqual(collapsed);
  });

  it("serializes overlapping final closes using the browser lock", async () => {
    let tail = Promise.resolve();
    const request = vi.fn((_key, callback) => {
      const next = tail.then(callback); tail = next; return next;
    });
    vi.stubGlobal("navigator", { locks: { request } });
    const a = session(); const b = session();
    a.update(() => collapsed); b.update(() => expanded);
    const closed: string[] = [];
    await Promise.all([
      a.closeWindow(async () => { await Promise.resolve(); closed.push("a"); }),
      b.closeWindow(async () => { closed.push("b"); })
    ]);
    expect(closed).toEqual(["a", "b"]);
    expect(session().getSnapshot()).toEqual(expanded);
  });

  it("does not roll back another window's successful library exit with identical preferences", async () => {
    persistSidebarExpansion(LIBRARY_A, expanded);
    const a = session(); const b = session();
    a.update(() => collapsed); b.update(() => collapsed);
    await expect(a.closeWindow(async () => {
      b.remember();
      throw new Error("close rejected after another library exit");
    })).rejects.toThrow("close rejected");
    expect(loadSidebarExpansion(LIBRARY_A)).toEqual(collapsed);
  });

  it("keeps UUID libraries isolated and does not save a failed loading placeholder", () => {
    persistSidebarExpansion(LIBRARY_A, expanded);
    const loading = new SidebarExpansionSession(LIBRARY_A);
    expect(loading.remember()).toBe(false);
    expect(loadSidebarExpansion(LIBRARY_A)).toEqual(expanded);
    const b = session(LIBRARY_B); b.update(() => collapsed); b.remember();
    expect(session().getSnapshot()).toEqual(expanded);
    expect(session(LIBRARY_B).getSnapshot()).toEqual(collapsed);
  });

  it("prunes removed view IDs and preserves collapsed state across data refreshes", () => {
    persistSidebarExpansion(LIBRARY_A, { ...expanded, folders: [...expanded.folders, "deleted"], tags: [tag, "tag:deleted"], documentGroups: [...expanded.documentGroups, "deleted", "tag:deleted"] });
    const a = session();
    expect(a.getSnapshot()).toEqual(expanded);
    a.reconcile({ folders: [folders[0]], documents: [], aggregate: null }, "inbox");
    expect(a.getSnapshot()).toEqual({ ...expanded, folders: ["inbox"], tags: [], aggregateFolders: [], documentGroups: ["inbox", "__recent__"] });
    a.update(() => collapsed);
    a.reconcile(views, "inbox");
    expect(a.getSnapshot()?.folders).toEqual(["folder"]); // only the newly added view expands
    a.update(() => collapsed);
    a.reconcile({ ...views, folders: [...folders], documents: [...documents] }, "inbox");
    expect(a.getSnapshot()).toEqual(collapsed);
  });

  it.each(["{bad", JSON.stringify({ version: 0, libraryId: LIBRARY_A, state: expanded }),
    JSON.stringify({ version: 1, libraryId: LIBRARY_B, state: expanded }), " ".repeat(512 * 1024 + 1),
    JSON.stringify({ version: 1, libraryId: LIBRARY_A, state: { ...expanded, recent: "yes" } })
  ])("falls back safely for corrupt, old, foreign or oversized storage %#", (raw) => {
    localStorage.setItem(sidebarExpansionKey(LIBRARY_A)!, raw);
    expect(session().getSnapshot()).toEqual(defaultSidebarExpansion(views, "inbox"));
  });

  it("bounds ID counts and fields and tolerates storage access/write failures", async () => {
    expect(parseSidebarExpansion({ ...expanded, folders: Array(10_001).fill("folder") })).toBeNull();
    expect(parseSidebarExpansion({ ...expanded, tags: [42] })).toBeNull();
    expect(sidebarExpansionKey("../invalid")).toBeNull();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    const a = session(); expect(a.remember()).toBe(false);
    const destroy = vi.fn().mockResolvedValue(undefined);
    await a.closeWindow(destroy); expect(destroy).toHaveBeenCalledOnce();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => { throw new Error("denied"); });
    expect(session().getSnapshot()).toEqual(defaultSidebarExpansion(views, "inbox"));
  });

  it.each(["before", "after"])("copies only the addressed parent's initial state when published %s child startup", (order) => {
    const parent = session(); parent.update(() => expanded);
    const child = session(); const existing = session();
    if (order === "before") publishSidebarWindowSeed(CHILD, parent);
    disposers.push(receiveSidebarWindowSeed(CHILD, child));
    if (order === "after") {
      publishSidebarWindowSeed(CHILD, parent);
      const key = `thoughtrail.sidebar.initial.v1:${CHILD}`;
      window.dispatchEvent(new StorageEvent("storage", { key, storageArea: localStorage }));
    }
    expect(child.getSnapshot()).toEqual(expanded);
    expect(existing.getSnapshot()).toEqual(defaultSidebarExpansion(views, "inbox"));
    parent.update(() => collapsed);
    expect(child.getSnapshot()).toEqual(expanded);
    expect(localStorage.getItem(`thoughtrail.sidebar.initial.v1:${CHILD}`)).toBeNull();
  });

  it("ignores expired, foreign and late seeds after interaction", () => {
    const parent = session(); parent.update(() => expanded);
    const expired = session(); publishSidebarWindowSeed(CHILD, parent, localStorage, Date.now() - 120_001);
    disposers.push(receiveSidebarWindowSeed(CHILD, expired));
    expect(expired.getSnapshot()?.recent).toBe(false);
    const foreign = session(LIBRARY_B); publishSidebarWindowSeed(CHILD, parent);
    disposers.push(receiveSidebarWindowSeed(CHILD, foreign));
    expect(foreign.getSnapshot()?.recent).toBe(false);
    const touched = session(); touched.update(() => collapsed); publishSidebarWindowSeed(CHILD, parent);
    disposers.push(receiveSidebarWindowSeed(CHILD, touched));
    expect(touched.getSnapshot()).toEqual(collapsed);
  });
});

describe("mounted sidebar interactions", () => {
  it("folds on a click in every view and opens the place as one page only from its own button", async () => {
    const onFolderChange = vi.fn(), onOpenFlow = vi.fn();
    const a = await mount({ onFolderChange, onOpenFlow });
    const entry = () => query(a.container, ".tag-filter-entry"), row = () => query(entry(), ".folder-row");
    for (const flowMode of [false, true]) {
      await a.render({ flowMode });
      await click(row());
      expect([row().getAttribute("aria-expanded"), !!entry().querySelector(".sidebar-filter-results")]).toEqual(["true", true]);
      await click(row());
      expect([row().getAttribute("aria-expanded"), !!entry().querySelector(".sidebar-filter-results")]).toEqual(["false", false]);
    }
    expect(onFolderChange).not.toHaveBeenCalled();
    await click(query(entry(), ".folder-row__flow"));
    expect(onOpenFlow).toHaveBeenCalledExactlyOnceWith(tag);
    expect(a.onPreview).not.toHaveBeenCalled();
  });

  it("walks the rows with the arrow keys and folds with left and right", async () => {
    const a = await mount({ onOpenFlow: vi.fn() });
    await click(a.container.querySelectorAll<HTMLElement>('.sidebar-sections [role="tab"]')[1]);
    const rows = () => [...a.container.querySelectorAll<HTMLElement>(".sidebar-recent .document-row__main")];
    const key = (name: string) => act(async () => { document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })); });
    rows()[0].focus();
    await key("ArrowDown"); expect(document.activeElement).toBe(rows()[1]);
    await key("ArrowUp"); await key("ArrowUp"); expect(document.activeElement).toBe(rows()[0]);
    await click(a.container.querySelectorAll<HTMLElement>('.sidebar-sections [role="tab"]')[2]);
    const row = query(a.container, ".tag-filter-row"); row.focus();
    await key("ArrowRight"); expect(row.getAttribute("aria-expanded")).toBe("true");
    await key("ArrowRight"); expect(document.activeElement?.className).toBe("document-row__main");
    row.focus(); await key("ArrowLeft"); expect(row.getAttribute("aria-expanded")).toBe("false");
    expect(a.onPreview).not.toHaveBeenCalled();
    const tab = () => a.container.querySelector<HTMLElement>('.sidebar-sections [aria-selected="true"]')!;
    tab().focus(); await key("ArrowLeft"); expect([tab().textContent, document.activeElement]).toEqual(["最近", tab()]);
  });

  it("restores every expansion type after loading and a real StrictMode remount, and survives hiding", async () => {
    persistSidebarExpansion(LIBRARY_A, expanded);
    const a = await mount({ expansionSession: new SidebarExpansionSession(LIBRARY_A), expansionReady: false, documents: [], folders: [], aggregateSnapshot: null }, true);
    await a.render({ expansionReady: true, documents, folders, aggregateSnapshot: aggregate });
    expect(a.container.querySelectorAll('.sidebar-recent .document-row')).toHaveLength(7);
    expect(a.container.querySelectorAll('.tag-filter-entry .document-row')).toHaveLength(7);
    expect(a.container.querySelectorAll('.sidebar-aggregate-tree .document-row')).toHaveLength(7);
    a.container.hidden = true; await a.render(); a.container.hidden = false;
    expect(query(a.container, '.tag-filter-row').getAttribute('aria-expanded')).toBe('true');
    await a.close();
    const b = await mount({ expansionSession: new SidebarExpansionSession(LIBRARY_A) }, true);
    expect(b.container.querySelectorAll('.sidebar-recent .document-row')).toHaveLength(7);
    persistSidebarExpansion(LIBRARY_A, collapsed);
    const c = await mount({ expansionSession: new SidebarExpansionSession(LIBRARY_A), activeFolderId: "aggregate:aggregate-folder" }, true);
    expect(query(c.container, '.sidebar-tree__folder--aggregate-root button').getAttribute('aria-expanded')).toBe('false');
  });

  it.each([
    [".sidebar__fixed-header", "折叠侧栏全部列表"],
    [".sidebar-primary-actions", "折叠侧栏全部列表"],
    [".sidebar-library", "折叠所有文件夹"],
    [".sidebar-tree", "折叠所有文件夹"],
    [".tag-filter-list", "折叠所有标签"],
    [".sidebar__scroll-body", "折叠所有文件夹"]
  ])("gives %s blank space only its own collapse menu", async (selector, label) => {
    const store = session(); store.update(() => expanded);
    const a = await mount({ expansionSession: store });
    const event = await rightClick(query(a.container, selector));
    expect(event.defaultPrevented).toBe(true);
    const menu = query(a.container, '[role="menu"]');
    const items = [...menu.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(items.map(item => item.textContent)).toEqual([label]);
    await click(items.find(item => item.textContent === label)!);
    const result = store.getSnapshot()!;
    if (label === "折叠侧栏全部列表") {
      expect(result).toEqual(collapsed);
    } else if (label === "折叠所有文件夹") {
      expect(result.folders).toEqual(["inbox"]); expect(result.aggregateRoot).toBe(true); expect(result.tags).toEqual([tag]);
      expect(result.documentGroups).toContain("__recent__");
    } else if (label === "折叠总集及全部子文件夹") {
      expect(result.aggregateRoot).toBe(false); expect(result.aggregateFolders).toEqual([]); expect(result.tags).toEqual([tag]);
    } else { expect(result.tags).toEqual([]); expect(result.aggregateRoot).toBe(true); }
  });

  it("leaves document/folder/tag menus and buttons/inputs/existing menus/scrollbars alone", async () => {
    const a = await mount({ activeFolderId: "recent" });
    await rightClick(query(a.container, '.sidebar-recent .document-row'));
    expect(a.container.querySelector('.sidebar-context-menu--region')).toBeNull();
    expect(query(a.container, '[role="menu"]').textContent).toContain('重命名');
    const menu = query(a.container, '[role="menu"]');
    const menuEvent = await rightClick(menu); expect(menuEvent.defaultPrevented).toBe(false);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await rightClick(query(a.container, '.sidebar-tree__folder--aggregate-root button'));
    expect(query(a.container, '[role="menu"]').getAttribute('aria-label')).toBe('总集的操作');
    expect(a.container.querySelector('.sidebar-context-menu--region')).toBeNull();
    await rightClick(query(a.container, '.tag-filter-row'));
    expect(a.container.querySelector('.sidebar-context-menu--region')).toBeNull();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    const search = query(a.container, '.sidebar-primary-actions__search');
    expect((await rightClick(search)).defaultPrevented).toBe(false);
    await click(search);
    expect((await rightClick(query(a.container, 'input'))).defaultPrevented).toBe(false);
    const scroller = query(a.container, '.sidebar__scroll-body');
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 260, height: 600 } as DOMRect);
    Object.defineProperties(scroller, { clientWidth: { value: 250 }, clientHeight: { value: 600 } });
    expect((await rightClick(scroller, { clientX: 256, clientY: 100 })).defaultPrevented).toBe(true);
    expect(a.container.querySelector('.sidebar-context-menu--region')).not.toBeNull();
  });

  it("lists one section at a time, only those with something in them, and follows a reveal", async () => {
    sessionStorage.clear();
    const a = await mount();
    const tabs = () => [...a.container.querySelectorAll<HTMLElement>('.sidebar-sections [role="tab"]')];
    const shown = () => [".sidebar-library", ".sidebar-recent", ".sidebar-aggregate-tree", ".tag-filter-list"]
      .filter(selector => { const region = a.container.querySelector<HTMLElement>(selector); return region && !region.hidden; });
    expect(tabs().map(tab => tab.textContent)).toEqual(["目录", "最近", "标签"]);
    expect(shown()).toEqual([".sidebar-library", ".sidebar-aggregate-tree"]);
    await click(tabs()[2]); expect(shown()).toEqual([".tag-filter-list"]);
    await click(tabs()[1]); expect(shown()).toEqual([".sidebar-recent"]);
    expect(a.container.querySelectorAll(".sidebar-recent .document-row").length).toBeGreaterThan(0);
    await a.render({ revealRequest: { id: "document-0", kind: "document", space: "library", requestId: "reveal" } });
    expect(shown()).toEqual([".sidebar-library", ".sidebar-aggregate-tree"]);
    await a.render({ aggregateSnapshot: null, documents: documents.map(doc => ({ ...doc, tags: [] })) });
    expect(tabs().map(tab => tab.textContent)).toEqual(["目录", "最近"]);
  });

  it("keeps collapsing everything local, preserves navigation, and restores it after closing", async () => {
    const aStore = session(); aStore.update(() => expanded);
    const bStore = session(); bStore.update(() => expanded);
    const onFolderChange = vi.fn();
    const a = await mount({ expansionSession: aStore, activeFolderId: "recent", onFolderChange });
    const b = await mount({ expansionSession: bStore, activeFolderId: "recent" });
    await rightClick(query(a.container, ".sidebar__fixed-header"));
    expect(a.container.querySelectorAll('[role="menu"]')).toHaveLength(1);
    await click([...a.container.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(item => item.textContent === "折叠侧栏全部列表")!);
    expect(onFolderChange).not.toHaveBeenCalled();
    expect(a.onPreview).not.toHaveBeenCalled();
    expect(query(a.container, '.tag-filter-row').getAttribute('aria-expanded')).toBe('false');
    expect(query(b.container, '.tag-filter-row').getAttribute('aria-expanded')).toBe('true');
    expect(bStore.getSnapshot()).toEqual(expanded);
    const saved = aStore.getSnapshot();
    await bStore.closeWindow(async () => { await b.close(); });
    await aStore.closeWindow(async () => { await a.close(); });
    const restored = session();
    expect(restored.getSnapshot()).toEqual(saved);
    const restarted = await mount({ expansionSession: restored, activeFolderId: 'recent' });
    await click(query(restarted.container, '.tag-filter-row'));
    expect(query(restarted.container, '.tag-filter-row').getAttribute('aria-expanded')).toBe('true');
    expect(restarted.container.querySelector('.tag-filter-entry .document-row')).not.toBeNull();
  });

  it("opens a tag's drafts when the writer asks for them from a page", async () => {
    sessionStorage.clear();
    const a = await mount();
    await a.render({ revealRequest: { id: tag, kind: "tag", space: "library", requestId: "tag" } });
    expect(query(a.container, '.sidebar-sections [aria-selected="true"]').textContent).toBe("标签");
    expect(a.container.querySelectorAll('.tag-filter-entry .document-row')).toHaveLength(7);
    await click(query(a.container, ".tag-filter-row"));
    expect(a.container.querySelectorAll('.tag-filter-entry .document-row')).toHaveLength(0);
  });

  it("offers the recent drafts as one page from their blank space", async () => {
    const onOpenFlow = vi.fn(), a = await mount({ onOpenFlow });
    await rightClick(query(a.container, ".sidebar-recent"));
    const items = [...a.container.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    expect(items.map(item => item.textContent)).toEqual(["一图流（连续阅读）"]);
    await click(items[0]); expect(onOpenFlow).toHaveBeenCalledExactlyOnceWith("recent");
  });

  it.each([
    [".sidebar__fixed-header", 44],
    [".tag-filter-list", 44],
    [".sidebar-recent .document-row", 260],
    ['.sidebar-tree [data-reorder-kind="folder"]', 180],
    ['.sidebar-tree__folder--aggregate button', 170],
    ['.tag-filter-row', 112]
  ])("places %s by its actual rendered menu height (%s px)", async (selector, height) => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.sidebar__scroll-body') ? 720 : 38;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(280);
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.matches('.sidebar-context-menu')) return { width: 208, height } as DOMRect;
      return original.call(this);
    });
    const own = session(); own.update(() => expanded);
    const a = await mount({ expansionSession: own, activeFolderId: 'recent', onManageTags: vi.fn(), onRenameFolder: vi.fn() });
    // The short menu fits below the pointer; tall document/folder menus flip above it.
    await rightClick(query(a.container, selector), { clientX: 40, clientY: window.innerHeight - 64 });
    let menu = query(a.container, '[role="menu"]');
    expect(menu.style.left).toBe('40px');
    expect(menu.style.top).toBe(`${height <= 56 ? window.innerHeight - 64 : window.innerHeight - 64 - height}px`);
    expect(menu.style.visibility).toBe('visible');
    expect(menu.closest('.sidebar__scroll-body')).toBeNull();
    // Both edges require avoidance; the pointer remains at the menu's lower-right corner.
    await rightClick(query(a.container, selector), { clientX: window.innerWidth - 10, clientY: window.innerHeight - 10 });
    menu = query(a.container, '[role="menu"]');
    expect(menu.style.left).toBe(`${window.innerWidth - 10 - 208}px`);
    expect(menu.style.top).toBe(`${window.innerHeight - 10 - height}px`);
    expect(a.container.querySelectorAll('[role="menu"]')).toHaveLength(1);
  });

  it("remeasures an open menu when its content size changes", async () => {
    let height = 40;
    let resizeMenu: (() => void) | undefined;
    const original = HTMLElement.prototype.getBoundingClientRect;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.matches('.sidebar-context-menu') ? { width: 208, height } as DOMRect : original.call(this);
    });
    vi.stubGlobal('ResizeObserver', class {
      constructor(private callback: () => void) {}
      observe(element: HTMLElement) { if (element.matches('.sidebar-context-menu')) resizeMenu = this.callback; }
      unobserve() {} disconnect() {}
    });
    const a = await mount();
    await rightClick(query(a.container, '.sidebar__fixed-header'), { clientX: 50, clientY: 700 });
    const menu = query(a.container, '[role="menu"]');
    expect(menu.style.top).toBe('700px');
    height = 150;
    await act(async () => resizeMenu!());
    expect(menu.style.top).toBe('550px');
  });

  it.each([
    ['.sidebar-primary-actions button', {}],
    ['.sidebar__fixed-header input', { query: '测试' }]
  ])("does not replace interactive %s with a region menu", async (selector, overrides) => {
    const a = await mount(overrides);
    expect((await rightClick(query(a.container, selector))).defaultPrevented).toBe(false);
    expect(a.container.querySelector('[role="menu"]')).toBeNull();
  });

  it.each([["目录", '折叠所有文件夹'], ["标签", '折叠所有标签']])("assigns the scroll tail to the list on show: %s", async (section, label) => {
    sessionStorage.clear();
    const a = await mount();
    await click([...a.container.querySelectorAll<HTMLElement>('.sidebar-sections [role="tab"]')].find(tab => tab.textContent === section)!);
    await rightClick(query(a.container, '.sidebar__scroll-body'));
    expect(query(a.container, '[role="menuitem"]').textContent).toBe(label);
  });
});

it("lists pinned documents first and reorders them from their own menu", async () => {
  const move = vi.fn(), pins = [documents[1].id, documents[0].id];
  const view = await mount({ pinnedDocumentIds: pins, onTogglePinnedDocument: vi.fn(), onMovePinnedDocument: move });
  const rows = [...query(view.container, ".sidebar-pinned").querySelectorAll<HTMLElement>("[data-reorder-id]")];
  expect(rows.map(row => row.dataset.reorderId)).toEqual(pins);
  await click(query(rows[1], ".document-row__main"));
  expect(view.onPreview).toHaveBeenCalledExactlyOnceWith(documents[0].id, undefined);
  await act(async () => { rows[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })); });
  const item = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find(el => el.textContent === label)!;
  expect(item("下移").disabled).toBe(true);
  await click(item("上移"));
  expect(move).toHaveBeenCalledExactlyOnceWith(documents[0].id, "up");
});
