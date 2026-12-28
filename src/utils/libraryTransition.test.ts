import { describe, expect, it, vi } from "vitest";
import type { LibraryOpenReceipt } from "../services/libraries";
import type { VaultInfo } from "../types";
import type { WindowLibraryContext } from "../services/windowing";
import {
  libraryTransitionChangedBinding,
  runSafeLibraryTransition,
  type LibraryTransitionDependencies
} from "./libraryTransition";

const vault: VaultInfo = {
  path: "C:\\libraries\\target.idea-vault",
  manifestVersion: 2,
  schemaVersion: 21,
  vaultId: "018f0000-0000-7000-8000-000000000301",
  name: "目标库",
  documentCount: 3
};
const context: WindowLibraryContext = {
  windowId: "018f0000-0000-7000-8000-000000000302",
  libraryId: vault.vaultId,
  libraryName: vault.name,
  libraryPath: vault.path,
  bindingGeneration: 8
};
const receipt: LibraryOpenReceipt = { vault, context, created: false };

function dependencies(overrides: Partial<LibraryTransitionDependencies> = {}) {
  return {
    prepareQueue: vi.fn().mockResolvedValue(true),
    resumeQueue: vi.fn(),
    prepareLocalAi: vi.fn().mockResolvedValue(true),
    resumeLocalAi: vi.fn(),
    flushVault: vi.fn().mockResolvedValue(true),
    switchLibrary: vi.fn().mockResolvedValue(receipt),
    ...overrides
  } satisfies LibraryTransitionDependencies;
}

describe("safe library transition coordinator", () => {
  it("does not remount the full app for an idempotent current-library result", () => {
    expect(libraryTransitionChangedBinding(context, receipt)).toBe(false);
  });

  it("requires a full app remount when the binding generation changes", () => {
    expect(libraryTransitionChangedBinding(
      context,
      {
        ...receipt,
        context: { ...context, bindingGeneration: context.bindingGeneration + 1 }
      }
    )).toBe(true);
  });

  it("orders queue, active AI, vault flush and the atomic backend switch", async () => {
    const order: string[] = [];
    const deps = dependencies({
      prepareQueue: vi.fn(async () => { order.push("queue"); return true; }),
      prepareLocalAi: vi.fn(async () => { order.push("localAi"); return true; }),
      flushVault: vi.fn(async () => { order.push("vault"); return true; }),
      switchLibrary: vi.fn(async () => { order.push("switch"); return receipt; })
    });

    await expect(runSafeLibraryTransition(deps)).resolves.toEqual({ ok: true, receipt });
    expect(order).toEqual(["queue", "localAi", "vault", "switch"]);
    expect(deps.resumeQueue).not.toHaveBeenCalled();
    expect(deps.resumeLocalAi).not.toHaveBeenCalled();
  });

  it("never calls the backend switch when saving the old library fails", async () => {
    const deps = dependencies({ flushVault: vi.fn().mockResolvedValue(false) });

    await expect(runSafeLibraryTransition(deps)).resolves.toMatchObject({
      ok: false,
      stage: "vault"
    });
    expect(deps.switchLibrary).not.toHaveBeenCalled();
    expect(deps.resumeLocalAi).toHaveBeenCalledOnce();
    expect(deps.resumeQueue).toHaveBeenCalledOnce();
  });

  it("restores both runners when the atomic backend switch is rejected", async () => {
    const deps = dependencies({
      switchLibrary: vi.fn().mockRejectedValue("目标库身份冲突")
    });

    await expect(runSafeLibraryTransition(deps)).resolves.toEqual({
      ok: false,
      stage: "switch",
      error: "目标库身份冲突"
    });
    expect(deps.resumeLocalAi).toHaveBeenCalledOnce();
    expect(deps.resumeQueue).toHaveBeenCalledOnce();
  });

  it("resumes the queue even when its own stop verification fails", async () => {
    const deps = dependencies({ prepareQueue: vi.fn().mockResolvedValue(false) });

    await expect(runSafeLibraryTransition(deps)).resolves.toMatchObject({
      ok: false,
      stage: "queue"
    });
    expect(deps.prepareLocalAi).not.toHaveBeenCalled();
    expect(deps.resumeQueue).toHaveBeenCalledOnce();
  });
});
