// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { importDroppedFiles } from "./fileDrop";
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), Channel: class { onmessage = (_value: unknown) => {}; } }));
afterEach(() => { vi.resetAllMocks(); vi.unstubAllGlobals(); });
it("registers before transferring original DOM Files, using a Wry-compatible string message", async () => {
  const post = vi.fn();
  Object.assign(window, { chrome: { webview: { postMessageWithAdditionalObjects: post } } });
  let ready!: () => void;
  vi.mocked(invoke).mockImplementation(() => new Promise(resolve => { ready = () => resolve(undefined); }));
  const file = new File(["content"], "original.txt");
  const pending = importDroppedFiles([file]);
  expect(post).not.toHaveBeenCalled();
  ready(); await Promise.resolve();
  const args = vi.mocked(invoke).mock.calls[0][1] as { requestId: string; onEvent: { onmessage(value: unknown): void } };
  expect(post).toHaveBeenCalledWith(JSON.stringify({ type: "thoughtrail-file-drop", requestId: args.requestId }), [file]);
  const result = { snapshots: [], indices: [], errors: ["原文件不可访问"] };
  args.onEvent.onmessage(result);
  await expect(pending).resolves.toEqual(result);
});
it("does not guess a path or import text when the native File bridge is unavailable", async () => {
  Object.assign(window, { chrome: undefined });
  await expect(importDroppedFiles([new File(["text"], "a.txt")])).rejects.toThrow("原文件路径");
  expect(invoke).not.toHaveBeenCalled();
});
