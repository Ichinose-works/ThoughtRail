import { describe, expect, it } from "vitest";
import { drainDirtySaves, KeyedTaskCoordinator } from "./saveCoordinator";

describe("serialized autosave", () => {
  it("coalesces concurrent flushes for the same document", async () => {
    const coordinator = new KeyedTaskCoordinator<boolean>();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let runs = 0;
    const task = async () => {
      runs += 1;
      await gate;
      return true;
    };
    const first = coordinator.run("document", task);
    const second = coordinator.run("document", task);
    expect(runs).toBe(1);
    release();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  });

  it("drains text typed while an earlier save is in flight", async () => {
    let version = 1;
    let persistedVersion = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const savedVersions: number[] = [];

    const result = drainDirtySaves(
      () => version !== persistedVersion,
      async () => {
        const savingVersion = version;
        if (savedVersions.length === 0) await firstGate;
        savedVersions.push(savingVersion);
        persistedVersion = savingVersion;
        return true;
      }
    );
    version = 2;
    releaseFirst();

    await expect(result).resolves.toBe(true);
    expect(savedVersions).toEqual([1, 2]);
  });

  it("stops after a failed write and leaves the dirty state for retry", async () => {
    let attempts = 0;
    await expect(drainDirtySaves(
      () => true,
      async () => {
        attempts += 1;
        return false;
      }
    )).resolves.toBe(false);
    expect(attempts).toBe(1);
  });
});
