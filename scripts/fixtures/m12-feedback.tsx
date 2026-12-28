import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Sidebar } from "../../src/components/Sidebar";
import { OperationNotice, useOperationNotice } from "../../src/components/OperationNotice";
import { SaveStatusIndicator } from "../../src/components/SaveStatusIndicator";
import { TrashUndoToast } from "../../src/components/TrashUndoToast";
import { SidebarExpansionSession } from "../../src/utils/sidebarExpansionPreferences";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";
import type { ThoughtDocument, ThoughtFolder } from "../../src/types";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const sampleFolder = (n: number): ThoughtFolder => ({ id: uuid(n), name: `资料目录 ${n}`, parentId: null, treeRank: n, rank: String(n), sortMode: "manual", accent: "#888888", createdAt: n });
const folders = Array.from({ length: 6 }, (_, n) => sampleFolder(n + 1));
const documents: ThoughtDocument[] = folders.map((folder, n) => ({ id: uuid(n + 50), folderId: folder.id, title: `长标题文档 ${n + 1}，时间不挤出条目`, body: "原文不变", kind: "灵感碎片", tags: [], sequence: n,
  updatedAt: Date.now() - [0, 5, 25, 45, 120, 540][n] * 60_000, updatedLabel: "刚刚",
  viewState: { documentId: uuid(n + 50), anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } }));
function Fixture() {
  const [items, setItems] = useState(folders);
  const [theme, setTheme] = useState(0);
  const [notice, publish] = useOperationNotice();
  const [session] = useState(() => {
    const state = new SidebarExpansionSession(uuid(99));
    state.offerInitial({ folders: folders.map(f => f.id), aggregateRoot: false, aggregateFolders: [], recent: false, tags: [], documentGroups: [] });
    state.reconcile({ folders, documents, aggregate: null }, folders[0].id); return state;
  });
  Object.assign(window, { feedbackProbe: { publish, theme: setTheme, add: () => setItems(current => [...current, { ...sampleFolder(7), treeRank: 2.5 }]) } });
  return <div className="app-shell" style={{ ...themeCssVariables(THEME_PRESETS[theme].colors), "--sidebar-width": "276px" } as React.CSSProperties}>
    <Sidebar expansionSession={session} documents={documents} folders={items} activeFolderId={folders[0].id} activeDocumentId={documents[0].id} previewGuideHeld={false}
      onFolderChange={() => {}} onPreview={() => {}} onPin={() => {}} onPeek={() => {}} />
    <section className="workspace" style={{ padding: 28 }}>
      <h2>提示与时间验收</h2><OperationNotice notice={notice} />
      <SaveStatusIndicator status={{ state: "conflict", message: "独立样本冲突，需明确处理" }} />
      <TrashUndoToast message="样本文档移动完成" busy={false} onUndo={() => {}} onDismiss={() => {}} />
    </section>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
