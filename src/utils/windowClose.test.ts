import { describe, expect, it, vi } from "vitest";
import { claimProtectedWindowClose, createDeferredCleanup } from "./windowClose";

describe("protected window close", () => {
  it("prevents every repeated close while allowing only the first flush", () => {
    const event = { preventDefault: vi.fn() };
    const state = { closing: false };

    expect(claimProtectedWindowClose(event, state)).toBe(true);
    expect(claimProtectedWindowClose(event, state)).toBe(false);
    expect(event.preventDefault).toHaveBeenCalledTimes(2);
  });

  it("immediately disposes a listener that resolves after effect cleanup", () => {
    const deferred = createDeferredCleanup();
    const cleanup = vi.fn();
    deferred.dispose();
    deferred.assign(cleanup);
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
