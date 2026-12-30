// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { ThoughtDocument } from "./types";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, persistEditorDisplayPreferences } from "./utils/editorDisplayPreferences";
import { SidebarExpansionSession } from "./utils/sidebarExpansionPreferences";
import { DesktopApp } from "./DesktopApp";
import { closeDocumentTab } from "./services/documentLifecycle";

const fixture = vi.hoisted(() => ({ snapshot: {} as Record<string, unknown>,
  nothing: async () => null, stop: async () => () => {},
  queue: { jobs: [], hasSnapshot: false, loading: true },
  ai: { settings: { embeddingModel: "", semanticSearchEnabled: false, baseUrl: "http://localhost:11434",
    titleProvider: "ollama", polishProvider: "ollama", organizationProvider: "ollama" } },
  launch: undefined as ((request: import("./services/launchRequests").LaunchRequest) => Promise<void>) | undefined,
  seenViews: [] as unknown[], seenLeases: [] as string[][], seenTemporaryLeases: [] as string[][], leaseReady: true
}));
vi.mock("./hooks/useVaultDocuments", () => ({ useVaultDocuments: () => fixture.snapshot }));
vi.mock("./hooks/useLocalAi", async importOriginal => ({ ...await importOriginal<object>(), useLocalAi: () => fixture.ai }));
vi.mock("./hooks/useAiJobQueue", () => ({ useAiJobQueue: () => fixture.queue }));
vi.mock("./hooks/useVaultBackups", () => ({ useVaultBackups: () => ({}) }));
vi.mock("./hooks/useWindowSizeMemory", () => ({ useWindowSizeMemory: () => fixture.nothing }));
vi.mock("./hooks/useWindowDocumentTitle", () => ({ useWindowDocumentTitle: () => {} }));
vi.mock("./hooks/useOpenDocumentLeases", () => ({ useOpenDocumentLeases: (_libraryId: string, ids: string[], _paused: boolean, previews: string[] = []) => {
  fixture.seenLeases.push([...ids]); fixture.seenTemporaryLeases.push([...previews]); return { ready: fixture.leaseReady };
} }));
vi.mock("./services/launchRequests", () => ({ receiveLaunchRequests: (handler: typeof fixture.launch) => { fixture.launch = handler; return () => { if (fixture.launch === handler) fixture.launch = undefined; }; } }));
vi.mock("./services/documentLifecycle", async original => ({ ...await original<object>(), closeDocumentTab: vi.fn() }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "main", onCloseRequested: fixture.stop }) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (name: string) => ["list_image_assets", "list_document_relations"].includes(name) ? [] : null }));
vi.mock("./components/SingleDocumentView", () => ({ SingleDocumentView: ({ document }: { document: ThoughtDocument }) => {
  fixture.seenViews.push(document.viewState);
  return <div className="cm-content" contentEditable tabIndex={0} data-document={document.id} suppressContentEditableWarning>
    <output data-view>{JSON.stringify(document.viewState)}</output></div>;
} }));
vi.mock("./components/FlowView", () => ({ FlowTab: ({ name, active, onActivate, onClose }: { name: string; active: boolean; onActivate: () => void; onClose: () => void }) =>
  <div className="tab tab--flow"><button role="tab" aria-selected={active} onClick={onActivate}>{name}</button><button aria-label="关闭一图流" onClick={onClose} /></div>, FlowView: ({ documents }: { documents: ThoughtDocument[] }) =>
  <output data-flow>{documents.map(doc => doc.id).join(",")}</output> }));

let root: Root | undefined, host: HTMLDivElement;
afterEach(async () => { await act(async () => root?.unmount()); host?.remove(); localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); fixture.leaseReady = true; });

it("keeps restored tabs and image/selection positions until the first authoritative document snapshot arrives", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  localStorage.clear(); fixture.seenViews.length = 0;
  const libraryId = "11111111-1111-4111-8111-111111111111";
  const saved = { documentId: "a", anchor: 2, head: 5, scrollTop: 780, updatedAt: 9,
    scrollAnchor: { position: 120, offset: -180, image: true, imageRatio: .3 } };
  const documents = ["a", "b"].map(id => ({ id, title: id, body: "正文", folderId: "inbox", kind: "未分类",
    tags: [], updatedLabel: "刚刚", sequence: 0,
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  } satisfies ThoughtDocument));
  const folders = [{ id: "inbox", name: "未整理", parentId: null, rank: "a", sortMode: "updated" as const,
    treeRank: 0, accent: "#df7c20", createdAt: 1, updatedAt: 1 }];
  const session = new SidebarExpansionSession(libraryId);
  session.reconcile({ folders, documents, aggregate: null }, "inbox");
  session.captureWorkspace({ sidebarHidden: false, sidebarWidth: 260,
    display: { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, multiTabEnabled: true },
    viewMode: "single", activeDocumentId: "a", activeFolderId: "inbox", pinnedIds: ["a", "b"],
    documentViews: [saved], flowAnchor: null });
  await session.closeWindow(async () => {});
  const context = { libraryId, libraryPath: "fixture", libraryName: "恢复验收", bindingGeneration: 1, windowId: "main" };
  const values = { documents: [], folders: [], collections: [], aggregateSnapshot: null, folderFlowViewStates: [],
    trashedDocuments: [], statuses: {}, loading: true, loadError: null, syncError: null, windowLibraryContext: context,
    vaultInfo: { vaultId: libraryId, name: "恢复验收" } };
  fixture.snapshot = new Proxy(values as Record<string, unknown>, { get: (target, key: string) => key in target ? target[key] : fixture.nothing });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  await act(async () => root!.render(<StrictMode><DesktopApp initialWindowLibraryContext={context} /></StrictMode>));
  expect(host.querySelector("[data-view]")).toBeNull();
  Object.assign(values, { documents, folders, loading: false });
  await act(async () => root!.render(<StrictMode><DesktopApp initialWindowLibraryContext={context} /></StrictMode>));
  expect(fixture.seenViews.length).toBeGreaterThan(0);
  for (const view of fixture.seenViews) expect(view).toEqual(saved);
  expect(host.querySelectorAll('.tab:not(.tab--preview)')).toHaveLength(2);
  // A later real deletion must still remove stale tabs and positions.
  Object.assign(values, { documents: [documents[0]] });
  await act(async () => root!.render(<StrictMode><DesktopApp initialWindowLibraryContext={context} /></StrictMode>));
  expect(host.querySelectorAll('.tab:not(.tab--preview)')).toHaveLength(1);
});

async function navigationFixture(options: { initialDocumentId?: string; initialFolderId?: string; startupOptions?: import("./utils/startupPresentation").StartupWindowOptions; singleClick?: boolean; flow?: boolean; flowTabs?: boolean; multiTab?: boolean; draft?: boolean } = {}) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom omits CSS.escape; these fixtures only use simple ASCII document IDs.
  vi.stubGlobal("CSS", { escape: (id: string) => id.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) });
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(320);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(720);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(320);
  fixture.seenViews.length = 0; fixture.seenLeases.length = 0;
  const libraryId = "11111111-1111-4111-8111-111111111111";
  const documents: ThoughtDocument[] = ["a", "b", "c"].map(id => ({ id, title: id, body: "正文", folderId: "inbox", kind: "未分类",
    tags: [], updatedLabel: "刚刚", sequence: 0, viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  } satisfies ThoughtDocument));
  const folders = [{ id: "inbox", name: "未整理", parentId: null, rank: "a", sortMode: "updated" as const,
    treeRank: 0, accent: "#df7c20", createdAt: 1, updatedAt: 1 }];
  if (options.draft) Object.assign(documents[0], { body: "", temporaryDraft: true, draftVisible: false });
  const session = new SidebarExpansionSession(libraryId);
  session.reconcile({ folders, documents, aggregate: null }, "inbox");
  session.captureWorkspace({ sidebarHidden: false, sidebarWidth: 320,
    display: { ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, multiTabEnabled: options.multiTab ?? true, sidebarSingleClickOpens: options.singleClick ?? false, flowTabsEnabled: options.flowTabs ?? false },
    viewMode: options.flow ? "flow" : "single", activeDocumentId: "a", activeFolderId: "inbox", pinnedIds: ["a"],
    documentViews: [documents[0].viewState], flowAnchor: null });
  await session.closeWindow(async () => {});
  const context = { libraryId, libraryPath: "fixture", libraryName: "验收", bindingGeneration: 1, windowId: "main" };
  const yes = async () => true;
  const values = { documents, folders, collections: [], aggregateSnapshot: null, folderFlowViewStates: [],
    trashedDocuments: [], statuses: {}, loading: false, loadError: null, syncError: null, windowLibraryContext: context,
    vaultInfo: { vaultId: libraryId, name: "验收" }, flushDocument: yes, flushAll: yes, flushFolderFlowViewStates: yes };
  fixture.snapshot = new Proxy(values as Record<string, unknown>, { get: (target, key: string) => key in target ? target[key] : fixture.nothing });
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  const render = async () => act(async () => { root!.render(<DesktopApp initialWindowLibraryContext={context} initialDocumentId={options.initialDocumentId} initialFolderId={options.initialFolderId} startupOptions={options.startupOptions} />); });
  const row = (id: string) => host.querySelector<HTMLElement>(`[data-reorder-id="${id}"] .document-row__main`)!;
  const event = async (target: Element, type: string, options: MouseEventInit = {}) => act(async () => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...options }));
  });
  const key = async (key: string, extra: KeyboardEventInit = {}, type = "keydown") => act(async () => {
    host.dispatchEvent(new KeyboardEvent(type, { key, code: key === "Alt" ? "AltLeft" : key, bubbles: true, cancelable: true, ...extra }));
  });
  await render();
  return { render, row, event, key, values };
}

it("opens only the explicit target as a fixed tab and never leases inherited documents", async () => {
  await navigationFixture({ initialDocumentId: "b" });
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("b");
  expect([...host.querySelectorAll('.tabs [role=tab]')].map(tab => tab.textContent)).toEqual(["b"]);
  expect(fixture.seenLeases.every(ids => ids.every(id => id === "b"))).toBe(true);
});

it("opens an explicit folder without restoring tabs or automatically opening its first document", async () => {
  const p = await navigationFixture({ initialFolderId: "inbox" });
  expect(host.querySelector("[data-document]")).toBeNull();
  expect(host.querySelectorAll('.tabs [role=tab]')).toHaveLength(0);
  expect(fixture.seenLeases.every(ids => ids.length === 0)).toBe(true);
  await p.render();
  expect(host.querySelector("[data-document]")).toBeNull();
});

it("document retain/trash shortcuts respect composition, dialogs and input focus", async()=>{
  const p=await navigationFixture();
  const keep=vi.fn(async()=>{}), trash=vi.fn(async()=>({trashed:true,document:{id:"a",updatedAt:7}}));
  Object.assign(p.values,{retainDocument:keep,trashDocument:trash});await p.render();
  await p.key("KeyS",{ctrlKey:true,shiftKey:true});
  expect(keep).toHaveBeenCalledExactlyOnceWith("a");
  await p.key("KeyD",{ctrlKey:true,isComposing:true});expect(trash).not.toHaveBeenCalled();
  const input=document.createElement("input");host.append(input);
  await act(async()=>{input.dispatchEvent(new KeyboardEvent("keydown",{key:"d",code:"KeyD",ctrlKey:true,bubbles:true}));});
  expect(trash).not.toHaveBeenCalled();input.remove();
  const modal=document.createElement("div");modal.setAttribute("role","dialog");modal.setAttribute("aria-modal","true");host.append(modal);
  await p.key("KeyD",{ctrlKey:true});expect(trash).not.toHaveBeenCalled();modal.remove();
  await p.key("KeyD",{ctrlKey:true});
  expect(trash).toHaveBeenCalledExactlyOnceWith("a");
});

it.each([
  ["quick", "show"], ["quick", "hide"], ["single", "show"], ["single", "hide"]
] as const)("moves hidden navigation into the menu in %s mode with sidebar %s", async (mode, sidebar) => {
  persistEditorDisplayPreferences({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, quickToolbarHidden: ["navigation"] });
  const p = await navigationFixture({ startupOptions: { mode, sidebar } });
  expect(host.querySelector('nav[aria-label="文档导航"]')).toBeNull();
  await p.event(host.querySelector('[aria-label="更多操作"]')!, "click");
  expect(host.querySelector('.workspace-menu [role="menu"]')!.textContent).toContain("返回上一文档");
  // Settings are here whether or not the directory shows its own button.
  expect(host.querySelector('.workspace-menu [role="menu"]')!.textContent).toContain("设置");
});

it("does not report a populated folder as empty when single-tab mode has no selected document", async () => {
  await navigationFixture({ initialFolderId: "inbox", multiTab: false });
  expect(host.querySelector("[data-document]")).toBeNull();
  expect(host.textContent).toContain("尚未打开文档");
  expect(host.textContent).not.toContain("里还没有文档");
});

it("combines two real documents from the quick menu and restores the prior active document and directory", async () => {
  const p = await navigationFixture({ initialDocumentId: "a", startupOptions: { mode: "quick", sidebar: "show" } });
  await p.event(host.querySelector('[aria-label="更多操作"]')!, "click");
  const button = (root: ParentNode, label: string) =>
    [...root.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === label)!;
  await p.event(button(host, "拼接两篇…"), "click");
  const picker = host.querySelector('[role=dialog][aria-labelledby="quick-pair-picker-title"]')!;
  const checkboxes = [...picker.querySelectorAll<HTMLInputElement>('input[type=checkbox]')];
  await p.event(checkboxes[0], "click");
  await p.event(checkboxes[1], "click");
  await p.event(checkboxes[2], "click");
  await p.event(button(picker, "拼接编辑"), "click");
  expect(host.querySelector("[data-flow]")?.textContent).toBe("b,c");
  expect(fixture.seenLeases.at(-1)).toEqual(expect.arrayContaining(["a", "b", "c"]));
  const row = host.querySelector('[aria-label="临时组合：b ＋ c"]')!;
  expect(p.row("b")).toBeNull();
  await p.event(row, "click");
  expect(row.getAttribute("aria-expanded")).toBe("true");
  await p.event(button(host.querySelector(".pair-sidebar-row")!, "解散组合"), "click");
  expect(host.querySelector(".pair-sidebar-row")).toBeNull();
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  expect(p.row("b")).toBeTruthy();
  expect(host.querySelector(".workspace-toolbar--quick")).toBeTruthy();
});

it.each(["quick", "single"] as const)("separates pinning, direct execution and unpinning on the toolbar in %s mode", async mode => {
  const p = await navigationFixture({ startupOptions: { mode, sidebar: "show" } });
  const trigger = host.querySelector('[aria-label="更多操作"]')!;
  const pinned = () => host.querySelector('.workspace-toolbar > [data-toolbar-tool="pair"]');
  const picker = () => host.querySelector('[aria-labelledby="quick-pair-picker-title"]');
  expect(pinned()).toBeNull();
  await p.event(trigger, "click");
  await p.event(host.querySelector('[aria-label="放到工具栏：拼接两篇…"]')!, "click");
  expect(pinned()).toBeTruthy();
  expect(picker()).toBeNull();
  await p.event(host.querySelector('[aria-label="从工具栏移除：拼接两篇…"]')!, "click");
  expect(pinned()).toBeNull();
  await p.event([...host.querySelectorAll(".workspace-menu__row button")].find(item => item.textContent === "拼接两篇…")!, "click");
  expect(picker()).toBeTruthy();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

it("keeps ordinary multi-selection and its original view if saving before a pair fails", async () => {
  const p = await navigationFixture();
  await p.event(p.row("b"), "click", { ctrlKey: true });
  await p.event(p.row("c"), "click", { ctrlKey: true });
  const combine = async () => {
    await p.event(p.row("c"), "contextmenu", { button: 2 });
    const action = [...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent === "拼接两篇");
    expect(action).toBeTruthy();
    await p.event(action!, "click");
  };
  p.values.flushAll = async () => false;
  await p.render();
  await combine();
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  expect(p.row("c").getAttribute("aria-pressed")).toBe("true");
  p.values.flushAll = async () => true;
  await p.render();
  await combine();
  expect(host.querySelector("[data-flow]")?.textContent).toBe("b,c");
  const dissolve = [...host.querySelectorAll(".workspace-toolbar button")].find(item => item.textContent === "解散组合");
  await p.event(dissolve!, "click");
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  expect(p.row("b").getAttribute("aria-pressed")).toBe("true");
  expect(p.row("c").getAttribute("aria-pressed")).toBe("true");
});

it("keeps plain sidebar clicks inert, preserves one selection, and dismisses only on ordinary content input", async () => {
  const p = await navigationFixture();
  const editor = host.querySelector<HTMLElement>(".cm-content")!; editor.focus();
  await p.event(p.row("b"), "click");
  expect(host.querySelectorAll(".is-selected")).toHaveLength(0);
  expect(document.activeElement).toBe(editor);
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  await p.event(p.row("b"), "click", { ctrlKey: true });
  expect(p.row("b").getAttribute("aria-pressed")).toBe("true");
  await p.event(p.row("c"), "click", { ctrlKey: true });
  await p.event(p.row("c"), "click", { ctrlKey: true });
  expect(p.row("b").getAttribute("aria-pressed")).toBe("true");
  const panel = document.createElement("section"); panel.className = "floating-search-panel"; host.append(panel);
  await p.key("Escape"); expect(p.row("b").getAttribute("aria-pressed")).toBe("true"); panel.remove();
  await p.event(editor, "pointerdown"); expect(p.row("b").hasAttribute("aria-pressed")).toBe(false);
  await p.event(p.row("b"), "click", { ctrlKey: true });
  await p.event(p.row("b"), "click", { ctrlKey: true });
  expect(host.querySelectorAll(".is-selecting")).toHaveLength(0);
});

it("temporarily previews during multiselect and restores the original flow scope without an empty-folder flash", async () => {
  const p = await navigationFixture({ flow: true });
  expect(host.querySelector("[data-flow]")?.textContent).toBe("a,b,c");
  await p.event(p.row("a"), "click", { ctrlKey: true });
  await p.key("Alt", { altKey: true });
  fixture.leaseReady = false;
  await p.event(p.row("b"), "mouseover", { altKey: true });
  expect(host.textContent).toContain("正在打开…");
  expect(host.textContent).not.toContain("还没有文档");
  fixture.leaseReady = true; await p.render();
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("b");
  expect(new Set(fixture.seenLeases.at(-1))).toEqual(new Set(["a", "b", "c"]));
  expect(fixture.seenTemporaryLeases.at(-1)).toEqual([]);
  expect(p.row("a").getAttribute("aria-pressed")).toBe("true");
  await p.key("Alt", {}, "keyup");
  expect(host.querySelector("[data-flow]")?.textContent).toBe("a,b,c");
  expect(p.row("a").closest(".document-row")?.classList.contains("is-active")).toBe(true);
  expect(p.row("a").getAttribute("aria-pressed")).toBe("true");
});

it("leases an Alt preview temporarily and releases it without a formal document close", async () => {
  const p = await navigationFixture();
  await p.key("Alt", { altKey: true });
  await p.event(p.row("b"), "mouseover", { altKey: true });
  expect(fixture.seenLeases.at(-1)).toEqual(expect.arrayContaining(["a", "b"]));
  expect(fixture.seenTemporaryLeases.at(-1)).toEqual(["b"]);
  await p.key("Alt", {}, "keyup");
  expect(fixture.seenLeases.at(-1)).toEqual(["a"]);
  expect(fixture.seenTemporaryLeases.at(-1)).toEqual([]);
});

/** Tab names in order; the replaceable preview tab reads as "~name". */
const tabNames = () => [...host.querySelectorAll('.tabs [role=tab]')].map(tab => (tab.closest(".tab--preview") ? "~" : "") + tab.textContent);

it("pins an existing document before other fixed tabs while an already fixed tab is only activated", async () => {
  const p = await navigationFixture({ singleClick: true });
  await p.event(p.row("c"), "click");
  await p.event(p.row("b"), "dblclick");
  expect(tabNames()).toEqual(["~c", "b", "a"]);
  await p.event(p.row("a"), "dblclick"); expect(tabNames()).toEqual(["~c", "b", "a"]);
  await p.event(host.querySelector(".tab--preview [role=tab]")!, "dblclick"); expect(tabNames()).toEqual(["c", "b", "a"]);
});

it("appends ten concurrent creations in request order without replacing the preview or closing another draft", async () => {
  const p = await navigationFixture({ singleClick: true });
  await p.event(p.row("c"), "click");
  const pending: ((id: string) => void)[] = [];
  Object.assign(p.values, { createDraft: () => new Promise<string>(resolve => pending.push(resolve)) });
  vi.mocked(closeDocumentTab).mockClear();
  await p.render();
  // The open draft's relations are read once it has been on screen for a moment; they must have arrived here, however fast the machine.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)); });
  await act(async () => {
    for (let index = 0; index < 10; index++)
      host.querySelector<HTMLButtonElement>('[aria-label="新建文档"]')!.click();
  });
  expect(pending).toHaveLength(10);
  for (let index = 9; index >= 0; index--) {
    await act(async () => {
      const id = `new-${index}`;
      p.values.documents = [...p.values.documents, { ...p.values.documents[0], id, title: id, body: "", temporaryDraft: true } as ThoughtDocument];
      pending[index](id);
    });
  }
  expect(tabNames())
    .toEqual(["~c", "a", ...Array.from({ length: 10 }, (_, index) => `new-${index}临时`)]);
  expect(host.querySelector('[data-document]')?.getAttribute('data-document')).toBe('new-9');
  expect(fixture.seenLeases.at(-1)).toEqual(expect.arrayContaining(Array.from({ length: 10 }, (_, index) => `new-${index}`)));
  expect(closeDocumentTab).not.toHaveBeenCalled();
});

it("goes to the flow and back in place, without a tab for it unless asked", async () => {
  const p = await navigationFixture({ singleClick: true });
  p.values.folders = [...p.values.folders, { ...p.values.folders[0], id: "other", name: "其他文件夹" }];
  p.values.documents = p.values.documents.map(doc => doc.id === "c" ? { ...doc, folderId: "other" } : doc);
  await p.render();
  const flow = () => host.querySelector("[data-flow]")?.textContent, open = () => host.querySelector("[data-document]")?.getAttribute("data-document");
  const toggle = host.querySelector('.workspace-toolbar > [role="switch"]')!, state = () => toggle.getAttribute("aria-checked");
  expect([state(), toggle.getAttribute("title")]).toEqual(["false", expect.stringContaining("把「未整理」的 2 篇连成一页")]);
  await p.event(toggle, "click");
  expect([state(), flow(), tabNames()]).toEqual(["true", "a,b", ["a"]]);
  expect(toggle.getAttribute("title")).toContain("回到单篇，只看正在读的《a》");
  await p.event(toggle, "click");
  expect([state(), flow(), open(), tabNames()]).toEqual(["false", undefined, "a", ["a"]]);
  // From one flow to another folder's, and to a draft that is on neither page: nothing is left behind.
  await p.event(toggle, "click");
  await p.event(host.querySelector('[aria-label="用一图流打开「其他文件夹」"]')!, "click");
  expect([state(), flow(), tabNames()]).toEqual(["true", "c", ["a"]]);
  await p.event(p.row("b"), "click");
  expect([state(), flow(), open(), tabNames()]).toEqual(["false", undefined, "b", ["~b", "a"]]);
  // Closing the tab in front of a flow closes the flow.
  await p.event(toggle, "click"); expect(state()).toBe("true");
  await p.key("w", { ctrlKey: true, code: "KeyW" });
  expect([state(), open(), tabNames()]).toEqual(["false", "b", ["~b", "a"]]);
});

it("keeps the flow on a tab of its own, beside the drafts and behind them", async () => {
  const p = await navigationFixture({ singleClick: true, flowTabs: true });
  p.values.folders = [...p.values.folders, { ...p.values.folders[0], id: "other", name: "其他文件夹" }];
  p.values.documents = p.values.documents.map(doc => doc.id === "c" ? { ...doc, folderId: "other" } : doc);
  await p.render();
  const flow = () => host.querySelector("[data-flow]")?.textContent, open = () => host.querySelector("[data-document]")?.getAttribute("data-document");
  const tab = (name: string) => [...host.querySelectorAll(".tabs [role=tab]")].find(item => item.textContent === name)!;
  await p.event(p.row("b"), "click");
  expect(tabNames()).toEqual(["~b", "a"]);
  // The switch goes by the draft in front, whatever else stands open on a tab.
  const flowSwitch = () => { const element = host.querySelector('.workspace-toolbar > [role="switch"]')!; return [element.getAttribute("aria-checked"), element.getAttribute("title")]; };
  expect(flowSwitch()).toEqual(["false", expect.stringContaining("把「未整理」的 2 篇连成一页")]);

  await p.event(host.querySelector('[aria-label="用一图流打开「未整理」"]')!, "click");
  expect(flowSwitch()).toEqual(["true", expect.stringContaining("回到单篇，只看正在读的《b》")]);
  expect([flow(), tabNames()]).toEqual(["a,b", ["~b", "a", "未整理"]]);
  expect(tab("未整理").getAttribute("aria-selected")).toBe("true");
  // A draft on the page is only scrolled to; one from elsewhere opens by itself, and the flow waits.
  await p.event(p.row("a"), "click");
  expect([flow(), tabNames()]).toEqual(["a,b", ["~b", "a", "未整理"]]);
  await p.event(host.querySelector('[data-reorder-id="c"] .document-row__main')!, "click");
  expect([flow(), open(), tabNames()]).toEqual([undefined, "c", ["~c", "a", "未整理"]]);
  expect(flowSwitch()).toEqual(["false", expect.stringContaining("把「其他文件夹」的 1 篇连成一页")]);

  await p.event(tab("未整理"), "click");
  expect([flow(), tabNames()]).toEqual(["a,b", ["~c", "a", "未整理"]]);
  await p.event(tab("a"), "click");
  expect([open(), tabNames()]).toEqual(["a", ["~c", "a", "未整理"]]);
  // Another place gets a tab of its own, so two can be read against each other.
  await p.event(host.querySelector('[aria-label="用一图流打开「其他文件夹」"]')!, "click");
  expect([flow(), tabNames()]).toEqual(["c", ["~c", "a", "未整理", "其他文件夹"]]);
  await p.event(tab("未整理"), "click");
  expect(flow()).toBe("a,b");
  await p.event(host.querySelectorAll('[aria-label="关闭一图流"]')[1], "click");
  expect([flow(), tabNames()]).toEqual(["a,b", ["~c", "a", "未整理"]]);
  await p.event(host.querySelector('[aria-label="关闭一图流"]')!, "click");
  expect([flow(), open(), tabNames()]).toEqual([undefined, "a", ["~c", "a"]]);
});

it("opens and closes each side column from one switch that never moves", async () => {
  const p = await navigationFixture();
  for (const [side, name, shown] of [["left", "目录", true], ["right", "侧稿", false]] as const) {
    const toggle = host.querySelector(`.panel-toggle--${side}`)!, label = (open: boolean) => `${open ? "收起" : "打开"}${name}`;
    expect(toggle.getAttribute("aria-label")).toBe(label(shown));
    await p.event(toggle, "click"); expect(toggle.getAttribute("aria-label")).toBe(label(!shown));
    await p.event(toggle, "click"); expect(toggle.getAttribute("aria-label")).toBe(label(shown));
    expect(host.querySelector(`.panel-toggle--${side}`)).toBe(toggle);
  }
});

it("chooses the toolbar's tools from the toolbar itself", async () => {
  const p = await navigationFixture();
  const tool = () => host.querySelector('.workspace-toolbar > [data-toolbar-tool="history"]');
  const choose = async (name: string) => {
    await p.event(host.querySelector(".workspace-toolbar")!, "contextmenu", { button: 2 });
    await p.event([...document.querySelectorAll("[role^=menuitem]")].find(item => item.textContent === name)!, "click");
  };
  expect(tool()).toBeNull();
  await choose("历史"); expect(tool()).not.toBeNull();
  await choose("恢复默认"); expect(tool()).toBeNull();
});

it("checks just the current non-tab blank before flow and preserves the page on save or delete failure", async () => {
  const p = await navigationFixture({ multiTab: false, draft: true });
  vi.mocked(closeDocumentTab).mockClear();
  const flowButton = () => host.querySelector('[data-toolbar-tool="view"]')!;
  p.values.flushDocument = async () => false;
  await p.render(); await p.event(flowButton(), "click");
  expect(closeDocumentTab).not.toHaveBeenCalled();
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  p.values.flushDocument = async () => true;
  vi.mocked(closeDocumentTab).mockRejectedValueOnce(new Error("删除失败"));
  await p.render(); await p.event(flowButton(), "click");
  expect(closeDocumentTab).toHaveBeenLastCalledWith("a", true, true);
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("a");
  vi.mocked(closeDocumentTab).mockResolvedValueOnce({ deletedIds: ["a"], warnings: [] });
  p.values.documents = p.values.documents.filter(doc => doc.id !== "a");
  await p.event(flowButton(), "click");
  expect(host.querySelector("[data-flow]")?.textContent).toBe("b,c");
});

it("does not run draft-close checks when a multi-tab window enters flow", async () => {
  const p = await navigationFixture({ draft: true });
  vi.mocked(closeDocumentTab).mockClear();
  await p.event(host.querySelector('[data-toolbar-tool="view"]')!, "click");
  expect(closeDocumentTab).not.toHaveBeenCalled();
  expect(host.querySelector("[data-flow]")).not.toBeNull();
});

it("creates from the formal scope even while another folder's document is temporarily previewed", async () => {
  const p = await navigationFixture();
  p.values.folders = [...p.values.folders, { ...p.values.folders[0], id: "other", name: "其他文件夹" }];
  p.values.documents = p.values.documents.map(doc => doc.id === "b" ? { ...doc, folderId: "other" } : doc);
  const create = vi.fn(async (folderId: string) => {
    p.values.documents = [...p.values.documents, { ...p.values.documents[0], id: "new", title: "无标题 4", folderId, body: "" }];
    return "new";
  });
  Object.assign(p.values, { createDraft: create });
  await p.render();
  // The recent list exposes documents from both ordinary folders.
  await p.key("Alt", { altKey: true });
  await p.event(p.row("b"), "mouseover", { altKey: true });
  await p.event(host.querySelector('[aria-label="新建文档"]')!, "click");
  expect(create).toHaveBeenCalledExactlyOnceWith("inbox");
  expect(host.querySelector("[data-document]")?.getAttribute("data-document")).toBe("new");
  expect([...host.querySelectorAll('.tabs [role=tab]')].at(-1)?.textContent).toContain("无标题 4");
});

it("initializes explicit flow/sidebar before showing the editor and retains them after refresh", async () => {
  const p = await navigationFixture({ startupOptions: { mode: "flow", sidebar: "hide" } });
  expect(host.querySelector('[data-flow]')).not.toBeNull();
  expect(host.querySelector('.app-shell--sidebar-hidden')).not.toBeNull();
  await p.render();
  expect(host.querySelector('[data-flow]')).not.toBeNull();
});
it("repeat-launch new flow uses the same creation chain and applies quick/hidden to the new document only", async () => {
  const p = await navigationFixture();
  const create = vi.fn(async (folderId: string) => {
    p.values.documents = [...p.values.documents, { ...p.values.documents[0], id: "new-cli", title: "无标题 4", folderId, body: "" }];
    return "new-cli";
  });
  Object.assign(p.values, { createDraft: create }); await p.render();
  await act(async () => { await fixture.launch!({ id: "repeat", arguments: ["ThoughtRail", "--mode=flow", "--sidebar=hide"], error: null, options: { mode: "flow", sidebar: "hide" } }); });
  expect(create).toHaveBeenCalledExactlyOnceWith("inbox");
  expect(host.querySelector('[data-document]')?.getAttribute('data-document')).toBe('new-cli');
  expect(host.querySelector('.app-shell--quick.app-shell--sidebar-hidden')).not.toBeNull();
  expect(p.values.documents[0].body).toBe("正文");
});

it("focused repeat launch freezes formal active-document ownership rather than the browse folder or Alt preview", async()=>{
  const p=await navigationFixture();
  p.values.folders=[...p.values.folders,{...p.values.folders[0],id:"writing",name:"写作"}];
  p.values.documents=p.values.documents.map((document,index)=>index===0?{...document,folderId:"writing"}:document);
  const create=vi.fn(async(folderId:string)=>{
    p.values.documents=[...p.values.documents,{...p.values.documents[0],id:"new-focused",folderId}];return "new-focused";
  });
  Object.assign(p.values,{createDraft:create});await p.render();
  await p.key("Alt",{altKey:true});await p.event(p.row("b"),"mouseover",{altKey:true});
  expect(host.querySelector('[data-document]')?.getAttribute('data-document')).toBe("b");
  await act(async()=>{await fixture.launch!({id:"focused",arguments:["ThoughtRail","--new-document"],error:null,focusedWindow:true});});
  expect(create).toHaveBeenCalledExactlyOnceWith("writing");
});
