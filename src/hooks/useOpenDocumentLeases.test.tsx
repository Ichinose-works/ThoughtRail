// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { useOpenDocumentLeases } from "./useOpenDocumentLeases";
import { cancelDocumentWindowClose, closeDocumentTab, stageDocumentWindowClose } from "../services/documentLifecycle";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
let root: Root;
let host: HTMLDivElement;
beforeEach(() => { vi.clearAllMocks(); (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true; host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
function Harness({ ids }: { ids: string[] }) {
  const lease = useOpenDocumentLeases("library", ids, false);
  return <div><span>{lease.ready ? "editable" : "waiting"}{lease.error}</span><button disabled={lease.pending} onClick={lease.retry}>重试登记</button></div>;
}
it("keeps editors unavailable until registration and preserves serial order through StrictMode", async () => {
  let resolve!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>((done) => { resolve = done; }) as never).mockResolvedValue(undefined);
  await act(async () => root.render(<StrictMode><Harness ids={["doc-a"]} /></StrictMode>));
  expect(host.querySelector("span")!.textContent).toBe("waiting");
  await act(async () => { resolve(); });
  expect(host.querySelector("span")!.textContent).toBe("editable");
  const registrations = vi.mocked(invoke).mock.calls.filter(([command]) => command === "register_open_documents");
  expect(registrations).toHaveLength(2);
  const first = registrations[0][1] as { input: { sequence: number } };
  const second = registrations[1][1] as { input: { sequence: number } };
  expect(second.input.sequence).toBeGreaterThan(first.input.sequence);
  await act(async () => { await stageDocumentWindowClose(true); await cancelDocumentWindowClose(); await closeDocumentTab("doc-a", true); });
  expect(vi.mocked(invoke).mock.calls.slice(-3).map(([command]) => command)).toEqual([
    "stage_document_window_close", "cancel_document_window_close", "close_document_tab"
  ]);
});
it("failed registration shows a reason and never makes the new document editable", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("库绑定变化"));
  await act(async () => root.render(<Harness ids={["doc-b"]} />));
  expect(host.textContent).toContain("waiting");
  expect(host.textContent).toContain("库绑定变化");
});
it("explicit retry keeps the failure and editing gate until registration actually succeeds", async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error("database is locked"));
  await act(async () => root.render(<Harness ids={["doc-c"]} />));
  let resolve!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }) as never);
  await act(async () => host.querySelector("button")!.click());
  expect(host.textContent).toContain("waiting");
  expect(host.textContent).toContain("database is locked");
  expect(host.querySelector("button")!.disabled).toBe(true);
  await act(async () => resolve());
  expect(host.querySelector("span")!.textContent).toBe("editable");
  const calls = vi.mocked(invoke).mock.calls.filter(([command]) => command === "register_open_documents");
  expect(calls).toHaveLength(2);
  expect(calls.map(([, args]) => (args as { input: { documentIds: string[] } }).input.documentIds)).toEqual([["doc-c"], ["doc-c"]]);
});
