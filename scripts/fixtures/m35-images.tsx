import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { MarkdownEditor } from "../../src/components/MarkdownEditor";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { ImageViewer } from "../../src/components/ImageViewer";
import { ResourceObjectMenu } from "../../src/components/ResourceObjectMenu";
import { buildMockDocuments } from "../../src/data/mock";
import type { ImageAsset } from "../../src/types";
import "../../src/components/sideDrafts.css";

// Synthetic pictures only. Each is a solid colour so a pasted copy can be checked by its pixels.
const ascii = (text: string) => [...text].map(char => char.charCodeAt(0));
const le = (value: number) => [value & 255, value >> 8];
/** A solid frame whose LZW codes stay 3 bits wide: a clear code before every pair of pixels. */
function gifFrame(index: number, width: number, height: number) {
  const pixels = width * height, codes: number[] = [];
  for (let pixel = 0; pixel < pixels; pixel += 2) codes.push(4, index, ...(pixel + 1 < pixels ? [index] : []));
  codes.push(5);
  const packed: number[] = [];
  let buffer = 0, bits = 0;
  for (const code of codes) {
    buffer |= code << bits; bits += 3;
    while (bits >= 8) { packed.push(buffer & 255); buffer >>= 8; bits -= 8; }
  }
  if (bits) packed.push(buffer & 255);
  const blocks: number[] = [];
  for (let start = 0; start < packed.length; start += 255) { const chunk = packed.slice(start, start + 255); blocks.push(chunk.length, ...chunk); }
  return [0x21, 0xf9, 4, 0x04, 50, 0, 0, 0, 0x2c, 0, 0, 0, 0, ...le(width), ...le(height), 0, 2, ...blocks, 0];
}
/** Two frames: red, then blue. A copy must carry the red first frame. */
function twoFrameGif(width: number, height: number) {
  return new Uint8Array([...ascii("GIF89a"), ...le(width), ...le(height), 0x80, 0, 0,
    0xff, 0x20, 0x20, 0x20, 0x40, 0xff,
    0x21, 0xff, 0x0b, ...ascii("NETSCAPE2.0"), 3, 1, 0, 0, 0,
    ...gifFrame(0, width, height), ...gifFrame(1, width, height), 0x3b]);
}
async function solid(width: number, height: number, color: string, type: string) {
  const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
  const context = canvas.getContext("2d")!; context.fillStyle = color; context.fillRect(0, 0, width, height);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, .95));
  if (!blob || blob.type !== type) throw new Error("This browser cannot encode " + type);
  return new Uint8Array(await blob.arrayBuffer());
}
const specs = [
  { name: "横图", width: 1176, height: 540, color: "#406886", type: "image/png" },
  { name: "方图", width: 600, height: 600, color: "#4a7a4a", type: "image/png" },
  { name: "竖图916", width: 1080, height: 1920, color: "#777799", type: "image/png" },
  { name: "竖图13", width: 600, height: 1800, color: "#886644", type: "image/png" },
  { name: "竖图110", width: 500, height: 5000, color: "#446688", type: "image/png" },
  { name: "照片", width: 320, height: 200, color: "#c04020", type: "image/jpeg" },
  { name: "网图", width: 200, height: 320, color: "#20a040", type: "image/webp" },
  { name: "动图", width: 60, height: 40, color: "#ff2020", type: "image/gif" }
];
const pictures = await Promise.all(specs.map(async (spec, index) => {
  const bytes = spec.type === "image/gif" ? twoFrameGif(spec.width, spec.height) : await solid(spec.width, spec.height, spec.color, spec.type);
  const asset: ImageAsset = { id: "00000000-0000-4000-8000-" + String(index + 1).padStart(12, "0"), sha256: "m35-" + index,
    relativePath: "assets/m35-" + index, mimeType: spec.type, sizeBytes: bytes.length, createdAt: 1 };
  return { ...spec, bytes, asset };
}));
const assets = pictures.map(picture => picture.asset);
const bytesById = new Map(pictures.map(picture => [picture.asset.id, picture.bytes]));
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string, args?: { input?: { id?: string } }) => {
  if (command !== "read_image_asset") return null;
  const bytes = bytesById.get(args?.input?.id ?? "");
  if (!bytes) throw new Error("missing synthetic image");
  return bytes;
} } });

type Mode = "editor" | "single" | "quick" | "side" | "flow";
interface Scene { mode: Mode; bodies: string[]; pane: { width: number; height: number }; generation: number }
const base = buildMockDocuments(40);
function Fixture() {
  const [scene, setScene] = useState<Scene>({ mode: "editor", bodies: [""], pane: { width: 1000, height: 900 }, generation: 0 });
  const documents = scene.bodies.map((body, index) => ({ ...base[index], folderId: "inbox", title: "样本 " + (index + 1), body }));
  const update = (id: string, body: string) => setScene(current => ({ ...current,
    bodies: current.bodies.map((value, index) => base[index].id === id ? body : value) }));
  Object.assign(window, { m35: {
    pictures: pictures.map(({ name, width, height, color, type, asset }) => ({ name, width, height, color, type, id: asset.id })),
    show: (mode: Mode, bodies: string[], pane = { width: 1000, height: 900 }) =>
      setScene(current => ({ mode, bodies, pane, generation: current.generation + 1 })),
    bodies: () => scene.bodies,
    digest: async (name: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", pictures.find(picture => picture.name === name)!.bytes))]
      .map(byte => byte.toString(16).padStart(2, "0")).join(""),
    view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)
  } });
  const first = documents[0];
  return <div className="app-shell app-shell--sidebar-hidden"><section className="workspace" key={scene.generation}>
    {scene.mode === "editor" && <div data-editor-viewport="" style={{ width: scene.pane.width, height: scene.pane.height, overflow: "auto" }}>
      <MarkdownEditor documentId={"m35-" + scene.generation} value={scene.bodies[0]} imageAssets={assets}
        onChange={body => update(base[0].id, body)} ariaLabel="正文" />
    </div>}
    {(scene.mode === "single" || scene.mode === "quick") && <SingleDocumentView document={first} quickMode={scene.mode === "quick"}
      imageAssets={assets} onChange={update} />}
    {scene.mode === "side" && <aside className="side-draft-panel" aria-label="侧稿" style={{ width: scene.pane.width, height: scene.pane.height }}>
      <SingleDocumentView document={first} sideDraft={{ id: "side-m35", ownerId: base[1].id, onFocus: () => {} }}
        imageAssets={assets} onChange={update} />
    </aside>}
    {scene.mode === "flow" && <FlowView documents={documents} viewKey={"m35-" + scene.generation} activeDocumentId={first.id}
      onActivate={() => {}} onChange={update} overviewMode="proportional" imageAssets={assets} />}
    <ImageViewer /><ResourceObjectMenu />
  </section></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
