import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { PolishSuggestionDialog } from "../../src/components/PolishSuggestionDialog";
import { useEditorSearchShortcuts } from "../../src/hooks/useEditorSearchShortcuts";
import type { EditorRevealRequest, ThoughtDocument } from "../../src/types";

const sample = (id: string, body: string): ThoughtDocument => ({ id, body, title: `“样本” ${id}`, kind: "未分类", folderId: "inbox", tags: [], updatedLabel: "今天", sequence: 0,
  viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } });
type Probe = { setText(text: string): void; snapshot(): { id: string; body: string; head: number; focused: boolean }[] };
declare global { interface Window { maintenanceProbe: Probe } }
function Fixture() {
  const [docs, setDocs] = useState([sample("a", "正文"), sample("b", "第二篇")]);
  const [active, setActive] = useState("a");
  const [flow, setFlow] = useState(false);
  const [quick, setQuick] = useState(false);
  const [request, setRequest] = useState<EditorRevealRequest | null>(null);
  const [font, setFont] = useState("serif");
  const current = docs.find(doc => doc.id === active)!;
  const update = (id: string, body: string) => setDocs(items => items.map(doc => doc.id === id ? { ...doc, body } : doc));
  useEditorSearchShortcuts({ active: true, flow, onFlowSearch: () => undefined });
  window.maintenanceProbe = {
    setText: text => update(active, text),
    snapshot: () => [...document.querySelectorAll<HTMLElement>(".cm-editor")].map(el => {
      const view = EditorView.findFromDOM(el)!;
      return { id: el.closest("[data-reorder-document-id]")?.getAttribute("data-reorder-document-id") ?? active,
        body: view.state.doc.toString(), head: view.state.selection.main.head, focused: view.hasFocus };
    })
  };
  return <div className="app-shell app-shell--sidebar-hidden" style={{ "--editor-font-family": font === "serif" ? "Georgia, SimSun, serif" : "Consolas, monospace", "--editor-font-size": "20px" } as React.CSSProperties}>
    <section className="workspace">
      <header className={`workspace-toolbar${quick ? " workspace-toolbar--quick" : ""}`}>
        <button onClick={() => { const id = crypto.randomUUID(); setDocs(items => [...items, sample(id, "")]); setActive(id); setFlow(false); setRequest({ documentId: id, anchor: 0, head: 0, requestId: Date.now() }); }}>新建样本</button>
        <button onClick={() => setFlow(!flow)}>切换视图</button>
        <button onClick={() => setQuick(!quick)}>快速模式</button>
        <button onClick={() => setDocs(items => items.map(doc => doc.id === active ? { ...doc, updatedLabel: "刚刚", title: `${doc.title}改名` } : doc))}>模拟元数据刷新</button>
        <button onClick={() => setFont(font === "serif" ? "mono" : "serif")}>切换字体</button>
        <input aria-label="非正文输入" />
      </header>
      {flow ? <FlowView documents={docs} viewKey="inbox" activeDocumentId={active} onActivate={setActive} onChange={update} /> :
        <SingleDocumentView document={current} persistent quickMode={quick} onChange={update} revealRequest={request} />}
    </section>
  </div>;
}
function ReviewFixture() {
  const original = Array.from({ length: 90 }, (_, i) => `第${i}段记录：这是需要逐项核对的原始表达，段落与事实等待人工确认。`).join("\n");
  const revised = original.replaceAll("原始表达", "修改后的表达");
  return <PolishSuggestionDialog documentTitle="大量修改验收" providerLabel="合成样本" usesCloud={false}
    candidate={{ id: "review", documentId: "sample", createdAt: 1, status: "pending", provider: "ollama",
      polishStrength: "light", originalBody: original, originalText: original, revisedText: revised,
      selectionStart: 0, selectionEnd: original.length, summary: "独立合成样本", confidence: 1,
      model: "fixture", elapsedMs: 1, appliedBody: null, resolvedAt: null }}
    generating={false} cancelling={false} applying={false} error={null} sourceNotice={null}
    applicationBlocked={false} onRetry={() => undefined} onCancel={() => undefined}
    onDiscard={() => undefined} onApply={() => undefined} onClose={() => undefined} />;
}
createRoot(document.getElementById("root")!).render(<StrictMode>{location.search.includes("review") ? <ReviewFixture /> : <Fixture />}</StrictMode>);
