import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { SingleDocumentView } from "../../src/components/SingleDocumentView";
import { FlowView } from "../../src/components/FlowView";
import { EditorDisplayDialog } from "../../src/components/EditorDisplayDialog";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, editorDisplayCssVariables } from "../../src/utils/editorDisplayPreferences";
import { DEFAULT_THEME_PREFERENCES, themeCssVariables } from "../../src/utils/themePreferences";
import type { ThoughtDocument } from "../../src/types";

const text = "中文书写 ABC 123 — − + ± =";
const body = [text, `**${text}**`, "#一级标题 中文 Aa 123", "###三级标题 中文 Aa 123", "######六级标题 中文 Aa 123",
  "普通符号 ——— -- ++ ± − + ＝。", "*中文倾斜* 和 **加粗**，```注释里的 + — **不是加粗**```。"].join("\n");
const doc: ThoughtDocument = { id: "font-sample", title: "字体与语法对照", body, kind: "测试", folderId: "inbox",
  tags: [], updatedLabel: "今天", sequence: 0, viewState: { documentId: "font-sample", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 } };
function Fixture() {
  const [preferences, setPreferences] = useState({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, fontScale: 1.25 });
  const [mode, setMode] = useState("single");
  const [current, setCurrent] = useState(doc);
  Object.assign(window, { fontProbe: {
    choose: (name: string) => setPreferences(p => ({ ...p, fontFamily: name ? "custom" : "system", customFontName: name })),
    mode: setMode,
    body: () => EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)?.state.doc.toString()
  } });
  return <div className="app-shell app-shell--sidebar-hidden" style={{ ...themeCssVariables(DEFAULT_THEME_PREFERENCES),
    ...editorDisplayCssVariables(preferences) } as React.CSSProperties}>
    <section className="workspace">
      {mode === "settings" ? <EditorDisplayDialog preferences={preferences} onChange={setPreferences}
        themePreferences={DEFAULT_THEME_PREFERENCES} onThemeChange={() => undefined} onClose={() => setMode("single")} />
        : mode === "flow" ? <FlowView documents={[current]} viewKey="font" activeDocumentId={current.id} onActivate={() => undefined}
          onChange={(_id, body) => setCurrent({ ...current, body })} />
        : <SingleDocumentView document={current} onChange={(_id, body) => setCurrent({ ...current, body })} />}
    </section>
  </div>;
}
createRoot(document.getElementById("root")!).render(<Fixture />);
