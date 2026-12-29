import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { Sidebar } from "../../src/components/Sidebar";
import { SidebarResizeHandle } from "../../src/components/SidebarResizeHandle";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { EditorBodyMenu } from "../../src/components/EditorBodyMenu";
import { FlowView } from "../../src/components/FlowView";
import { useTitleDrafts } from "../../src/hooks/useTitleDrafts";
import { SidebarExpansionSession } from "../../src/utils/sidebarExpansionPreferences";
import type { AggregateSnapshot, ThoughtDocument, ThoughtFolder } from "../../src/types";

const folders: ThoughtFolder[] = [
  { id: "inbox", name: "未整理", parentId: null, rank: "a0", sortMode: "manual", accent: "#dd8833" },
  { id: "folder", name: "普通父目录", parentId: null, rank: "a1", sortMode: "manual", accent: "#448877" },
  { id: "child", name: "普通子目录", parentId: "folder", rank: "a0", sortMode: "manual", accent: "#887766" },
  ...(location.search.includes("menus") ? Array.from({ length: 12 }, (_, i) => ({
    id: `more-${i}`, name: `其他目录 ${i + 1}`, parentId: null, rank: `z${String(i).padStart(2, "0")}`,
    sortMode: "manual" as const, accent: "#887766"
  })) : [])
];
const samples: ThoughtDocument[] = Array.from({ length: 240 }, (_, index) => ({
  id: `d${index}`, title: `动效样本 ${index}`, body: `第 ${index} 篇。` + "这是用于检查宽度变化后换行、滚动与编辑状态的合成正文。".repeat(index % 3 === 0 ? 28 : 4),
  kind: "灵感碎片", folderId: index < 210 ? "inbox" : index < 220 ? "folder" : "child", tags: [`标签${index % 18}`],
  updatedLabel: "今天", updatedAt: Date.now() - index, sequence: index,
  viewState: { documentId: `d${index}`, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
}));
const aggregate: AggregateSnapshot = {
  rootId: "aggregate-root", rootName: "总集",
  settings: { capacityLimit: 500, activeFolderId: "ag-child", rootSortMode: "manual", updatedAt: 1 },
  folders: [
    { id: "ag-parent", name: "总集父目录", parentId: null, sortMode: "manual", treeRank: 0, directDocumentCount: 0, createdAt: 1, updatedAt: 1 },
    { id: "ag-child", name: "总集子目录", parentId: "ag-parent", sortMode: "manual", treeRank: 0, directDocumentCount: 240, createdAt: 1, updatedAt: 1 }
  ],
  memberships: samples.map(({ id }, index) => ({ documentId: id, folderId: "ag-child", treeRank: index, createdAt: 1, updatedAt: 1 }))
};
const editorIds = new WeakMap<object, number>();
let nextEditor = 0;
function Fixture() {
  const checkMenus = location.search.includes("menus");
  const [documents, setDocuments] = useState(() => checkMenus ? samples.map(doc => ({ ...doc, titleOrigin: "temporary" as const })) : samples);
  const [active, setActive] = useState(checkMenus ? "d210" : "d0");
  const [folder, setFolder] = useState("inbox");
  const [hidden, setHidden] = useState(location.search.includes("hidden"));
  const [width, setWidth] = useState(276);
  const [mode, setMode] = useState("single");
  const [selected, setSelected] = useState<string[]>([]);
  const [selecting, setSelecting] = useState(false);
  const moves = useRef<unknown[]>([]);
  const [session] = useState(() => {
    const result = new SidebarExpansionSession("44444444-4444-4444-8444-444444444444");
    if (location.search.includes("collapsed")) result.offerInitial({ folders: [], aggregateRoot: false, aggregateFolders: [], tags: [], recent: false, documentGroups: [] });
    if (!location.search.includes("fresh")) result.reconcile({ folders, documents: samples, aggregate }, "inbox");
    return result;
  });
  const activeRef = useRef(active); activeRef.current = active;
  const titles = useTitleDrafts(async (id, title) => { setDocuments(items => items.map(doc => doc.id === id ? { ...doc, title } : doc)); });
  const change = (id: string, body: string) => setDocuments(items => items.map(doc => doc.id === id ? { ...doc, body } : doc));
  const current = documents.find(doc => doc.id === active)!;
  const moveDocument = (id: string, folderId: string) => {
    moves.current.push({ action: "move", id, folderId });
    setDocuments(items => items.map(doc => doc.id === id ? { ...doc, folderId } : doc));
  };
  Object.assign(window, { sidebarMotionProbe: {
    toggle: () => setHidden(value => !value), setMode, session,
    select: (ids: string[]) => { setSelected(ids); setSelecting(true); }, moves,

    editTitle: (id: string) => titles.start(id, documents.find(doc => doc.id === id)!.title),
    snapshot: () => ({ active: activeRef.current, folder, mode, hidden, width,
      expansion: session.exportSnapshot(),
      editors: [...document.querySelectorAll<HTMLElement>(".cm-editor")].map(el => {
        const editor = EditorView.findFromDOM(el)!;
        if (!editorIds.has(editor)) editorIds.set(editor, ++nextEditor);
        return { identity: editorIds.get(editor), id: el.closest("[data-reorder-document-id]")?.getAttribute("data-reorder-document-id") ?? activeRef.current,
          body: editor.state.doc.toString(), anchor: editor.state.selection.main.anchor, head: editor.state.selection.main.head, focused: editor.hasFocus };
      })
    })
  } });
  return <div className={`app-shell${hidden ? " app-shell--sidebar-hidden" : ""}`} style={{ "--sidebar-width": `${width}px` } as React.CSSProperties}>
    {checkMenus && <EditorBodyMenu documents={new Map(documents.map(doc => [doc.id, doc]))} folders={folders}
      onError={message => { throw Error(message); }} onMove={moveDocument} reorderBusy={false}
      onLocate={id => { moves.current.push({ action: "locate", id }); }} onQuickCapture={() => moves.current.push({ action: "capture" })}
      sidebarHidden={hidden} onToggleSidebar={() => setHidden(value => !value)} />}
    <Sidebar hidden={hidden} expansionSession={session} documents={documents} folders={folders} aggregateSnapshot={aggregate}
      {...(checkMenus && { onMoveDocument: moveDocument, onEditDocumentTitle: (id: string) => titles.start(id, current.title),
        onOpenInNewWindow: (id: string) => { moves.current.push({ action: "window", id }); },
        onFolderDocumentAction: (folderId: string, action: string, id?: string) => { moves.current.push({ action, folderId, id }); },
        onFolderSortModeChange: (folderId: string, mode: string) => { moves.current.push({ action: "sort", folderId, mode }); },
        onPairDocuments: (ids: string[]) => { moves.current.push({ action: "pair", ids }); } })}
      activeFolderId={folder} activeDocumentId={active} previewGuideHeld={false} onFolderChange={async id => {
        await new Promise(resolve => setTimeout(resolve, 35));
        setFolder(id);
        setDocuments(items => items.map(item => ({ ...item })));
      }}
      onPreview={setActive} onPin={() => undefined} onPeek={() => undefined} onManageTags={() => undefined}
      selectionMode={selecting} selectedDocumentIds={selected} onSelectionModeChange={setSelecting}
      onToggleDocumentSelection={id => setSelected(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id])}
      onMoveTreeItem={(item, target) => moves.current.push({ scope: "library", item, target })}
      onMoveAggregateTreeItem={(item, target) => moves.current.push({ scope: "aggregate", item, target })} />
    {!hidden && <SidebarResizeHandle width={width} onChange={setWidth} onCommit={setWidth} />}
    <section className="workspace">
      <header className={`workspace-toolbar${mode === "quick" ? " workspace-toolbar--quick" : ""}`}>
        <button aria-label="切换侧栏" onMouseDown={event => event.preventDefault()} onClick={() => setHidden(value => !value)}>目录</button>
        <button onClick={() => setMode("single")}>单篇样本</button>
        <button onClick={() => setMode("flow")}>一图流样本</button>
        <button onClick={() => setMode("quick")}>快速记录样本</button>
        {checkMenus && <button onClick={() => setMode("pair")}>临时拼接样本</button>}
      </header>
      {mode === "flow" || mode === "pair" ? <FlowView openColumns={hidden ? "" : "directory"} quickPair={mode === "pair"}
        documents={checkMenus ? documents.slice(210, mode === "pair" ? 212 : 213) : documents} activeDocumentId={active} viewKey="fixture"
        persistent onActivate={setActive} onViewportChange={setActive} onChange={change}
        titleEditing={titles} onEditTitle={id => titles.start(id, documents.find(doc => doc.id === id)!.title)} /> :
        <SingleDocumentView document={current} persistent quickMode={mode === "quick"}
          quickTitleVisible={!location.search.includes("without-quick-title")} onChange={change} />}
    </section>
  </div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture /></StrictMode>);
