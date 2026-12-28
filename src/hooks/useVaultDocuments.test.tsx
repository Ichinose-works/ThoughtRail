// @vitest-environment jsdom
import { probeVaultSync } from "../services/syncRecovery";
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThoughtDocument, VaultInfo } from "../types";
import { applyVaultManualTitle, createVaultDocument, getVaultDocument, saveVaultDocument, listVaultDocuments, retainVaultDocument } from "../services/vault";
import { broadcastVaultChange, listenForVaultChanges, type VaultChangePayload } from "../services/windowing";
import { FOCUS_SYNC_COALESCE_MS, useVaultDocuments } from "./useVaultDocuments";
import { getVaultAggregateSnapshot, trashVaultDocument, moveVaultDocuments, undoVaultDocumentMove } from "../services/vault";

vi.mock("../services/syncRecovery", async importOriginal => ({
  ...await importOriginal<typeof import("../services/syncRecovery")>(),
  probeVaultSync: vi.fn(async () => ({ready: true, checkedAtMs: Date.now(), nextCheckMs: Date.now() + 60_000, reason: null}))
}));

vi.mock("../services/vault", async (importOriginal) => ({
  ...await importOriginal<typeof import("../services/vault")>(),
  createVaultDocument: vi.fn(), saveVaultDocument: vi.fn(),
  getVaultDocument: vi.fn(),
  applyVaultManualTitle: vi.fn(),
  trashVaultDocument: vi.fn(),
  retainVaultDocument: vi.fn(),
  moveVaultDocuments: vi.fn(), undoVaultDocumentMove: vi.fn(),
  listVaultDocuments: vi.fn(), listTrashedDocuments: vi.fn(async () => []),
  listVaultFolders: vi.fn(async () => []), listVaultCollections: vi.fn(async () => []),
  listFolderFlowViewStates: vi.fn(async () => []), getVaultAggregateSnapshot: vi.fn(async () => ({
    rootId: "aggregate-root", rootName: "总集", settings: {}, folders: [], memberships: []
  }))
}));
vi.mock("../services/windowing", () => ({
  broadcastVaultChange: vi.fn(async () => undefined), currentWindowLabel: () => "main",
  getWindowLibraryContext: vi.fn(),
  listenForVaultChanges: vi.fn(async () => () => undefined),
  listenForLibraryRenames: vi.fn(async () => () => undefined)
}));

const info: VaultInfo = { path: "test.idea-vault", manifestVersion: 2, schemaVersion: 22, vaultId: "library-a", name: "验收库", documentCount: 0 };
const context = { windowId: "window-a", libraryId: info.vaultId, libraryName: info.name, libraryPath: info.path, bindingGeneration: 1 };
function draft(number: number): ThoughtDocument {
  return {
    id: `00000000-0000-4000-8000-${String(number).padStart(12, "0")}`, title: `无标题 ${number}`,
    titleOrigin: "temporary", titleLocked: false, body: "", folderId: "inbox", kind: "未分类", tags: [],
    status: "inbox", updatedLabel: "今天", sequence: number,
    viewState: { documentId: "", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const roots = new Set<Root>();
let vaultChangeHandler: ((payload: VaultChangePayload) => void) | null = null;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(listVaultDocuments).mockResolvedValue([]);
  vi.mocked(createVaultDocument).mockResolvedValue(draft(1));
  vi.mocked(getVaultDocument).mockResolvedValue(draft(1));
  vi.mocked(saveVaultDocument).mockResolvedValue({ id: draft(1).id, updatedAt: 2, contentHash: "test-hash" });
  vaultChangeHandler = null;
  vi.mocked(listenForVaultChanges).mockImplementation(async (handler) => {
    vaultChangeHandler = handler;
    return () => undefined;
  });
});
afterEach(async () => {
  await act(async () => { for (const root of roots) root.unmount(); });
  roots.clear();
  document.body.replaceChildren();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function mountWindow(recycleBlankOnClose = true) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  let output!: ReturnType<typeof useVaultDocuments>;
  const remap = vi.fn();
  function Probe() {
    output = useVaultDocuments({ enabled: true, recycleBlankOnClose, onDocumentIdChanged: remap, initialVaultInfo: info, initialWindowLibraryContext: context });
    return <output>{output.documents.map((item) => item.title).join("|")}</output>;
  }
  await act(async () => root.render(<StrictMode><Probe /></StrictMode>));
  expect(output.loading).toBe(false);
  return { get current() { return output; }, remap, root, container };
}

it("retains only after the current body is saved and broadcasts the persistent state", async () => {
  const original = {...draft(1),temporaryDraft:true,draftVisible:false};
  vi.mocked(listVaultDocuments).mockResolvedValue([original]);
  const window = await mountWindow(false);
  await act(async()=>window.current.updateBody(original.id,"正文"));
  const saved=deferred<Awaited<ReturnType<typeof saveVaultDocument>>>();
  vi.mocked(saveVaultDocument).mockReturnValueOnce(saved.promise);
  const retained={...original,body:"正文",temporaryDraft:false,draftVisible:true};
  vi.mocked(retainVaultDocument).mockResolvedValueOnce(retained);
  let pending:Promise<void>;
  await act(async()=>{pending=window.current.retainDocument(original.id);});
  expect(retainVaultDocument).not.toHaveBeenCalled();
  vi.mocked(listVaultDocuments).mockResolvedValue([retained]);
  await act(async()=>{saved.resolve({id:original.id,updatedAt:2,contentHash:"saved"});await pending;});
  expect(retainVaultDocument).toHaveBeenCalledExactlyOnceWith(original.id);
  expect(window.current.documents[0]).toMatchObject({body:"正文",temporaryDraft:false,draftVisible:true,titleLocked:false});
  expect(broadcastVaultChange).toHaveBeenCalledWith(original.id,"library");
});

it("a failed save never invokes retention or loses current input", async () => {
  vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
  const window=await mountWindow(false);
  await act(async()=>window.current.updateBody(draft(1).id,"未保存"));
  vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("save failure"));
  await act(async()=>{await expect(window.current.retainDocument(draft(1).id)).rejects.toThrow("安全保存");});
  expect(retainVaultDocument).not.toHaveBeenCalled();
  expect(window.current.documents[0].body).toBe("未保存");
});

describe("atomic document moves through the existing save chain", () => {
  const input = { space: "library" as const, targetFolderId: "target",
    documents: [1, 2].map(number => ({ id: draft(number).id, expectedParentId: "inbox" })) };
  const undo = { space: "library" as const, expectedScopes: [], restoreScopes: [] };

  it("waits for pending body saves, commits once and broadcasts one structural change", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1), draft(2)]);
    const window = await mountWindow(false);
    const bodySave = deferred<Awaited<ReturnType<typeof saveVaultDocument>>>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(bodySave.promise);
    const receipt = { documentIds: input.documents.map(item => item.id), undo };
    vi.mocked(moveVaultDocuments).mockResolvedValueOnce(receipt);
    let pending!: ReturnType<typeof window.current.moveDocuments>;
    await act(async () => {
      window.current.updateBody(draft(1).id, "必须先保存的正文");
      pending = window.current.moveDocuments(input);
    });
    expect(moveVaultDocuments).not.toHaveBeenCalled();
    vi.mocked(listVaultDocuments).mockResolvedValue([1, 2].map(number => ({ ...draft(number), folderId: "target", body: number === 1 ? "必须先保存的正文" : "" })));
    await act(async () => {
      bodySave.resolve({ id: draft(1).id, updatedAt: 2, contentHash: "saved" });
      expect(await pending).toBe(receipt);
    });
    expect(moveVaultDocuments).toHaveBeenCalledExactlyOnceWith(input);
    expect(vi.mocked(broadcastVaultChange).mock.calls.filter(call => call[1] === "library")).toEqual([[null, "library"]]);
    expect(window.current.documents.map(item => item.folderId)).toEqual(["target", "target"]);
    vi.mocked(undoVaultDocumentMove).mockResolvedValueOnce({ restoredScopeCount: 2 });
    await act(async () => { await window.current.undoDocumentMove(undo); });
    expect(undoVaultDocumentMove).toHaveBeenCalledExactlyOnceWith(undo);
  });

  it("does not move or undo when body saving fails and retains the unsaved text", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1), draft(2)]);
    const window = await mountWindow(false);
    vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("测试保存失败"))
      .mockRejectedValueOnce(new Error("测试保存仍然失败"));
    await act(async () => {
      window.current.updateBody(draft(1).id, "不能丢失");
      expect(await window.current.moveDocuments(input)).toBeNull();
      expect(await window.current.undoDocumentMove(undo)).toBeNull();
    });
    expect(moveVaultDocuments).not.toHaveBeenCalled();
    expect(undoVaultDocumentMove).not.toHaveBeenCalled();
    expect(window.current.documents[0]).toMatchObject({ body: "不能丢失", folderId: "inbox" });
  });

  it("propagates an atomic source conflict without broadcasting a partial result", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1), draft(2)]);
    const window = await mountWindow(false);
    vi.mocked(moveVaultDocuments).mockRejectedValueOnce(new Error("来源已变化，未移动任何文档"));
    await act(async () => {
      await expect(window.current.moveDocuments(input)).rejects.toThrow("未移动任何文档");
    });
    expect(broadcastVaultChange).not.toHaveBeenCalled();
    expect(window.current.documents.map(item => item.folderId)).toEqual(["inbox", "inbox"]);
  });
});

it("does not let a pending position refresh consume a full remote snapshot or replace current bodies", async () => {
  const existing = { ...draft(1), body: "原正文" };
  vi.mocked(listVaultDocuments).mockResolvedValue([existing]);
  vi.mocked(createVaultDocument).mockResolvedValue({ ...draft(2), body: "新文档" });
  const window = await mountWindow(false);
  const positions = deferred<ThoughtDocument[]>();
  vi.mocked(listVaultDocuments).mockReturnValueOnce(positions.promise);
  await act(async () => { await window.current.createDraft(); });
  vi.mocked(listVaultDocuments).mockResolvedValue([{ ...existing, body: "远端最新正文" }, { ...draft(2), body: "新文档" }]);
  await act(async () => { await window.current.syncFromVault(); });
  expect(window.current.documents.find(doc => doc.id === existing.id)?.body).toBe("远端最新正文");
  await act(async () => { positions.resolve([{ ...existing, sequence: 2, treeRank: 2 }]); });
  expect(window.current.documents.find(doc => doc.id === existing.id)?.body).toBe("远端最新正文");
  expect(window.current.documents.find(doc => doc.id === draft(2).id)?.body).toBe("新文档");
});

it("does not erase a new document with a full snapshot requested before its creation", async () => {
  const existing = draft(1), created = { ...draft(2), temporaryDraft: true, draftVisible: false };
  vi.mocked(listVaultDocuments).mockResolvedValue([existing]);
  vi.mocked(createVaultDocument).mockResolvedValue(created);
  const window = await mountWindow(false);
  const oldRead = deferred<ThoughtDocument[]>();
  vi.mocked(listVaultDocuments).mockReturnValueOnce(oldRead.promise);
  let syncing!: Promise<void>;
  await act(async () => { syncing = window.current.syncFromVault(); });
  vi.mocked(listVaultDocuments).mockResolvedValue([existing, created]);
  await act(async () => { await window.current.createDraft(); });
  expect(window.current.documents.map(doc => doc.id)).toContain(created.id);
  await act(async () => { oldRead.resolve([existing]); await syncing; });
  expect(window.current.documents.map(doc => doc.id)).toContain(created.id);
  // A later authoritative deletion must still take effect.
  vi.mocked(listVaultDocuments).mockResolvedValue([existing]);
  await act(async () => { await window.current.syncFromVault(); });
  expect(window.current.documents.map(doc => doc.id)).not.toContain(created.id);
});

describe("targeted cross-window document synchronization", () => {
  function remoteChange(documentId: string, kind: "body" | "title" | "organization" = "body"): VaultChangePayload {
    return {
      libraryId: info.vaultId,
      sourceWindowUuid: "00000000-0000-4000-8000-000000000099",
      sourceWindowLabel: "workspace-remote",
      targetBindingGeneration: 1,
      sequence: 1,
      documentId,
      kind
    };
  }

  it("reads and merges only the changed document for body and title notifications", async () => {
    const first = { ...draft(1), body: "旧正文", draftVisible: true };
    const second = { ...draft(2), body: "其他正文", draftVisible: true };
    vi.mocked(listVaultDocuments).mockResolvedValue([first, second]);
    const window = await mountWindow(false);
    await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
    const fullReads = vi.mocked(listVaultDocuments).mock.calls.length;

    vi.mocked(getVaultDocument).mockResolvedValueOnce({ ...first, body: "远端新正文", updatedAt: 9 });
    await act(async () => { vaultChangeHandler?.(remoteChange(first.id)); });
    await vi.waitFor(() => expect(window.current.documents.find(item => item.id === first.id)?.body).toBe("远端新正文"));
    expect(window.current.documents.find(item => item.id === second.id)?.body).toBe("其他正文");
    expect(getVaultDocument).toHaveBeenCalledExactlyOnceWith(first.id);
    expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads);

    vi.mocked(getVaultDocument).mockResolvedValueOnce({ ...first, body: "远端新正文", title: "远端标题", updatedAt: 10 });
    await act(async () => { vaultChangeHandler?.(remoteChange(first.id, "title")); });
    await vi.waitFor(() => expect(window.current.documents.find(item => item.id === first.id)?.title).toBe("远端标题"));
    expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads);
  });

  it("falls back to an authoritative full snapshot if a targeted read is no longer valid", async () => {
    const first = { ...draft(1), body: "旧正文", draftVisible: true };
    vi.mocked(listVaultDocuments).mockResolvedValue([first]);
    const window = await mountWindow(false);
    await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
    const fullReads = vi.mocked(listVaultDocuments).mock.calls.length;
    vi.mocked(getVaultDocument).mockRejectedValueOnce(new Error("文档不在当前列表"));
    vi.mocked(listVaultDocuments).mockResolvedValue([]);

    await act(async () => { vaultChangeHandler?.(remoteChange(first.id)); });
    await vi.waitFor(() => expect(window.current.documents).toEqual([]));
    expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 1);
  });

  it("defers structural snapshots while minimized and takes one when shown again", async () => {
    const first = { ...draft(1), body: "旧正文", draftVisible: true };
    vi.mocked(listVaultDocuments).mockResolvedValue([first]);
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      const window = await mountWindow(false);
      await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
      const fullReads = vi.mocked(listVaultDocuments).mock.calls.length;
      visibility = "hidden";
      vi.mocked(listVaultDocuments).mockResolvedValue([]);
      await act(async () => {
        vaultChangeHandler?.(remoteChange(first.id, "organization"));
        vaultChangeHandler?.(remoteChange(first.id, "organization"));
      });
      expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads);
      // Body notifications still update the open document right away.
      vi.mocked(getVaultDocument).mockResolvedValueOnce({ ...first, body: "远端新正文", updatedAt: 9 });
      await act(async () => { vaultChangeHandler?.(remoteChange(first.id)); });
      await vi.waitFor(() => expect(window.current.documents[0]?.body).toBe("远端新正文"));
      expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads);
      visibility = "visible";
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      await vi.waitFor(() => expect(window.current.documents).toEqual([]));
      expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 1);
      await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
      expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 1);
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  });

  it("reads once when a restored window and a deferred organization report both ask for a snapshot", async () => {
    const first = { ...draft(1), draftVisible: true };
    vi.mocked(listVaultDocuments).mockResolvedValue([first]);
    let visibility: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
    try {
      const window = await mountWindow(false);
      await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
      const hold = async (askFirst: (mark: number) => Promise<void>, askSecond: (mark: number) => Promise<void>) => {
        visibility = "hidden";
        await act(async () => { vaultChangeHandler?.(remoteChange(first.id, "organization")); });
        // The organization report arrives while hidden and keeps this mark.
        const mark = window.current.fullSyncMark();
        const reads = vi.mocked(listVaultDocuments).mock.calls.length;
        let release!: () => void;
        vi.mocked(listVaultDocuments).mockImplementationOnce(() => new Promise(done => { release = () => done([first]); }));
        visibility = "visible";
        await act(async () => { await askFirst(mark); await askSecond(mark); });
        expect(listVaultDocuments).toHaveBeenCalledTimes(reads + 1);
        await act(async () => { release(); });
        await act(async () => { document.dispatchEvent(new Event("visibilitychange")); globalThis.dispatchEvent(new Event("focus")); });
        expect(listVaultDocuments).toHaveBeenCalledTimes(reads + 1);
      };
      const restore = async () => { globalThis.dispatchEvent(new Event("focus")); };
      const report = async (mark: number) => { void window.current.syncFromVaultSince(mark); };
      // Either listener may run first on restore.
      await hold(restore, report);
      await hold(report, restore);
    } finally {
      delete (document as { visibilityState?: unknown }).visibilityState;
    }
  });

  it("takes one snapshot when a restored window focuses, blurs and focuses again", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([{ ...draft(1), draftVisible: true }]);
    await mountWindow(false);
    await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
    const fullReads = vi.mocked(listVaultDocuments).mock.calls.length;
    let now = Date.now();
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      await act(async () => { globalThis.dispatchEvent(new Event("focus")); });
      await vi.waitFor(() => expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 1));
      now += FOCUS_SYNC_COALESCE_MS - 1;
      await act(async () => { globalThis.dispatchEvent(new Event("blur")); globalThis.dispatchEvent(new Event("focus")); });
      expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 1);
      now += 1;
      await act(async () => { globalThis.dispatchEvent(new Event("focus")); });
      await vi.waitFor(() => expect(listVaultDocuments).toHaveBeenCalledTimes(fullReads + 2));
    } finally { clock.mockRestore(); }
  });

  it("stops storage failure amplification, preserves dirty input and retries explicitly", async () => {
    const first = {...draft(1), body:"共同基线", draftVisible:true};
    vi.mocked(listVaultDocuments).mockResolvedValue([first]);
    const window = await mountWindow(false);
    await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
    const reads = vi.mocked(listVaultDocuments).mock.calls.length;
    vi.mocked(getVaultDocument).mockRejectedValueOnce(new Error("无法读取文档：locking protocol"));
    await act(async () => {
      window.current.updateBody(first.id,"本地尚未保存");
      vaultChangeHandler?.(remoteChange(first.id));
    });
    await vi.waitFor(() => expect(window.current.syncError).toContain("locking protocol"));
    expect(window.current.documents[0].body).toBe("本地尚未保存");
    await act(async () => {
      vaultChangeHandler?.(remoteChange(first.id));
      await window.current.syncFromVault();
    });
    expect(getVaultDocument).toHaveBeenCalledTimes(1);
    expect(listVaultDocuments).toHaveBeenCalledTimes(reads);
    const retry=deferred<ThoughtDocument[]>();
    vi.mocked(listVaultDocuments).mockReturnValueOnce(retry.promise);
    let recovery!:Promise<void>;
    await act(async()=> {recovery=window.current.retrySync(); expect(window.current.retrySync()).toBe(recovery);});
    // A new body notification during recovery is not lost.
    vi.mocked(getVaultDocument).mockResolvedValueOnce({...first, body:"另一窗口最新"});
    await act(async()=>{vaultChangeHandler?.(remoteChange(first.id));retry.resolve([first]);await recovery;});
    expect(listVaultDocuments).toHaveBeenCalledTimes(reads+1);
    expect(getVaultDocument).toHaveBeenCalledTimes(2);
    expect(window.current.syncError).toBeNull();
    expect(window.current.documents[0].body).toBe("本地尚未保存");
    expect(window.current.statuses[first.id].state).toBe("conflict");
  });

  it("automatically probes before catching up and never treats a read as a successful save", async () => {
    vi.useFakeTimers();
    const original = {...draft(1), body:"原正文", draftVisible:true};
    vi.mocked(listVaultDocuments).mockResolvedValue([original]);
    const window = await mountWindow(false);
    const reads = vi.mocked(listVaultDocuments).mock.calls.length;
    vi.mocked(getVaultDocument).mockRejectedValueOnce(new Error("locking protocol"));
    vi.mocked(saveVaultDocument).mockRejectedValue(new Error("保存失败"));
    await act(async()=> { window.current.updateBody(original.id,"待保存正文"); vaultChangeHandler?.(remoteChange(original.id)); });
    vi.mocked(probeVaultSync).mockResolvedValueOnce({ready:false,checkedAtMs:Date.now(),nextCheckMs:Date.now()+90_000,reason:"locking protocol"});
    await act(async()=> { await vi.advanceTimersByTimeAsync(30_000); });
    expect(probeVaultSync).toHaveBeenCalledTimes(1);
    expect(listVaultDocuments).toHaveBeenCalledTimes(reads);
    expect(window.current.syncError).toContain("locking protocol");
    expect(window.current.statuses[original.id].state).toBe("error");
    await act(async()=> { vaultChangeHandler?.(remoteChange(original.id)); await vi.advanceTimersByTimeAsync(60_000); });
    expect(probeVaultSync).toHaveBeenCalledTimes(2);
    expect(listVaultDocuments).toHaveBeenCalledTimes(reads+1);
    expect(window.current.syncError).toBeNull();
    expect(window.current.documents[0].body).toBe("待保存正文");
    expect(window.current.statuses[original.id].state).toBe("error");
    vi.mocked(saveVaultDocument).mockResolvedValue({id:original.id,updatedAt:2,contentHash:"saved"});
  });

  it("does not automatically retry conflicts/access errors and cancels recovery on unmount", async () => {
    vi.useFakeTimers();
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow(false);
    vi.mocked(getVaultDocument).mockRejectedValueOnce(new Error("数据库权限不足"));
    await act(async()=>vaultChangeHandler?.(remoteChange(draft(1).id)));
    await act(async()=>vi.advanceTimersByTimeAsync(300_000));
    expect(probeVaultSync).not.toHaveBeenCalled();
    vi.mocked(probeVaultSync).mockRejectedValueOnce(new Error("locking protocol"));
    await act(async()=>window.current.retrySync());
    const count=vi.mocked(probeVaultSync).mock.calls.length;
    await act(async()=>window.root.unmount()); roots.delete(window.root);
    await act(async()=>vi.advanceTimersByTimeAsync(300_000));
    expect(probeVaultSync).toHaveBeenCalledTimes(count);
  });

  it("keeps unsaved local text and reports a conflict when the targeted body changed remotely", async () => {
    const first = { ...draft(1), body: "共同基线", draftVisible: true };
    vi.mocked(listVaultDocuments).mockResolvedValue([first]);
    const window = await mountWindow(false);
    await vi.waitFor(() => expect(vaultChangeHandler).not.toBeNull());
    vi.mocked(getVaultDocument).mockResolvedValueOnce({ ...first, body: "另一窗口正文", updatedAt: 9 });

    await act(async () => {
      window.current.updateBody(first.id, "尚未保存的本地正文");
      vaultChangeHandler?.(remoteChange(first.id));
    });
    await vi.waitFor(() => expect(window.current.statuses[first.id]?.state).toBe("conflict"));
    expect(window.current.documents[0].body).toBe("尚未保存的本地正文");
  });
});

describe("the shared authoritative manual title path", () => {
  it("refreshes authoritative aggregate counts in the deleting window and another live window", async () => {
    const initial = { ...draft(1), body: "正文" };
    vi.mocked(listVaultDocuments).mockResolvedValue([initial]);
    const a = await mountWindow(false);
    const b = await mountWindow(false);
    const snapshot = await getVaultAggregateSnapshot();
    const empty = { ...snapshot, folders: [{
      id: "aggregate-1", parentId: null, name: "集合", sortMode: "manual" as const,
      treeRank: 0, directDocumentCount: 0, createdAt: 0, updatedAt: 0
    }] };
    vi.mocked(getVaultAggregateSnapshot).mockResolvedValueOnce(empty).mockResolvedValueOnce(empty);
    vi.mocked(listVaultDocuments).mockResolvedValue([]);
    vi.mocked(trashVaultDocument).mockResolvedValueOnce({ ...initial, status: "trashed" });
    await act(async () => {
      expect((await a.current.trashDocument(initial.id)).trashed).toBe(true);
      await b.current.syncFromVault();
    });
    for (const window of [a, b]) {
      expect(window.current.documents).toEqual([]);
      expect(window.current.aggregateSnapshot?.folders[0].directDocumentCount).toBe(0);
    }
  });

  it("waits for dirty body persistence, applies the manual lock, and broadcasts a title-only change", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const bodySave = deferred<{ id: string; updatedAt: number; contentHash: string }>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(bodySave.promise);
    vi.mocked(applyVaultManualTitle).mockResolvedValueOnce({
      ...draft(1), title: "一图流人工标题", titleOrigin: "manual", titleLocked: true, body: "未保存正文", updatedAt: 3
    });
    const window = await mountWindow();
    let pending!: ReturnType<typeof window.current.applyManualTitle>;
    await act(async () => {
      window.current.updateBody(draft(1).id, "未保存正文");
      pending = window.current.applyManualTitle(draft(1).id, "一图流人工标题");
    });
    expect(applyVaultManualTitle).not.toHaveBeenCalled();
    await act(async () => {
      bodySave.resolve({ id: draft(1).id, updatedAt: 2, contentHash: "saved" });
      await pending;
    });
    expect(applyVaultManualTitle).toHaveBeenCalledExactlyOnceWith(draft(1).id, "一图流人工标题");
    expect(window.current.documents[0]).toMatchObject({ title: "一图流人工标题", titleOrigin: "manual", titleLocked: true, body: "未保存正文" });
    expect(broadcastVaultChange).toHaveBeenLastCalledWith(draft(1).id, "title");
  });

  it("does not apply or broadcast a title if the existing body-save guard rejects it", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow();
    vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("正文保存失败"));
    await act(async () => {
      window.current.updateBody(draft(1).id, "不能丢失的正文");
      expect(await window.current.applyManualTitle(draft(1).id, "不能先改名")).toBeNull();
    });
    expect(applyVaultManualTitle).not.toHaveBeenCalled();
    expect(broadcastVaultChange).not.toHaveBeenCalledWith(draft(1).id, "title");
    expect(window.current.documents[0]).toMatchObject({ title: "无标题 1", body: "不能丢失的正文" });
  });
});

describe("body conflict resolution with late responses", () => {
  it("keeps a newer input display time through a late receipt without changing the authoritative timestamp early", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([{ ...draft(1), updatedAt: 1 }]);
    const window = await mountWindow(false);
    const first = deferred<Awaited<ReturnType<typeof saveVaultDocument>>>();
    const second = deferred<Awaited<ReturnType<typeof saveVaultDocument>>>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    let saving!: Promise<boolean>;
    await act(async () => { window.current.updateBody(draft(1).id, "第一次输入"); saving = window.current.flushAll(); });
    expect(window.current.documents[0].updatedAt).toBe(1);
    await act(async () => { window.current.updateBody(draft(1).id, "第二次输入"); });
    const inputTime = window.current.documents[0].displayModifiedAt;
    await act(async () => { first.resolve({ id: draft(1).id, updatedAt: 2, contentHash: "first" }); });
    expect(window.current.documents[0]).toMatchObject({ body: "第二次输入", updatedAt: 2, displayModifiedAt: inputTime, updatedLabel: "刚刚" });
    await act(async () => { second.resolve({ id: draft(1).id, updatedAt: 3, contentHash: "second" }); expect(await saving).toBe(true); });
    expect(window.current.documents[0].updatedAt).toBe(3);
    expect(window.current.documents[0].displayModifiedAt).toBeUndefined();
  });

  it("persists text typed during an explicit overwrite before reporting safe close", async () => {
    const initial = { ...draft(1), body: "原正文" };
    vi.mocked(listVaultDocuments).mockResolvedValue([initial]);
    const window = await mountWindow(false);
    vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("BODY_CONFLICT:其他窗口已修改"));
    await act(async () => {
      window.current.updateBody(initial.id, "本窗口版本");
      expect(await window.current.flushAll()).toBe(false);
    });
    const overwrite = deferred<{ id: string; updatedAt: number; contentHash: string }>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(overwrite.promise);
    let resolving!: Promise<boolean>;
    await act(async () => { resolving = window.current.resolveBodyConflict(initial.id, "overwrite"); });
    await act(async () => { window.current.updateBody(initial.id, "本窗口版本，加上等待时输入"); });
    await act(async () => {
      overwrite.resolve({ id: initial.id, updatedAt: 3, contentHash: "overwrite" });
      expect(await resolving).toBe(true);
      expect(await window.current.prepareForWindowClose()).toBe(true);
    });
    expect(saveVaultDocument).toHaveBeenLastCalledWith(initial.id, "本窗口版本，加上等待时输入", "本窗口版本");
    expect(window.current.documents[0].body).toBe("本窗口版本，加上等待时输入");
  });

  it("keeps newer local input when the chosen external version arrives late", async () => {
    const initial = { ...draft(1), body: "原正文" };
    vi.mocked(listVaultDocuments).mockResolvedValue([initial]);
    const window = await mountWindow(false);
    vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("BODY_CONFLICT:其他窗口已修改"));
    await act(async () => {
      window.current.updateBody(initial.id, "选择前的本地正文");
      expect(await window.current.flushAll()).toBe(false);
    });
    const reading = deferred<ThoughtDocument[]>();
    vi.mocked(listVaultDocuments).mockReturnValueOnce(reading.promise);
    let resolving!: Promise<boolean>;
    await act(async () => { resolving = window.current.resolveBodyConflict(initial.id, "reload"); });
    await act(async () => { window.current.updateBody(initial.id, "读取期间新写的正文"); });
    await act(async () => {
      reading.resolve([{ ...initial, body: "其他窗口正文" }]);
      expect(await resolving).toBe(false);
    });
    expect(window.current.documents[0].body).toBe("读取期间新写的正文");
    expect(window.current.statuses[initial.id].state).toBe("conflict");
  });

  it("waits for an in-flight conflict overwrite before closing and does not start a competing save", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow(false);
    const overwrite = deferred<{ id: string; updatedAt: number; contentHash: string }>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(overwrite.promise);
    let resolving!: Promise<boolean>;
    let closing!: Promise<boolean>;
    let closed = false;
    await act(async () => {
      window.current.updateBody(draft(1).id, "本窗口版本");
      resolving = window.current.resolveBodyConflict(draft(1).id, "overwrite");
    });
    await act(async () => {
      window.current.updateBody(draft(1).id, "关闭前的新文字");
      closing = window.current.prepareForWindowClose().then((value) => { closed = true; return value; });
    });
    expect(closed).toBe(false);
    expect(saveVaultDocument).toHaveBeenCalledTimes(1);
    await act(async () => {
      overwrite.resolve({ id: draft(1).id, updatedAt: 3, contentHash: "overwrite" });
      expect(await resolving).toBe(true);
      expect(await closing).toBe(true);
    });
    expect(saveVaultDocument).toHaveBeenLastCalledWith(draft(1).id, "关闭前的新文字", "本窗口版本");
  });

  it("retains new input and refuses safe close if the follow-up checked save fails", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow(false);
    const overwrite = deferred<{ id: string; updatedAt: number; contentHash: string }>();
    vi.mocked(saveVaultDocument).mockReturnValueOnce(overwrite.promise)
      .mockRejectedValue(new Error("BODY_CONFLICT:另一窗口再次修改"));
    let resolving!: Promise<boolean>;
    await act(async () => {
      window.current.updateBody(draft(1).id, "选择覆盖的文字");
      resolving = window.current.resolveBodyConflict(draft(1).id, "overwrite");
    });
    await act(async () => { window.current.updateBody(draft(1).id, "必须保留的新文字"); });
    await act(async () => {
      overwrite.resolve({ id: draft(1).id, updatedAt: 3, contentHash: "overwrite" });
      expect(await resolving).toBe(false);
      expect(await window.current.prepareForWindowClose()).toBe(false);
    });
    expect(saveVaultDocument).toHaveBeenLastCalledWith(draft(1).id, "必须保留的新文字", "选择覆盖的文字");
    expect(window.current.documents[0].body).toBe("必须保留的新文字");
    expect(window.current.statuses[draft(1).id].state).toBe("conflict");
  });

  it("adopts the external version when no newer input was made", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow(false);
    vi.mocked(listVaultDocuments).mockResolvedValue([{ ...draft(1), body: "选定的外部版本" }]);
    await act(async () => {
      window.current.updateBody(draft(1).id, "放弃的本地版本");
      expect(await window.current.resolveBodyConflict(draft(1).id, "reload")).toBe(true);
      expect(await window.current.prepareForWindowClose()).toBe(true);
    });
    expect(window.current.documents[0].body).toBe("选定的外部版本");
    expect(saveVaultDocument).not.toHaveBeenCalled();
  });

  it("broadcasts an explicit overwrite even when the chosen text equals the old local baseline", async () => {
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    const window = await mountWindow(false);
    await act(async () => {
      expect(await window.current.resolveBodyConflict(draft(1).id, "overwrite")).toBe(true);
    });
    expect(saveVaultDocument).toHaveBeenCalledExactlyOnceWith(draft(1).id, "", "", true);
    expect(broadcastVaultChange).toHaveBeenCalledWith(draft(1).id, "body");
  });
});

describe("stable blank ideas and the existing safe-close lifecycle", () => {
  it("publishes the persisted number before editing and never derives the title from the first character", async () => {
    const window = await mountWindow();
    expect(createVaultDocument).not.toHaveBeenCalled();
    let id!: string;
    await act(async () => { id = await window.current.createDraft(); });
    expect(createVaultDocument).toHaveBeenCalledExactlyOnceWith("", "inbox");
    expect(window.container.textContent).toBe("无标题 1");
    expect(window.current.documents[0].body).toBe("");
    await act(async () => {
      window.current.updateBody(id, "首");
      expect(await window.current.flushAll()).toBe(true);
    });
    expect(saveVaultDocument).toHaveBeenCalledWith(id, "首", "");
    expect(window.current.documents[0].title).toBe("无标题 1");
    expect(window.remap).not.toHaveBeenCalled();
    expect(createVaultDocument).toHaveBeenCalledTimes(1);
  });

  it("waits for creation before the window can stage its successful-close decision", async () => {
    const creation = deferred<ThoughtDocument>();
    vi.mocked(createVaultDocument).mockReturnValueOnce(creation.promise);
    const window = await mountWindow();
    let pending!: Promise<string>;
    let closing!: Promise<boolean>;
    let finished = false;
    await act(async () => {
      pending = window.current.createDraft();
      closing = window.current.prepareForWindowClose().then((value) => { finished = true; return value; });
    });
    expect(window.current.documents).toEqual([]);
    expect(finished).toBe(false);
    await act(async () => { creation.resolve(draft(1)); await pending; expect(await closing).toBe(true); });
    expect(window.current.documents).toHaveLength(1);
  });

  it("clearing, blur and close preparation save without deleting locally", async () => {
    const window = await mountWindow();
    let id!: string;
    await act(async () => { id = await window.current.createDraft(); });
    await act(async () => { window.current.updateBody(id, "正文"); await window.current.flushAll(); });
    await act(async () => {
      window.current.updateBody(id, " \n");
      globalThis.window.dispatchEvent(new Event("blur"));
      expect(await window.current.prepareForWindowTransition()).toBe(true);
    });
    expect(window.current.documents).toHaveLength(1);
    await act(async () => { expect(await window.current.prepareForWindowClose()).toBe(true); });
    expect(saveVaultDocument).toHaveBeenLastCalledWith(id, " \n", "正文");
    expect(window.current.documents).toHaveLength(1);
  });

  it("keeps cleared drafts when the preference is disabled", async () => {
    const window = await mountWindow(false);
    await act(async () => { await window.current.createDraft(); });
    await act(async () => { expect(await window.current.prepareForWindowClose()).toBe(true); });
    expect(window.current.documents).toHaveLength(1);
  });

  it("blocks close preparation on save failure and permits it only after recovery", async () => {
    const window = await mountWindow();
    let id!: string;
    await act(async () => { id = await window.current.createDraft(); });
    vi.mocked(saveVaultDocument).mockRejectedValueOnce(new Error("磁盘不可写"));
    await act(async () => {
      window.current.updateBody(id, " ");
      expect(await window.current.prepareForWindowClose()).toBe(false);
    });
    await act(async () => { expect(await window.current.prepareForWindowClose()).toBe(true); });
    expect(window.current.documents).toHaveLength(1);
  });

  it("keeps two creation results when replies arrive out of order", async () => {
    const one = deferred<ThoughtDocument>();
    const two = deferred<ThoughtDocument>();
    vi.mocked(createVaultDocument).mockReturnValueOnce(one.promise).mockReturnValueOnce(two.promise);
    const window = await mountWindow();
    const first = window.current.createDraft("folder-one");
    const second = window.current.createDraft("folder-two");
    expect(vi.mocked(createVaultDocument).mock.calls).toEqual([["", "folder-one"], ["", "folder-two"]]);
    await act(async () => { two.resolve({ ...draft(2), folderId: "folder-two" }); expect(await second).toBe(draft(2).id); });
    await act(async () => { one.resolve({ ...draft(1), folderId: "folder-one" }); expect(await first).toBe(draft(1).id); });
    expect(window.current.documents.map((item) => item.title).sort()).toEqual(["无标题 1", "无标题 2"]);
    expect(window.current.documents.find(item => item.id === draft(1).id)?.folderId).toBe("folder-one");
    expect(window.current.documents.find(item => item.id === draft(2).id)?.folderId).toBe("folder-two");
  });

  it("does not publish a phantom draft on creation failure or create duplicates on StrictMode remount", async () => {
    const window = await mountWindow();
    vi.mocked(createVaultDocument).mockRejectedValueOnce(new Error("事务失败"));
    await act(async () => { await expect(window.current.createDraft()).rejects.toThrow("事务失败"); });
    expect(window.current.documents).toEqual([]);
    await act(async () => { await window.current.createDraft(); });
    vi.mocked(listVaultDocuments).mockResolvedValue([draft(1)]);
    await act(async () => window.root.unmount());
    roots.delete(window.root);
    const restarted = await mountWindow();
    expect(restarted.current.documents.map((item) => item.title)).toEqual(["无标题 1"]);
    expect(createVaultDocument).toHaveBeenCalledTimes(2);
  });
});
