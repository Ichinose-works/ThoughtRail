import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import type { ThoughtDocument } from "../../src/types";
const initial = "这里是正文中的引用[^1]。\n\n[^1]: 第一段脚注说明。\n    这行仍属于同一条脚注。\n\n    这是同一条脚注中的第二段，含有**粗体**。";
const sample = (body: string): ThoughtDocument => { const id = crypto.randomUUID(); return { id, title: "多段脚注验收", body, folderId: "inbox", kind: "测试", tags: [], updatedLabel: "今天", sequence: 0,
  viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } }; };
function Fixture() {
  const [doc, setDoc] = useState(() => sample(initial));
  const [mode, setMode] = useState("single");
  const [theme, setTheme] = useState("b");
  const update = (_id: string, body: string) => setDoc(doc => ({ ...doc, body }));
  Object.assign(window, { footnoteProbe: { mode: setMode, theme: setTheme, reset: (body: string) => setDoc(sample(body)), initial,
    body: () => doc.body, view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!) } });
  return <div className={`app-shell app-shell--sidebar-hidden theme-${theme}`}><section className="workspace">
    {mode === "flow" ? <FlowView documents={[doc]} viewKey="footnotes" activeDocumentId={doc.id} onActivate={() => undefined} onChange={update} />
      : <SingleDocumentView document={doc} onChange={update} />}
  </section></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
