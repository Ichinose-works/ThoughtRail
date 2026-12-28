import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { EditorDisplayDialog } from "../../src/components/EditorDisplayDialog";
import { FileReferenceDialog } from "../../src/components/FileReferenceDialog";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, editorDisplayCssVariables } from "../../src/utils/editorDisplayPreferences";
import { DEFAULT_THEME_PREFERENCES } from "../../src/utils/themePreferences";
import type { ThoughtDocument } from "../../src/types";
const asset = { id: "00000000-0000-4000-8000-000000000011", sha256: "fixture", relativePath: "assets/a.png", mimeType: "image/png", sizeBytes: 68, createdAt: 1 };
const canvas = document.createElement("canvas"); canvas.width = 480; canvas.height = 180;
const ctx = canvas.getContext("2d")!; ctx.fillStyle = "#7eabb9"; ctx.fillRect(0,0,480,180);
const bytes = Uint8Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), c => c.charCodeAt(0));
Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === "read_image_asset") return bytes;
  if (command === "list_local_font_families") return ["Segoe UI"];
  throw Error(`Unexpected fixture IPC: ${command}`);
} } });
const sample = (body: string): ThoughtDocument => ({ id: "display-test", title: "显示验收", body,
  folderId: "inbox", kind: "未分类", tags: [], updatedLabel: "今天", sequence: 0,
  viewState: { documentId: "display-test", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } });
function Fixture() {
  const [doc, setDoc] = useState(sample("开头\n结尾"));
  const [mode, setMode] = useState("single"), [settings, setSettings] = useState(false);
  const [prefs, setPrefs] = useState({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES });
  const update = (_id: string, body: string) => setDoc(doc => ({ ...doc, body }));
  Object.assign(window, { displayProbe: { mode: setMode, settings: setSettings, preferences: setPrefs,
    reset: (body: string) => setDoc(sample(body)), body: () => doc.body, prefs: () => prefs,
    view: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!) } });
  return <><FileReferenceDialog /><div className="app-shell app-shell--sidebar-hidden theme-b" style={editorDisplayCssVariables(prefs)}>
    <section className="workspace">
      <header><button id="toolbar-probe">普通工具</button></header>
      {mode === "flow" ? <FlowView documents={[doc]} activeDocumentId={doc.id} viewKey="display" onActivate={() => undefined} imageAssets={[asset]} onChange={update} />
        : <SingleDocumentView document={doc} quickMode={mode === "quick"} imageAssets={[asset]} onChange={update} />}
    </section>
    {settings && <EditorDisplayDialog preferences={prefs} themePreferences={DEFAULT_THEME_PREFERENCES} onChange={setPrefs} onThemeChange={() => undefined} onClose={() => setSettings(false)} />}
  </div></>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
