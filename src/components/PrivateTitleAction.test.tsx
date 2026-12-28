// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { PrivateTitleAction } from "./PrivateTitleAction";
import { persistLocalAiSettings } from "../hooks/useLocalAi";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("requires a fresh confirmation after inspecting the saved scope and lets the writer adopt the result", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const beforePreview = vi.fn(async () => true);
  const onTitle = vi.fn();
  const props = { token: "synthetic-session", documentId: "private-document", libraryId: "fixture", beforePreview, onTitle };
  const receipt = { grantId: "one-use", provider: "Google", model: "chosen-model",
    endpoint: "https://generativelanguage.googleapis.com", characters: 19217, truncated: true };
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === "prepare_private_title") return receipt;
    if (command === "confirm_private_title") return { title: "合成结果" };
    throw new Error(command);
  });
  const click = async (label: string) => {
    const button = [...host.querySelectorAll("button")].find(item => item.textContent === label);
    expect(button).toBeDefined();
    await act(async () => button!.click());
  };
  try {
    persistLocalAiSettings({ ...DEFAULT_OLLAMA_SETTINGS, titleProvider: "gemini", titleModel: "chosen-model" });
    await act(async () => root.render(<PrivateTitleAction {...props} />));
    await click("手动 AI 拟题");
    expect(invoke).not.toHaveBeenCalled();
    await click("查看发送范围");
    expect(beforePreview).toHaveBeenCalledOnce();
    expect(invoke).toHaveBeenLastCalledWith("prepare_private_title", expect.objectContaining({
      token: props.token, documentId: props.documentId, libraryId: props.libraryId, provider: "gemini", model: "chosen-model",
    }));
    expect(host.textContent).toContain(receipt.endpoint);
    expect(host.textContent).toContain("前 9,000 字与后 3,000 字");
    await click("取消");
    expect(invoke).toHaveBeenCalledTimes(1);
    await click("手动 AI 拟题");
    await click("查看发送范围");
    await click("确认仅发送这一次");
    expect(invoke).toHaveBeenLastCalledWith("confirm_private_title", { token: props.token, grantId: "one-use" });
    expect(onTitle).not.toHaveBeenCalled();
    await click("采用标题");
    expect(onTitle).toHaveBeenCalledExactlyOnceWith("合成结果");
    expect(host.textContent).toBe("手动 AI 拟题");
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  }
});
