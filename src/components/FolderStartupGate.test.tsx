// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { FolderStartupGate } from "./FolderStartupGate";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
it("waits for a bound folder, does not expose restored content on error, and freezes its resolved ID", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div"), root = createRoot(host);
  let resolve!: (id: string) => void;
  vi.mocked(invoke).mockImplementation(() => new Promise<string>(done => { resolve = done; }) as never);
  try {
    await act(async () => root.render(<StrictMode><FolderStartupGate path="父/子">{id => <output>{id}</output>}</FolderStartupGate></StrictMode>));
    expect(host.querySelector("output")).toBeNull();
    await act(async () => resolve("frozen-child"));
    expect(host.querySelector("output")?.textContent).toBe("frozen-child");
    vi.mocked(invoke).mockRejectedValue("路径不存在");
    await act(async () => root.render(<FolderStartupGate key="other-library" path="父/子">{id => <output>{id}</output>}</FolderStartupGate>));
    expect(host.querySelector("output")).toBeNull();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("路径不存在");
  } finally { await act(async () => root.unmount()); }
});
