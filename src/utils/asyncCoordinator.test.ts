import { describe, expect, it } from "vitest";
import { TrailingTaskCoordinator } from "./asyncCoordinator";

describe("TrailingTaskCoordinator", () => {
  it("runs once more when a request arrives during an active read", async () => {
    const coordinator = new TrailingTaskCoordinator();
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let runs = 0;
    const task = async () => {
      runs += 1;
      if (runs === 1) await firstGate;
    };

    const first = coordinator.request(task);
    const second = coordinator.request(task);
    expect(runs).toBe(1);
    releaseFirst();
    await Promise.all([first, second]);

    expect(runs).toBe(2);
  });
});
