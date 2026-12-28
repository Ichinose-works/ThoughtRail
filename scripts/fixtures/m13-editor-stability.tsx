import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { clearVaultImagePreviewUrls } from "../../src/services/vault";
import type { DocumentViewState, ImageAsset, ThoughtDocument } from "../../src/types";

const canvas = document.createElement("canvas"); canvas.width = 300; canvas.height = 100;
const context = canvas.getContext("2d")!; context.fillStyle = "#99b6c9"; context.fillRect(0, 0, 300, 100);
const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), c => c.charCodeAt(0));
let delayed = false, releases: (() => void)[] = [];
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === "read_image_asset") { if (delayed) await new Promise<void>(resolve => releases.push(resolve)); return bytes; }
  throw new Error(`Unexpected fixture command: ${command}`);
} } });
const asset: ImageAsset = { id: "00000000-0000-4000-8000-000000000011", sha256: "stability-image",
  relativePath: "assets/sample.png", mimeType: "image/png", sizeBytes: bytes.length, createdAt: 1 };
const picture = `![用于验证跨资源拖选时源码换行的图片说明文字](thoughtrail-asset://${asset.id})`;
const file = "[用于验证跨资源拖选时源码换行的测试文件名称.txt](thoughtrail-file://00000000-0000-4000-8000-000000000012)";
const notes = Array.from({ length: 5 }, (_, i) => `[^n${i}]: 脚注说明${i}可以点击选择\n    后续说明${i}同样可编辑\n\n    第二段${i}完整保留`).join("\n\n");
const samples: Record<string, string> = {
  plain: Array.from({ length: 120 }, (_, i) => `纯文行${i}：ABCDE 中文正文，保持选择和编辑位置。`).join("\n"),
  images: Array.from({ length: 4 }, (_, i) => `图片之前${i} ABCDE\n${picture}\n图片之后${i} ABCDE\n资源间文字${i}正常选择`).join("\n"),
  files: Array.from({ length: 5 }, (_, i) => `文件之前${i} ABCDE\n${file}\n文件之后${i} ABCDE\n资源间文字${i}正常选择`).join("\n"),
  notes: "正文引用[^n0] [^n1] [^n2] [^n3] [^n4]\n\n" + notes,
  mixed: `开头文字 ABCDE\n${picture}\n夹在资源之间 ABCDE\n${file}\n资源之后 ABCDE[^n0]\n\n${notes}`
};
let sequence = 0;
const sample = (kind: string): ThoughtDocument => ({ id: `stability-${kind}-${++sequence}`, title: kind, body: samples[kind],
  folderId: "inbox", kind: "样本", tags: [], sequence: 0, updatedLabel: "刚刚",
  viewState: { documentId: `stability-${kind}-${sequence}`, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } });
function Fixture() {
  const [doc, setDoc] = useState(() => sample("plain"));
  const [mode, setMode] = useState("single");
  const [autoCompletion, setAutoCompletion] = useState(true);
  const updateView = (_id: string, patch: Partial<DocumentViewState>) => setDoc(current => ({ ...current, viewState: { ...current.viewState, ...patch } }));
  const update = (_id: string, body: string) => setDoc(current => ({ ...current, body }));
  Object.assign(window, { stabilityProbe: {
    completion: setAutoCompletion,
    delay: () => { delayed = true; clearVaultImagePreviewUrls(); },
    release: () => { delayed = false; for (const resolve of releases) resolve(); releases = []; },
    sample: (kind: string, mode: string) => { setMode(mode); setDoc(sample(kind)); }, doc: () => doc,
    custom: (body: string, mode: string) => { setMode(mode); setDoc({...sample("plain"),body}); },
    view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!),
    scroll: () => document.querySelector<HTMLElement>(".single-view, .flow-scroll")
  } });
  return <div className="app-shell app-shell--sidebar-hidden"><section className="workspace">
    {mode === "flow" ? <FlowView documents={[doc]} viewKey={doc.id} activeDocumentId={doc.id} onActivate={() => undefined}
      autoCompletion={autoCompletion}
      imageAssets={[asset]} onImportImage={async () => asset} onChange={update} onViewStateChange={updateView} />
      : <SingleDocumentView document={doc} autoCompletion={autoCompletion} quickMode={mode === "quick"} imageAssets={[asset]} onImportImage={async () => asset} onChange={update} onViewStateChange={updateView} />}
  </section></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
