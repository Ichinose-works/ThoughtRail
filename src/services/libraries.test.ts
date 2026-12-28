import { beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock }));

import {
  createLibraryInWindow,
  inspectLibraryPath, openLibraryInWindow, switchLibraryInWindow, canRelocateLibrary,
  inspectLibraryCreationPath,
  isLibraryReadyToOpen,
  normalizeLibraryName,
  type KnownLibraryStatus,
  type KnownLibraryView
} from "./libraries";

beforeEach(() => {
  invokeMock.mockReset();
});

function library(status: KnownLibraryStatus): KnownLibraryView {
  return {
    libraryId: "018f0000-0000-7000-8000-000000000101",
    name: "测试库",
    path: "C:\\测试库.idea-vault",
    lastOpenedAt: 1,
    status,
    error: null
  };
}

describe("known library availability", () => {
  it("offers relocation only with a known identity at a missing location", () => {
    expect(canRelocateLibrary(library("missing"))).toBe(true);
    expect(canRelocateLibrary({ ...library("missing"), libraryId: null })).toBe(false);
    expect(canRelocateLibrary(library("available"))).toBe(false);
  });
  it("carries the original UUID and explicit relocation checks through inspection and either open path", async () => {
    const target = library("available"); invokeMock.mockResolvedValue(target);
    await inspectLibraryPath(target.path, target.libraryId, true);
    await openLibraryInWindow(target.path, target.libraryId, true);
    await switchLibraryInWindow(target.path, target.libraryId, true);
    for (const [command, args] of invokeMock.mock.calls) {
      expect(["inspect_library_path", "open_library_in_window", "switch_library_in_window"]).toContain(command);
      expect(args.input).toEqual({ path: target.path, expectedLibraryId: target.libraryId, relocating: true });
    }
  });
  it.each(["available", "upgradeRequired"] satisfies KnownLibraryStatus[])(
    "allows the explicitly validated %s state",
    (status) => {
      expect(isLibraryReadyToOpen(library(status))).toBe(true);
    }
  );

  it.each([
    "missing",
    "invalid",
    "identityMismatch",
    "notFound",
    "defaultCompatibility"
  ] satisfies KnownLibraryStatus[])("keeps the recovery state %s closed", (status) => {
    expect(isLibraryReadyToOpen(library(status))).toBe(false);
  });
});

describe("library name validation", () => {
  it("trims a valid name and preserves Unicode characters", () => {
    expect(normalizeLibraryName("  物語アイデア库  ")).toEqual({
      name: "物語アイデア库",
      error: null
    });
  });

  it("rejects empty, control-character and overlong names", () => {
    expect(normalizeLibraryName("   ").error).toContain("不能为空");
    expect(normalizeLibraryName("故事\u0007库").error).toContain("控制字符");
    expect(normalizeLibraryName("库".repeat(81)).error).toContain("80");
  });
});

describe("runtime library creation service", () => {
  it("uses the same creation command as startup after read-only target inspection", async () => {
    const target = {
      path: "C:\\ThoughtRail\\第二库.idea-vault",
      suggestedName: "第二库",
      status: "empty" as const,
      existingLibrary: null,
      error: null
    };
    invokeMock.mockResolvedValueOnce(target).mockResolvedValueOnce({ created: true });

    await expect(inspectLibraryCreationPath(target.path)).resolves.toEqual(target);
    await createLibraryInWindow(target.path, target.suggestedName);

    expect(invokeMock).toHaveBeenNthCalledWith(1, "inspect_library_creation_path", { diagnostic: { requestId: expect.any(String), sentAtMs: expect.any(Number) },
      input: { path: target.path }
    }, undefined);
    expect(invokeMock).toHaveBeenNthCalledWith(2, "create_library_in_window", {
      input: { path: target.path, name: target.suggestedName }
    });
  });
});
