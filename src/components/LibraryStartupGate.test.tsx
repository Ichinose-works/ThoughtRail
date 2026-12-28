// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LibraryStartupGate } from "./LibraryStartupGate";
import { inspectLibraryPath, openLibraryInWindow, pickLibraryDirectory, type KnownLibraryView } from "../services/libraries";
vi.mock("../services/libraries", async importOriginal => ({ ...await importOriginal<object>(), inspectLibraryPath: vi.fn(), openLibraryInWindow: vi.fn(), pickLibraryDirectory: vi.fn() }));
import { bootstrapLibraryForWindowOnce, type LibraryBootstrapResult } from "../services/libraryBootstrap";
vi.mock('../services/libraryBootstrap', async importOriginal => ({ ...await importOriginal<object>(), bootstrapLibraryForWindowOnce: vi.fn() }));

it.each(["available", "identityMismatch", "invalid", "cancel"] as const)("relocation preserves the original identity and never opens a rejected selection (%s)", async status => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(openLibraryInWindow).mockClear(); vi.mocked(inspectLibraryPath).mockClear();
  const library: KnownLibraryView = { libraryId: "00000000-0000-4000-8000-000000000901", name: "已移动样本", path: "C:\\old.idea-vault", lastOpenedAt: 1, status: "missing", error: "路径失效" };
  vi.mocked(bootstrapLibraryForWindowOnce).mockResolvedValue({ kind: "selection", error: "路径失效", windowAlreadyBound: false,
    startupState: { source: "recent", status: "missing", requestedLibraryId: library.libraryId, requestedPath: library.path, candidate: library, knownLibraries: [library] } });
  vi.mocked(pickLibraryDirectory).mockResolvedValue(status === "cancel" ? null : "C:\\new.idea-vault");
  vi.mocked(inspectLibraryPath).mockResolvedValue({ ...library, path: "C:\\new.idea-vault", status: status === "cancel" ? "missing" : status, error: status === "available" ? null : "所选目录无效" });
  vi.mocked(openLibraryInWindow).mockResolvedValue({ context: {} } as never);
  const host = document.createElement("div"); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<StrictMode><LibraryStartupGate windowLabel="relocation">{() => <div>正确库已打开</div>}</LibraryStartupGate></StrictMode>));
    const button = [...host.querySelectorAll("button")].find(button => button.textContent?.includes("重新定位"))!;
    expect(button).toBeDefined(); await act(async () => button.click());
    if (status === "cancel") expect(inspectLibraryPath).not.toHaveBeenCalled();
    else expect(inspectLibraryPath).toHaveBeenCalledExactlyOnceWith("C:\\new.idea-vault", library.libraryId, true);
    if (status === "available") {
      expect(openLibraryInWindow).toHaveBeenCalledExactlyOnceWith("C:\\new.idea-vault", library.libraryId, true);
      expect(host.textContent).toContain("正确库已打开");
    } else { expect(openLibraryInWindow).not.toHaveBeenCalled(); expect(host.textContent).toContain("重新定位"); }
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it.each([false, true])("shows only loading until binding settles, preserving real errors (failure=%s)", async failure => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let resolve!: (result: LibraryBootstrapResult) => void;
  vi.mocked(bootstrapLibraryForWindowOnce).mockReturnValue(new Promise(done => { resolve = done; }));
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => root.render(<StrictMode><LibraryStartupGate windowLabel="test">{() => <div>目标文档已准备</div>}</LibraryStartupGate></StrictMode>));
    expect(host.textContent).toContain('正在打开…');
    expect(host.textContent).not.toContain('选择想法库');
    expect(host.textContent).not.toContain('正在恢复想法库');
    await act(async () => resolve(failure ? { kind: 'selection', startupState: null, error: '迁移失败样本', windowAlreadyBound: true }
      : { kind: 'ready', receipt: {} as never }));
    expect(host.textContent).not.toContain('正在打开…');
    expect(host.textContent).toContain(failure ? '迁移失败样本' : '目标文档已准备');
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
