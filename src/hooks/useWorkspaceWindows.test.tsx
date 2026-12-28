// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useWorkspaceWindows } from "./useWorkspaceWindows";
import type { WorkspaceOverview, WorkspaceRequest } from "../services/workspaceOrganizer";

const bridge = vi.hoisted(() => ({
  listen: vi.fn(), workspacePins: vi.fn(), workspaceOverview: vi.fn(), applyWorkspaceAction: vi.fn(),
  takeWorkspaceRequest: vi.fn(), finishWorkspaceRequest: vi.fn()
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: bridge.listen }));
vi.mock("../services/vault", () => ({ isTauriRuntime: () => true }));
vi.mock("../services/workspaceOrganizer", () => bridge);

const subscriptions = new Map<string, Set<(event?: { payload: unknown }) => void>>();
let inbox: WorkspaceRequest[] = [];
let root: Root, host: HTMLElement;
const callbacks = { openDocument: vi.fn(), applyLayout: vi.fn(), flushSession: vi.fn(), reportError: vi.fn() };
const empty: WorkspaceOverview = { currentWindowId: "w", pins: [], tabs: [], windows: [], groups: [], layouts: [] };
function Probe() {
  const manager = useWorkspaceWindows({ windowId: "w", libraryId: "library", bindingGeneration: 1,
    libraryName: "合成库", libraryPath: "fixture" }, callbacks);
  return <><button onClick={() => manager.setOpened(true)}>打开</button>
    <button onClick={() => void manager.act({ action: "restoreGroup", groupId: "g" })}>恢复整组</button>
    <output>{manager.overview?.pins.map(d => d.title).join(",")}</output>
    <div role="alert">{manager.error}</div></>;
}
async function mount() { await act(async () => root.render(<StrictMode><Probe /></StrictMode>)); }
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.resetAllMocks();
  inbox = []; subscriptions.clear();
  bridge.listen.mockImplementation(async (event: string, fn: (event?: { payload: unknown }) => void) => {
    if (!subscriptions.has(event)) subscriptions.set(event, new Set());
    const set = subscriptions.get(event)!; set.add(fn); return () => set.delete(fn);
  });
  bridge.workspaceOverview.mockResolvedValue(empty);
  bridge.workspacePins.mockResolvedValue([]);
  bridge.takeWorkspaceRequest.mockImplementation(async () => inbox.shift() ?? null);
  bridge.finishWorkspaceRequest.mockResolvedValue(undefined);
  callbacks.openDocument.mockResolvedValue(true); callbacks.flushSession.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("drains startup and event requests once, retaining view state for a reopened tab", async () => {
  const viewState = { documentId: "b", anchor: 4, head: 7, scrollTop: 158, updatedAt: 8 };
  inbox.push({ kind: "document", libraryId: "library", requestId: "1", documentId: "b", viewState },
    { kind: "snapshot", libraryId: "library", requestId: "2" });
  await mount();
  expect(callbacks.openDocument).toHaveBeenCalledExactlyOnceWith("b", viewState);
  expect(callbacks.flushSession).toHaveBeenCalledTimes(1);
  expect(bridge.finishWorkspaceRequest.mock.calls).toEqual([["1", null], ["2", null]]);
  callbacks.applyLayout.mockRejectedValue(new Error("标题尚未保存"));
  inbox.push({ kind: "layout", libraryId: "library", requestId: "3" }, { kind: "document", libraryId: "other", requestId: "4", documentId: "a" });
  await act(async () => { subscriptions.get("thoughtrail-workspace-request")!.forEach(fn => { fn(); fn(); }); });
  expect(callbacks.applyLayout).toHaveBeenCalledExactlyOnceWith("3");
  expect(bridge.finishWorkspaceRequest.mock.calls.slice(2)).toEqual([["3", "Error: 标题尚未保存"], ["4", "Error: 窗口已切换想法库。"]]);
  expect(callbacks.openDocument).toHaveBeenCalledTimes(1);
});

it("invalidates cached names immediately and discards an overview that predates a privacy change", async () => {
  const withTitle = (title: string) => ({ ...empty, pins: [{ id: "d", title, proposedTitle: null }] });
  await mount();
  bridge.workspaceOverview.mockResolvedValueOnce(withTitle("旧可见标题"));
  await act(async () => host.querySelector("button")!.click());
  expect(host.querySelector("output")?.textContent).toBe("旧可见标题");
  let delayed!: (value: WorkspaceOverview) => void;
  bridge.workspaceOverview.mockImplementationOnce(() => new Promise(resolve => { delayed = resolve; })).mockResolvedValue(empty);
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => {
    // A deposit in another library uses a data-free broadcast so every open panel is cleared.
    subscriptions.get("thoughtrail-workspaces-changed")!.forEach(fn => fn({ payload: { invalidate: true } }));
  });
  expect(host.textContent).not.toContain("旧可见标题");
  await act(async () => delayed(withTitle("迟到的私密标题")));
  expect(host.textContent).not.toContain("私密标题");
  expect(bridge.workspaceOverview).toHaveBeenCalledTimes(3);
});

it("refreshes partial group restores and preserves the failure message during subsequent polling", async () => {
  await mount();
  const pinReads = bridge.workspacePins.mock.calls.length;
  await act(async () => subscriptions.get("thoughtrail-workspaces-changed")!.forEach(fn => fn({ payload: { windows: true } })));
  expect(bridge.workspacePins).toHaveBeenCalledTimes(pinReads);
  await act(async () => host.querySelector("button")!.click());
  bridge.applyWorkspaceAction.mockRejectedValue("一扇窗口仍在保存");
  await act(async () => host.querySelectorAll("button")[1].click());
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(bridge.workspaceOverview).toHaveBeenCalledTimes(3);
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("一扇窗口仍在保存");
});
