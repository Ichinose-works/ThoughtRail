import { describe, expect, it, vi } from "vitest";
import type { VaultInfo } from "../types";
import type { LibraryOpenReceipt, LibraryStartupState } from "./libraries";
import {
  bootstrapLibraryForWindow,
  bootstrapLibraryForWindowOnce,
  rememberReadyLibraryForWindow,
  rememberRenamedLibraryForWindow,
  type LibraryBootstrapDependencies
} from "./libraryBootstrap";
import type { WindowLibraryContext } from "./windowing";

const vault: VaultInfo = {
  path: "C:\\libraries\\writer.idea-vault",
  manifestVersion: 1,
  schemaVersion: 9,
  vaultId: "018f0000-0000-7000-8000-000000000201",
  name: "写作库",
  documentCount: 12
};

const context: WindowLibraryContext = {
  windowId: "018f0000-0000-7000-8000-000000000202",
  libraryId: vault.vaultId,
  libraryName: vault.name,
  libraryPath: vault.path,
  bindingGeneration: 2
};

const receipt: LibraryOpenReceipt = { vault, context, created: false };

function startupState(status: LibraryStartupState["status"]): LibraryStartupState {
  return {
    source: status === "defaultCompatibility" ? "defaultCompatibility" : "recent",
    status,
    requestedLibraryId: null,
    requestedPath: null,
    candidate: {
      libraryId: status === "defaultCompatibility" ? null : vault.vaultId,
      name: vault.name,
      path: vault.path,
      lastOpenedAt: 10,
      status,
      error: status === "missing" ? "想法库路径不存在" : null
    },
    knownLibraries: []
  };
}

function dependencies(overrides: Partial<LibraryBootstrapDependencies> = {}) {
  return {
    getWindowContext: vi.fn().mockRejectedValue("当前窗口尚未绑定想法库"),
    resumeBound: vi.fn().mockResolvedValue(receipt),
    getStartupState: vi.fn().mockResolvedValue(startupState("available")),
    initializeDefault: vi.fn().mockResolvedValue(vault),
    openLibrary: vi.fn().mockResolvedValue(receipt),
    ...overrides
  } satisfies LibraryBootstrapDependencies;
}

describe("library startup bootstrap", () => {
  it("resumes an inherited complete window without consulting the global startup choice", async () => {
    const deps = dependencies({ getWindowContext: vi.fn().mockResolvedValue(context) });

    await expect(bootstrapLibraryForWindow(deps)).resolves.toEqual({ kind: "ready", receipt });
    expect(deps.resumeBound).toHaveBeenCalledOnce();
    expect(deps.getStartupState).not.toHaveBeenCalled();
    expect(deps.openLibrary).not.toHaveBeenCalled();
  });

  it("opens an available recent library through the validated binding transaction", async () => {
    const deps = dependencies();

    await expect(bootstrapLibraryForWindow(deps)).resolves.toEqual({ kind: "ready", receipt });
    expect(deps.openLibrary).toHaveBeenCalledWith(vault.path, vault.vaultId);
    expect(deps.initializeDefault).not.toHaveBeenCalled();
  });

  it("keeps a missing recent library unbound and exposes recovery instead of creating over it", async () => {
    const state = startupState("missing");
    const deps = dependencies({ getStartupState: vi.fn().mockResolvedValue(state) });

    await expect(bootstrapLibraryForWindow(deps)).resolves.toEqual({
      kind: "selection",
      startupState: state,
      error: "想法库路径不存在",
      windowAlreadyBound: false
    });
    expect(deps.openLibrary).not.toHaveBeenCalled();
    expect(deps.initializeDefault).not.toHaveBeenCalled();
  });

  it("uses legacy default creation only when no library record exists yet", async () => {
    const deps = dependencies({
      getStartupState: vi.fn().mockResolvedValue(startupState("defaultCompatibility")),
      getWindowContext: vi
        .fn()
        .mockRejectedValueOnce("当前窗口尚未绑定想法库")
        .mockResolvedValueOnce(context)
    });

    await expect(bootstrapLibraryForWindow(deps)).resolves.toEqual({ kind: "ready", receipt });
    expect(deps.initializeDefault).toHaveBeenCalledOnce();
    expect(deps.openLibrary).not.toHaveBeenCalled();
  });

  it("surfaces a corrupt catalog while retaining explicit folder recovery", async () => {
    const deps = dependencies({
      getStartupState: vi.fn().mockRejectedValue("最近想法库记录损坏")
    });

    const result = await bootstrapLibraryForWindow(deps);
    expect(result.kind).toBe("selection");
    if (result.kind === "selection") {
      expect(result.startupState).toBeNull();
      expect(result.windowAlreadyBound).toBe(false);
      expect(result.error).toContain("最近想法库记录损坏");
    }
  });

  it("keeps the StrictMode startup cache aligned with a runtime library rename", async () => {
    const windowLabel = "rename-cache-window";
    rememberReadyLibraryForWindow(windowLabel, receipt);
    const renamedContext = { ...context, libraryName: "改名后的库" };

    rememberRenamedLibraryForWindow(windowLabel, renamedContext);

    await expect(bootstrapLibraryForWindowOnce(windowLabel)).resolves.toEqual({
      kind: "ready",
      receipt: {
        ...receipt,
        vault: { ...vault, name: "改名后的库" },
        context: renamedContext
      }
    });
  });
});
