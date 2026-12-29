// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { tasksForDefault } from "../hooks/useAiModelMenus";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import type { AiProvider } from "../types";
import { AiSettingsDialog } from "./AiSettingsDialog";

let host: HTMLElement, root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const none = () => undefined, no = { openai: false, gemini: false, claude: false }, pick = vi.fn();
let settings = DEFAULT_OLLAMA_SETTINGS;
function Harness() {
  const [value, setValue] = useState(settings);
  settings = value;
  const provider = (key: string) => (next: AiProvider) => setValue(current => ({ ...current, [`${key}Provider`]: next, [`${key}Model`]: "" }));
  const model = (key: string) => (next: string) => setValue(current => ({ ...current, [`${key}Model`]: next }));
  return <AiSettingsDialog embedded settings={value} models={[]} cloudModels={{ openai: [], gemini: [], claude: [] }} cloudCredentials={no}
    cloudCredentialsLoading={false} cloudBusyProvider={null} cloudErrors={{}} connectionState="connected" error={null} embeddingIndexStatus={null}
    embeddingIndexLoading={false} embeddingIndexBusy={false} embeddingIndexError={null} onPickModel={pick}
    onTitleProviderChange={provider("title")} onPolishProviderChange={provider("polish")} onOrganizationProviderChange={provider("organization")}
    onTitleModelChange={model("title")} onPolishModelChange={model("polish")} onOrganizationModelChange={model("organization")}
    onBaseUrlChange={none} onGenerationControlsChange={none} onEmbeddingModelChange={none} onSemanticSearchEnabledChange={none} onPolishStrengthChange={none}
    onTaskInstructionChange={none} onProtectedTermsChange={none} onRefresh={none} onRefreshCloudModels={none} onSaveCloudCredential={async () => true}
    onDeleteCloudCredential={async () => true} onRefreshEmbeddingIndex={none} onRebuildEmbeddingIndex={none} onDeleteEmbeddingIndex={none} onClose={none} />;
}
const rows = () => host.querySelectorAll("[data-task-kind]");
const set = (element: HTMLInputElement | HTMLSelectElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")!.set!.call(element, value);
  element.dispatchEvent(new Event(element.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
});
const chosen = () => (["title", "polish", "organization"] as const).map(task => `${settings[`${task}Provider`]}/${settings[`${task}Model`]}`);

it("sets one model for every task, splits on request, and joins again on the first task's choice", async () => {
  settings = { ...DEFAULT_OLLAMA_SETTINGS, titleModel: "", polishModel: "", organizationModel: "" };
  await act(async () => root.render(<Harness />));
  expect(rows()).toHaveLength(1);
  await set(rows()[0].querySelector("select")!, "claude");
  await set(rows()[0].querySelector("input")!, "one");
  expect(chosen()).toEqual(["claude/one", "claude/one", "claude/one"]);
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="为标题生成选择模型"]')!.click());
  expect(pick).toHaveBeenLastCalledWith("title", expect.any(HTMLElement), true);

  const separate = () => host.querySelector<HTMLButtonElement>('[aria-label="每项任务分别选模型"]')!;
  await act(async () => separate().click());
  expect(rows()).toHaveLength(3);
  await set(rows()[1].querySelector("input")!, "two");
  expect(chosen()).toEqual(["claude/one", "claude/two", "claude/one"]);
  await act(async () => separate().click());
  expect(chosen()).toEqual(["claude/one", "claude/one", "claude/one"]);
  expect(rows()).toHaveLength(1);
});

it("lets the first default chosen from a menu serve tasks without one, never replacing a choice", () => {
  expect(tasksForDefault({ titleModel: "", polishModel: "", organizationModel: "" }, "polish", false)).toEqual(["title", "polish", "organization"]);
  expect(tasksForDefault({ titleModel: "a", polishModel: "b", organizationModel: "" }, "polish", false)).toEqual(["polish", "organization"]);
  expect(tasksForDefault({ titleModel: "a", polishModel: "b", organizationModel: "c" }, "title", false)).toEqual(["title"]);
  expect(tasksForDefault({ titleModel: "a", polishModel: "b", organizationModel: "c" }, "title", true)).toHaveLength(3);
});
