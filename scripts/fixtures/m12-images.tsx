import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { ImageViewer } from "../../src/components/ImageViewer";
import { clearVaultImagePreviewUrls } from "../../src/services/vault";
import type { DocumentViewState, FlowViewAnchor, ImageAsset, ThoughtDocument } from "../../src/types";

const canvas = document.createElement("canvas"); canvas.width = 800; canvas.height = 1000;
const context = canvas.getContext("2d")!;
for (let row = 0; row < 10; row++) {
  context.fillStyle = row % 2 ? "#80b1c2" : "#f3c882"; context.fillRect(0, row * 100, 800, 100);
  context.fillStyle = "#20242a"; context.font = "40px sans-serif"; context.fillText(`Image row ${row + 1}`, 50, row * 100 + 64);
}
const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), c => c.charCodeAt(0));
let delayed = false;
let release: (() => void)[] = [];
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === "read_image_asset") { if (delayed) await new Promise<void>(resolve => release.push(resolve)); return bytes; }
  throw new Error(`Unexpected fixture command: ${command}`);
} } });
const asset: ImageAsset = { id: "00000000-0000-4000-8000-000000000001", sha256: "image-fixture",
  relativePath: "assets/fixture.png", mimeType: "image/png", sizeBytes: bytes.length, createdAt: 1 };
const picture = `![纵向验收图](thoughtrail-asset://${asset.id})`;
const body = Array.from({ length: 3 }, (_, i) => `图片段落 ${i + 1}\n${picture}\n第 ${i + 1} 张图后的定位文字。\n`).join("\n")
  + "\n" + Array.from({ length: 45 }, (_, i) => `后续正文 ${i + 1}：保留编辑位置和内容。`).join("\n");
const sample = (id: string, body: string): ThoughtDocument => ({ id, title: id, body, folderId: "inbox", kind: "测试",
  tags: [], updatedLabel: "今天", sequence: 0, viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } });
function Fixture() {
  const [docs, setDocs] = useState([sample("images", body), sample("other", "另一个文档")]);
  const [active, setActive] = useState("images");
  const [mode, setMode] = useState("single");
  const [visible, setVisible] = useState(true);
  const [assetsAvailable, setAssetsAvailable] = useState(true);
  const [flowAnchor, setFlowAnchor] = useState<FlowViewAnchor | null>(null);
  const updateView = (id: string, patch: Partial<DocumentViewState>) => setDocs(items => items.map(doc =>
    doc.id === id ? { ...doc, viewState: { ...doc.viewState, ...patch } } : doc));
  const update = (id: string, body: string) => setDocs(items => items.map(doc => doc.id === id ? { ...doc, body } : doc));
  Object.assign(window, { imageProbe: { mode: setMode, active: setActive, visible: setVisible, assets: setAssetsAvailable,
    delay: () => { delayed = true; clearVaultImagePreviewUrls(); },
    release: () => { delayed = false; for (const resolve of release) resolve(); release = []; },
    docs: () => docs, flowAnchor: () => flowAnchor,
    imageBytes: () => [...bytes],
    view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)
  } });
  return <div className="app-shell app-shell--sidebar-hidden"><section className="workspace">
    <ImageViewer />
    {visible && (mode === "flow" ? <FlowView documents={[docs[0]]} viewKey="images" activeDocumentId="images" onActivate={() => undefined}
      imageAssets={assetsAvailable ? [asset] : []} onChange={update} initialFlowAnchor={flowAnchor} onFlowAnchorChange={setFlowAnchor} />
      : <SingleDocumentView document={docs.find(doc => doc.id === active)!} imageAssets={assetsAvailable ? [asset] : []} onChange={update} onViewStateChange={updateView} />)}
  </section></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
