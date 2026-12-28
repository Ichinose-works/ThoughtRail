import { FileReferenceDialog } from "../../src/components/FileReferenceDialog";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { historyField } from "@codemirror/commands";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import type { ThoughtDocument } from "../../src/types";
const asset = { id: "00000000-0000-4000-8000-000000000011", sha256: "fixture", relativePath: "assets/a.png", mimeType: "image/png", sizeBytes: 68, createdAt: 1 };
const canvas = document.createElement("canvas"); canvas.width = 150; canvas.height = 90;
canvas.getContext("2d")!.fillRect(0, 0, 150, 90);
const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), c => c.charCodeAt(0));
const fileCalls: unknown[] = [];
Object.assign(window, { resourceCalls: fileCalls, __TAURI_INTERNALS__: { invoke: async (command: string, input: unknown) => {
  fileCalls.push({ command, input });
  if (command === "open_file_snapshot") return;
  if (command === "get_file_snapshot") return { id: "11111111-1111-4111-8111-111111111111", fileName: "文件样本.txt", sourcePath: "C:/test/文件样本.txt", createdAt: 1, sizeBytes: 10 };
  if (command === "compare_file_snapshot") return { status: "equal" };
  if (command === "read_image_asset") return bytes;
  throw new Error(`Unexpected fixture command: ${command}`);
} } });
const initial = "这里是正文中的引用[^1]。\n\n[^1]: 第一段脚注说明。\n    这行仍属于同一条脚注。\n\n    这是同一条脚注中的第二段，含有**粗体**。";
const sample = (body: string): ThoughtDocument => { const id = crypto.randomUUID(); return { id, title: "多段脚注验收", body, folderId: "inbox", kind: "测试", tags: [], updatedLabel: "今天", sequence: 0,
  viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } }; };
function Fixture() {
  const [doc, setDoc] = useState(() => sample(initial));
  const [mode, setMode] = useState("single");
  const [theme, setTheme] = useState("b");
  const update = (_id: string, body: string) => setDoc(doc => ({ ...doc, body }));
  Object.assign(window, { footnoteProbe: { mode: setMode, theme: setTheme, reset: (body: string) => setDoc(sample(body)), initial,
    body: () => doc.body, history: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)!.state.toJSON({history: historyField}), view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!) } });
  return <><FileReferenceDialog /><div className={`app-shell app-shell--sidebar-hidden theme-${theme}`}><section className="workspace">
    {mode === "flow" ? <FlowView documents={[doc]} viewKey="footnotes" activeDocumentId={doc.id} onActivate={() => undefined} imageAssets={[asset]} onChange={update} />
      : <SingleDocumentView document={doc} imageAssets={[asset]} onChange={update} />}
  </section></div></>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
