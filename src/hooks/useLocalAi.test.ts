// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import { persistLocalAiSettings, useLocalAi } from "./useLocalAi";
import * as service from "../services/ai";
import type { AiProviderModel, ThoughtDocument } from "../types";

describe("local AI preference persistence", () => {
  it("does not interrupt editing when browser preference storage rejects writes", () => {
    const storage = {
      setItem() {
        throw new Error("storage disabled");
      }
    };

    expect(persistLocalAiSettings(DEFAULT_OLLAMA_SETTINGS, storage)).toBe(false);
  });
});

it("keeps the newest provider model list when reads overlap and invalidates reads after a credential change", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.spyOn(service, "listOllamaModels").mockResolvedValue([]);
  vi.spyOn(service, "listCloudCredentialStatuses").mockResolvedValue([{ provider: "openai", configured: true }]);
  const pending: Array<(models: AiProviderModel[]) => void> = [];
  vi.spyOn(service, "listCloudAiModels").mockImplementation(() => new Promise((resolve) => pending.push(resolve)));
  let ai!: ReturnType<typeof useLocalAi>;
  function Probe() { ai = useLocalAi(); return null; }
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Probe)));
    await act(async () => { void ai.refreshCloudModels("openai"); void ai.refreshCloudModels("openai"); });
    const newest = [{ name: "new", displayName: null }];
    await act(async () => pending[1](newest));
    expect(ai.cloudModels.openai).toEqual(newest);
    expect(ai.cloudBusyProvider).toBe("openai");
    await act(async () => pending[0]([{ name: "old", displayName: null }]));
    expect(ai.cloudModels.openai).toEqual(newest);
    expect(ai.cloudBusyProvider).toBeNull();
    await act(async () => { void ai.refreshCloudModels("openai"); });
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: "thoughtrail.ai.credential-change" })); });
    await act(async () => pending[2]([{ name: "previous-account", displayName: null }]));
    expect(ai.cloudModels.openai).toEqual([]);
    expect(ai.cloudBusyProvider).toBeNull();
  } finally {
    await act(async () => root.unmount());
    localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  }
});

it("leaves queued generation failures with their task owner without retaining a second global error", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  const models = vi.spyOn(service, "listOllamaModels").mockResolvedValue([{
    name: "test-model", size: 1, parameterSize: null, quantizationLevel: null, capabilities: []
  }]);
  vi.spyOn(service, "listCloudCredentialStatuses").mockResolvedValue([]);
  vi.spyOn(service, "generateAiTitle").mockRejectedValue(new Error("标题请求失败"));
  vi.spyOn(service, "generateAiPolish").mockRejectedValue(new Error("润色请求失败"));
  vi.spyOn(service, "generateAiOrganization").mockRejectedValue(new Error("整理请求失败"));
  const root = createRoot(document.createElement("div"));
  let ai!: ReturnType<typeof useLocalAi>;
  function Probe() { ai = useLocalAi(); return null; }
  const source: ThoughtDocument = {
    id: "test-document", title: "测试", body: "正文", folderId: "inbox", kind: "未分类", tags: [],
    updatedLabel: "刚刚", sequence: 1,
    viewState: { documentId: "test-document", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
  const overrides = { source: { libraryId: "test-library", documentId: source.id }, provider: "ollama" as const, model: "test-model", queue: { id: "queue-task", attemptCount: 2 } };
  try {
    await act(async () => root.render(createElement(Probe)));
    for (const [run, error] of [
      [() => ai.generateTitle(source.body, overrides, true), "标题请求失败"],
      [() => ai.proposePolish(source.body, overrides, true), "润色请求失败"],
      [() => ai.proposeOrganization(source, overrides, true), "整理请求失败"]
    ] as const) {
      await act(async () => { await expect(run()).rejects.toThrow(error); });
      expect(ai.error).toBeNull();
      expect(ai.activeTask).toBeNull();
    }
    for (const fn of [service.generateAiTitle, service.generateAiPolish, service.generateAiOrganization]) {
      const args = vi.mocked(fn).mock.calls[0];
      expect(args[0]).toBe("queue-task"); expect(args.at(-1)).toBe(2);
      expect(args[1]).toEqual(overrides.source);
    }
    // Configuration failures have a separate owner and remain visible.
    models.mockRejectedValueOnce(new Error("模型列表读取失败"));
    await act(async () => { await ai.refreshModels(); });
    expect(ai.connectionError).toContain("模型列表读取失败");
    const key = "thoughtrail.ollama.health." + DEFAULT_OLLAMA_SETTINGS.baseUrl.replace(/\/+$/, "");
    const healthy = { checkedAt: Date.now(), models: [{
      name: "test-model", size: 1, parameterSize: null, quantizationLevel: null, capabilities: []
    }], problem: null };
    localStorage.setItem(key, JSON.stringify(healthy));
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key: key + "-unrelated" })); });
    expect(ai.connectionError).toContain("模型列表读取失败");
    await act(async () => { window.dispatchEvent(new StorageEvent("storage", { key })); });
    expect(ai.connectionError).toBeNull();
    expect(ai.connectionState).toBe("connected");
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
