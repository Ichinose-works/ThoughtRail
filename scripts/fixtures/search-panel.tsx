import { StrictMode, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { FlowSearchPanel } from "../../src/components/FlowSearchPanel";
import { useEditorSearchShortcuts } from "../../src/hooks/useEditorSearchShortcuts";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";
import type { EditorRevealRequest, ThoughtDocument } from "../../src/types";
import type { FlowReplacePlanItem } from "../../src/utils/flowSearchReplace";

// Synthetic browser-only data. No Tauri API, vault, provider, or persistent body writes.
const initial: ThoughtDocument[] = Array.from({ length: 40 }, (_, i) => ({
  id: `search-doc-${i}`, title: `搜索验收 ${i}`, body: `needle 中文 needle 日本語 ${i}\n正文末尾`,
  folderId: "inbox", kind: "未分类", tags: [], updatedLabel: "今天", sequence: i,
  viewState: { documentId: `search-doc-${i}`, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
}));
declare global {
  interface Window {
    searchFixture: { documents: ThoughtDocument[]; plans: readonly FlowReplacePlanItem[][];
      theme: (index: number) => void; finish: () => void; fail: () => void; selection: () => string };
  }
}
function Fixture() {
  const [documents, setDocuments] = useState(initial);
  const [mode, setMode] = useState<"single" | "flow">("single");
  const [active, setActive] = useState(initial[0].id);
  const [theme, setTheme] = useState(0);
  const [modal, setModal] = useState(false);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [request, setRequest] = useState<{ action: "find" | "replace"; requestId: number } | null>(null);
  const [reveal, setReveal] = useState<EditorRevealRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [plans, setPlans] = useState<FlowReplacePlanItem[][]>([]);
  const [pending, setPending] = useState<FlowReplacePlanItem[] | null>(null);
  const change = (id: string, body: string) => setDocuments(ds => ds.map(d => d.id === id ? { ...d, body } : d));
  useEditorSearchShortcuts({ active: true, flow: mode === "flow", onFlowSearch: action => {
    setOpen(true); setExpanded(action === "replace");
    setRequest(r => ({ action, requestId: (r?.requestId ?? 0) + 1 }));
  } });
  window.searchFixture = { documents, plans, theme: setTheme,
    selection: () => {
      const view = EditorView.findFromDOM(document.querySelector(".cm-editor")!);
      return view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : "";
    },
    finish: () => {
      setDocuments(ds => ds.map(d => { const p = pending?.find(p => p.documentId === d.id); return p ? { ...d, body: p.newBody } : d; }));
      setBusy(false); setPending(null); setNotice("已完成测试替换");
    },
    fail: () => { setBusy(false); setPending(null); setError("测试冲突：正文已变化，整批未写入"); }
  };
  return <div className="app-shell" style={themeCssVariables(THEME_PRESETS[theme].colors) as CSSProperties}>
    <aside className="sidebar">
      <button onClick={() => setMode("single")}>单篇模式</button>
      <button onClick={() => setMode("flow")}>一图流模式</button>
      <button onClick={() => setActive(initial[1].id)}>第二篇</button>
      <button onClick={() => setModal(true)}>打开测试弹窗</button>
    </aside>
    <section className="workspace">
      <div className="workspace-toolbar">当前范围：测试文件夹</div>
      {mode === "single" ? <SingleDocumentView document={documents.find(d => d.id === active)!} onChange={change} /> :
        <FlowView documents={documents.slice(0, 30)} viewKey="test-folder" activeDocumentId={active}
          onActivate={setActive} onChange={change} searchReplaceBusy={busy} searchRevealRequest={reveal}
          searchPanel={<FlowSearchPanel open={open} replaceExpanded={expanded} documents={documents.slice(0, 30)}
            selectedDocumentIds={[initial[0].id, initial[39].id]} busy={busy} error={error} notice={notice}
            focusRequest={request} onClose={() => setOpen(false)} onReplaceExpandedChange={setExpanded}
            onReveal={match => { setActive(match.documentId); setReveal(r => ({ ...match, requestId: (r?.requestId ?? 0) + 1 })); }}
            onReplaceAll={items => { setPlans(ps => [...ps, [...items]]); setPending([...items]); setBusy(true); setError(null); setNotice(null); }} />}
        />}
    </section>
    {modal && <div className="dialog-backdrop"><section className="vault-dialog" role="dialog" aria-modal="true">
      <button onClick={() => setModal(false)}>关闭测试弹窗</button></section></div>}
  </div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture /></StrictMode>);
