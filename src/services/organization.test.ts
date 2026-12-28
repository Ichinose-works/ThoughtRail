import { describe, expect, it, vi } from "vitest";
import { listen } from "@tauri-apps/api/event";
import { ORGANIZATION_STATUS_EVENT, listenOrganizationStatus } from "./organization";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ label: "library-window-2" }) }));
vi.mock("./diagnostics", () => ({ measuredInvoke: vi.fn() }));

describe("organization status events", () => {
  it("listen only to events addressed to this window, not every window's copy", async () => {
    const handler = vi.fn();
    await listenOrganizationStatus(handler);
    // Without a target, Tauri delivers every window's copy to every listener.
    expect(listen).toHaveBeenCalledWith(ORGANIZATION_STATUS_EVENT, expect.any(Function),
      { target: { kind: "WebviewWindow", label: "library-window-2" } });
    const deliver = (vi.mocked(listen).mock.calls[0] as unknown as [string, (event: { payload: unknown }) => void])[1];
    deliver({ payload: { libraryId: "a", status: { foldersFirst: true, generation: 2 } } });
    expect(handler).toHaveBeenCalledWith({ libraryId: "a", status: { foldersFirst: true, generation: 2 } });
  });
});
