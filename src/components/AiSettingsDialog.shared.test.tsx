// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import type { OllamaSettings } from "../types";
import { AiSettingsDialog } from "./AiSettingsDialog";

let host: HTMLElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const none = () => undefined, no = { openai: false, gemini: false, claude: false }, pick = vi.fn();
const render = (patch: Partial<OllamaSettings>) => act(async () => root.render(<AiSettingsDialog embedded settings={{ ...DEFAULT_OLLAMA_SETTINGS, ...patch }}
  models={Array.from({ length: 9 }, (_, index) => ({ name: `local-${index}`, size: 1, parameterSize: null, quantizationLevel: null, capabilities: [] }))}
  cloudModels={{ openai: [], gemini: [], claude: [] }} cloudCredentials={no} cloudCredentialsLoading={false} cloudBusyProvider={null} cloudErrors={{}}
  connectionState="connected" error={null} embeddingIndexStatus={null} embeddingIndexLoading={false} embeddingIndexBusy={false} embeddingIndexError={null}
  onPickModel={pick} onBaseUrlChange={none} onGenerationControlsChange={none} onEmbeddingModelChange={none} onSemanticSearchEnabledChange={none}
  onPolishStrengthChange={none} onTaskInstructionChange={none} onProtectedTermsChange={none} onRefresh={none} onRefreshCloudModels={none}
  onSaveCloudCredential={async () => true} onDeleteCloudCredential={async () => true} onRefreshEmbeddingIndex={none} onRebuildEmbeddingIndex={none}
  onDeleteEmbeddingIndex={none} onClose={none} />));
const rows = () => [...host.querySelectorAll("[data-task-kind]")];
const choice = (row: Element) => row.querySelector<HTMLButtonElement>("button[aria-haspopup=dialog]")!;
const click = (element: HTMLElement) => act(async () => element.click());
const separate = () => host.querySelector<HTMLButtonElement>('[aria-label="每项任务分别选模型"]')!;

it("always offers the full list of models, with none chosen as with one", async () => {
  await render({});
  expect(rows().map(row => choice(row).textContent)).toEqual(["选择模型"]);
  await click(choice(rows()[0]));
  expect(pick).toHaveBeenLastCalledWith("title", expect.any(HTMLElement), true);
  await render({ titleModel: "one", polishModel: "one", organizationModel: "one" });
  expect(rows().map(row => choice(row).textContent)).toEqual(["oneOllama（本机）"]);
});

it("looks at the tasks together or apart without changing any model", async () => {
  await render({ titleModel: "one", polishModel: "two", organizationModel: "" });
  expect(rows().map(row => choice(row).textContent)).toEqual(["oneOllama（本机）", "twoOllama（本机）", "选择模型"]);
  await click(choice(rows()[1]));
  expect(pick).toHaveBeenLastCalledWith("polish", expect.any(HTMLElement), false);
  pick.mockClear();
  await click(separate());
  expect(rows()).toHaveLength(1);
  expect(rows()[0].textContent).toContain("现在各用各的：生成标题 one、润色 two、整理标签 没选");
  expect(pick).not.toHaveBeenCalled();
  await click(choice(rows()[0]));
  expect(pick).toHaveBeenLastCalledWith("title", expect.any(HTMLElement), true);
});
