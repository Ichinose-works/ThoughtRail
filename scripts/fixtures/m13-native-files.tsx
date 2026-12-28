// Native-only verification fixture. Not imported by the application or production build.
import "../../src/main";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import { EditorView } from "@codemirror/view";
import { importResourcesAt } from "../../src/resourceDrop";
function Probe() {
  const [result, setResult] = useState("仅验收：选择文件检验原生 DOM File 路径桥接；正文使用当前光标。");
  return <aside style={{ position: "fixed", top: 35, right: 15, zIndex: 190, background: "#fff", color: "#222", padding: 8, width: 340, border: "1px solid #888" }}>
    <label>原生文件桥接验收<input type="file" multiple onChange={async event => {
      const view = EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!);
      if (!view) return setResult("请先打开测试文档");
      const files = [...(event.target.files ?? [])];
      setResult("正在检查…");
      const success = await importResourcesAt(view, files, view.state.selection.main.head);
      setResult(success ? "原生文件路径、完整快照及原位置写入成功" : "检查未完成，请查看文件错误");
    }} /></label><output>{result}</output>
  </aside>;
}
const host = document.createElement("div"); document.body.append(host); createRoot(host).render(<Probe />);
