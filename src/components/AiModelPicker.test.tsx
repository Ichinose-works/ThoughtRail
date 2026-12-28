// @vitest-environment jsdom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AiJobTaskRequest } from "../types";
import { useAiModelMenus } from "../hooks/useAiModelMenus";
import { useLocalAi } from "../hooks/useLocalAi";
import { listCloudAiModels, listCloudCredentialStatuses, listOllamaModels } from "../services/ai";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import { buildAiJobTasks } from "../utils/aiQueue";
import { TaskModelButton } from "./AiModelPicker";

vi.mock("../services/ai", () => ({
  listOllamaModels: vi.fn(), listCloudCredentialStatuses: vi.fn(), listCloudAiModels: vi.fn()
}));

const storageKey = "thoughtrail.ai.settings.v8";
const jobs: AiJobTaskRequest[] = [];
const manage = vi.fn();
let root: Root;
let host: HTMLDivElement;

function Workbench({ documentId = "doc-a" }: { documentId?: string }) {
  const ai = useLocalAi();
  const menus = useAiModelMenus(ai, { toolbar: documentId, manual: "batch", import: null, settings: "settings" }, manage);
  const pending = useRef<(() => void) | null>(null);
  return <>
    {(["title", "polish", "organization"] as const).map((taskKind) =>
      <TaskModelButton key={taskKind} kind={taskKind} menu={menus.menu("toolbar")} />)}
    <button onClick={event => menus.menu("settings").open("polish", event.currentTarget)}>润色默认</button>
    <button onClick={event => menus.menu("manual").open("title", event.currentTarget)}>批量标题</button>
    <button onClick={() => {
      const tasks = buildAiJobTasks({ title: true, polish: false, organization: false,
        executionMode: "continuous" }, ai.settings, menus.toolbar.choices);
      const consume = menus.toolbar.consume;
      pending.current = () => { jobs.push(...tasks); consume(["title"]); };
    }}>开始入队</button>
    <button onClick={() => pending.current?.()}>入队成功</button>
    {menus.picker}
  </>;
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  localStorage.setItem(storageKey, JSON.stringify({ ...DEFAULT_OLLAMA_SETTINGS,
    titleModel: "local-title", polishModel: "local-polish", organizationModel: "local-tags",
    embeddingModel: "local-vector", taskInstructions: { title: "保留地名", polish: "", organization: "" }
  }));
  vi.mocked(listOllamaModels).mockResolvedValue([]);
  vi.mocked(listCloudCredentialStatuses).mockResolvedValue([
    { provider: "openai", configured: true }, { provider: "gemini", configured: true }
  ]);
  vi.mocked(listCloudAiModels).mockResolvedValue([
    { name: "model-173", displayName: "玉兰 Fast" }, { name: "model-286", displayName: "山茶 Pro" }
  ]);
  jobs.length = 0;
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove(); vi.clearAllMocks(); vi.unstubAllGlobals();
});

const render = (documentId?: string) => act(async () => root.render(<Workbench documentId={documentId} />));
const button = (label: string) => [...host.querySelectorAll("button")].find((element) => element.textContent === label)!;
const click = (el: HTMLElement) => act(async () => el.click());
const openTask = (kind: string) => click(host.querySelector<HTMLButtonElement>(`button[aria-label^="选择${kind}模型"]`)!);
const escapePicker = () => act(async () => {
  host.querySelector('[data-ai-model-picker] input[type="search"]')!.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true}));
});
const settings = () => JSON.parse(localStorage.getItem(storageKey)!);
const manual = () => host.querySelector<HTMLInputElement>("[data-ai-model-picker] input[autocomplete=off]")!;
const selectProvider = (provider: string) => act(async () => {
  const select = host.querySelector<HTMLSelectElement>("[data-ai-model-picker] select")!;
  select.value = provider; select.dispatchEvent(new Event("change", { bubbles: true }));
});
const fill = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

it("searches by provider display name and ID and freezes the one-shot choice with the job", async () => {
  await render(); await openTask("生成标题"); await selectProvider("gemini");
  expect(listCloudAiModels).toHaveBeenCalledExactlyOnceWith("gemini");
  const search = host.querySelector<HTMLInputElement>("input[type=search]")!;
  await fill(search, "山茶");
  let rows = host.querySelectorAll<HTMLButtonElement>("[data-model-choice]");
  expect([...rows].map((row) => row.textContent)).toEqual(["山茶 Promodel-286"]);
  await fill(search, "MODEL-173");
  rows = host.querySelectorAll<HTMLButtonElement>("[data-model-choice]");
  expect(rows).toHaveLength(1);
  await click(rows[0]);
  expect(host.querySelector("[data-ai-model-picker]")).toBeNull();
  expect(settings().titleModel).toBe("local-title");
  await click(button("开始入队"));
  await openTask("生成标题"); await fill(manual(), "new-next-choice"); await click(button("仅用于本次任务"));
  await click(button("入队成功"));
  expect(jobs[0]).toMatchObject({ kind: "title", provider: "gemini", model: "model-173",
    options: { promptSnapshot: { taskInstruction: "保留地名" } } });
  expect(host.querySelector('button[aria-label^="选择生成标题模型"]')?.textContent).toContain("new-next-choice");
  await click(button("开始入队")); await click(button("入队成功"));
  expect(jobs[1].model).toBe("new-next-choice");
  expect(host.querySelector('button[aria-label^="选择生成标题模型"]')?.textContent).toContain("local-title");
});

it("keeps manual entry and settings management available after listing failure, and saves only one task default", async () => {
  vi.mocked(listCloudAiModels).mockRejectedValue(new Error("合成列表读取失败"));
  await render(); await click(button("润色默认")); await selectProvider("openai");
  expect(host.querySelector("[data-ai-model-picker] [role=alert]")?.textContent).toContain("合成列表读取失败");
  await click(button("刷新列表"));
  expect(listCloudAiModels).toHaveBeenCalledTimes(2);
  expect(button("仅用于本次任务")).toBeUndefined();
  await fill(manual(), " custom-text ");
  // Another window saved its own task while this window still has the picker open.
  localStorage.setItem(storageKey, JSON.stringify({ ...settings(), organizationModel: "updated-in-other-window" }));
  await click(button("设为润色正文默认"));
  expect(settings()).toMatchObject({ polishProvider: "openai", polishModel: "custom-text",
    titleProvider: "ollama", titleModel: "local-title", organizationModel: "updated-in-other-window", embeddingModel: "local-vector" });
  expect(jobs).toHaveLength(0);
  await openTask("标签整理"); await selectProvider("claude"); await click(button("管理接口"));
  expect(manage).toHaveBeenCalledExactlyOnceWith("claude");
});

it("scopes one-shot choices to the current document or batch and discards unconfirmed edits", async () => {
  await render(); await openTask("生成标题");
  await fill(manual(), "only-for-doc-a"); await click(button("仅用于本次任务"));
  await click(button("批量标题")); expect(manual().value).toBe("local-title");
  await fill(manual(), "batch-choice"); await click(button("仅用于本次任务"));
  await openTask("生成标题"); expect(manual().value).toBe("only-for-doc-a");
  await fill(manual(), "discard-me"); await escapePicker();
  await openTask("生成标题"); expect(manual().value).toBe("only-for-doc-a");
  await render("doc-b");
  expect(host.querySelector("[data-ai-model-picker]")).toBeNull();
  await openTask("生成标题"); expect(manual().value).toBe("local-title");
  await escapePicker(); await click(button("批量标题"));
  expect(manual().value).toBe("batch-choice");
  await click(button("本次跟随默认")); await click(button("批量标题"));
  expect(manual().value).toBe("local-title");
});
it("keeps the saved ID visible and lets a task opt into the full provider list or explicitly change its default", async () => {
  localStorage.setItem(storageKey, JSON.stringify({ ...settings(), titleProvider:"openai", titleModel:"gpt-4" }));
  vi.mocked(listCloudAiModels).mockResolvedValue(["gpt-6.1-sol", "gpt-6.1-sol-2026-09-16", "gpt-4", "text-embedding-3-large", "new-text"]
    .map(name => ({name, displayName:null})));
  await render(); await openTask("生成标题");
  expect(host.querySelector(".ai-model-picker__current")?.textContent).toContain("gpt-4");
  const rowIds = () => [...host.querySelectorAll<HTMLElement>("[data-model-choice]")].map(row => row.title);
  expect(rowIds()).toEqual(["gpt-6.1-sol", "new-text"]);
  await click(button("显示全部"));
  expect(rowIds()).toContain("text-embedding-3-large");
  await click(host.querySelector('button[aria-label="设 new-text 为生成标题默认"]')!);
  expect(settings().titleModel).toBe("new-text");
  expect(jobs).toHaveLength(0);
});
