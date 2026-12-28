/// <reference types="vite/client" />
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { MarkdownEditor } from "../../src/components/MarkdownEditor";
import { invoke } from "@tauri-apps/api/core";
import type { ImageAsset } from "../../src/types";
import { useEditorSearchShortcuts } from "../../src/hooks/useEditorSearchShortcuts";

// Synthetic data only. The browser harness intercepts IPC; no actual vault or AI calls.
const asset: ImageAsset = {
  id: "01950000-0000-7000-8000-000000000001", sha256: "csp-fixture",
  relativePath: "assets/csp.png", mimeType: "image/png", sizeBytes: 68, createdAt: 0
};
const fixtureWindow = window as typeof window & {
  __TAURI_INTERNALS__: { invoke: (command: string, args?: unknown) => Promise<ArrayBuffer> };
  cspProbe: () => Promise<{ evalBlocked: boolean; ipc: number }>;
  cspProbeResult?: { evalBlocked: boolean; ipc: number };
  cspHotUpdates: number;
};
fixtureWindow.__TAURI_INTERNALS__ = {
  invoke: (command, args) => fetch(`http://ipc.localhost/${command}`, {
    method: "POST", body: JSON.stringify(args)
  }).then(response => response.arrayBuffer())
};
fixtureWindow.cspHotUpdates ??= 0;
if (import.meta.hot) import.meta.hot.accept(() => { fixtureWindow.cspHotUpdates += 1; });
fixtureWindow.cspProbe = async () => {
  let evalBlocked = false;
  // Run from page code, not DevTools evaluation (which bypasses script CSP).
  try { new Function("return 7")(); } catch (error) { evalBlocked = error instanceof EvalError; }
  return { evalBlocked, ipc: (await invoke<ArrayBuffer>("csp_probe")).byteLength };
};
function Fixture() {
  useEditorSearchShortcuts({ active: true, flow: false, onFlowSearch: () => undefined });
  const [body, setBody] = useState(`CSP 测试正文 needle\n\n![验收图片](thoughtrail-asset://${asset.id})\n\n结尾`);
  return <div className="app-shell"><section className="workspace">
    <button onClick={() => { void fixtureWindow.cspProbe().then(result => { fixtureWindow.cspProbeResult = result; }); }}>执行 CSP 负向检查</button>
    <MarkdownEditor documentId="csp-fixture" ariaLabel="CSP 测试正文" value={body} onChange={setBody} imageAssets={[asset]} activeForSearch />
  </section></div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Fixture /></StrictMode>);
