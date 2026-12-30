// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_OLLAMA_SETTINGS } from "../utils/aiSettings";
import { DEFAULT_BACKDROP_CHOICES } from "../utils/backdrop";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../utils/editorDisplayPreferences";
import { SETTINGS_ROWS } from "../utils/settingsSearch";
import { DEFAULT_SHORTCUT_PREFERENCES } from "../utils/shortcutPreferences";
import { DEFAULT_THEME_PREFERENCES } from "../utils/themePreferences";
import type { OllamaSettings } from "../types";
import { AiSettingsDialog } from "./AiSettingsDialog";
import { AppSettingsDialog, type AppSettingsSection } from "./AppSettingsDialog";
import { BackupDialog } from "./BackupDialog";
import { EditorDisplayDialog } from "./EditorDisplayDialog";
import { LibrarySettingsTransfer } from "./LibrarySettingsTransfer";
import { ToggleRow } from "./SettingsRows";
import { ShortcutSettingsDialog } from "./ShortcutSettingsDialog";
import { WritingSettings } from "./WritingSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: async () => null }));

const noop = () => {}, no = async () => false;
const onClose = vi.fn();
const withModel: OllamaSettings = { ...DEFAULT_OLLAMA_SETTINGS, titleProvider: "openai", titleModel: "gpt-5" };
const picture = { ...DEFAULT_BACKDROP_CHOICES, image: "a".repeat(64), ratio: 1.5, tones: ["#101010", "#f0f0f0"] as [string, string], palettes: [DEFAULT_THEME_PREFERENCES] };

function Settings({ ai, withPicture }: { ai: OllamaSettings; withPicture: boolean }) {
  const [section, setSection] = useState<AppSettingsSection | null>("other");
  const display = DEFAULT_EDITOR_DISPLAY_PREFERENCES;
  return <AppSettingsDialog activeSection={section} onSectionChange={setSection} onClose={onClose}
    editorPreferences={display} themePreferences={DEFAULT_THEME_PREFERENCES} shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
    aiStatus="" aiHasError={false} backupWarning={null} documentCount={1} multiTabBusy={false} onToggleMultiTab={noop} onRenameLibrary={noop}
    writing={<WritingSettings preferences={display} onChange={noop} />} writingMore={<WritingSettings more preferences={display} onChange={noop} />}
    librarySettingsTransfer={<LibrarySettingsTransfer libraryId="library" targets={[]} onLibraryChange={async () => {}} />}
    backup={<BackupDialog embedded backups={[]} loading={false} creating={false} verifyingId={null} warning={null} error={null} lastDrill={null}
      libraryExportBusy={false} libraryExportReport={null} libraryExportError={null} onClose={noop} onCreate={noop} onVerify={noop} onOpenDirectory={noop} onExportLibrary={noop} />}>
    {section === "editor" && <EditorDisplayDialog embedded preferences={display} themePreferences={DEFAULT_THEME_PREFERENCES}
      onChange={noop} onThemeChange={noop} backdrop={{ preferences: withPicture ? picture : null, url: null, error: null, change: noop }} onReassignFolderColors={noop} onClose={noop} />}
    {section === "shortcuts" && <ShortcutSettingsDialog embedded preferences={DEFAULT_SHORTCUT_PREFERENCES} libraryId="library"
      onSaveFolderMoveBindings={noop} onClose={noop} onSave={noop} />}
    {section === "ai" && <AiSettingsDialog embedded settings={ai} models={[]} cloudModels={{ openai: [], gemini: [], claude: [] }}
      drafting={["空闲时用本机模型给未命名的文档拟题", "未命名的文档显示拟题", "标出由 AI 写的标题"].map(label => <ToggleRow key={label} label={label} checked={false} />)}
      cloudCredentials={{ openai: false, gemini: false, claude: false }} cloudCredentialsLoading={false} cloudBusyProvider={null} cloudErrors={{}}
      connectionState="unchecked" error={null} embeddingIndexStatus={null} embeddingIndexLoading={false} embeddingIndexBusy={false} embeddingIndexError={null}
      onBaseUrlChange={noop} onGenerationControlsChange={noop} onEmbeddingModelChange={noop} onSemanticSearchEnabledChange={noop} onPolishStrengthChange={noop}
      onTaskInstructionChange={noop} onProtectedTermsChange={noop} onRefresh={noop} onRefreshCloudModels={noop} onSaveCloudCredential={no} onDeleteCloudCredential={no}
      onRefreshEmbeddingIndex={noop} onRebuildEmbeddingIndex={noop} onDeleteEmbeddingIndex={noop} onClose={noop} />}
  </AppSettingsDialog>;
}

let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); onClose.mockClear(); });

const render = (ai = withModel, withPicture = true) => act(async () => root.render(<Settings ai={ai} withPicture={withPicture} />));
const field = (label = "搜索设置") => host.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
const type = (value: string, input = field()) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});
const key = (key: string) => act(async () => { field().dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })); });
const options = () => [...host.querySelectorAll<HTMLElement>("[role=option]")];
const found = () => host.querySelector<HTMLElement>("[data-found]");

it("opens the page of every listed row, unfolds it and moves the focus there", async () => {
  await render();
  for (const row of SETTINGS_ROWS) {
    await type(row.label);
    const option = options().find(item => item.querySelector("span")!.textContent === row.label && (!row.group || item.textContent!.includes(row.group)))!;
    await act(async () => option.click());
    expect(found(), row.label).not.toBeNull();
    expect(document.activeElement, row.label).toBe(found());
    expect(found()!.textContent, row.label).toContain((row.find ?? [row.label])[0]);
    for (let fold = found()!.closest("details"); fold; fold = fold.parentElement!.closest("details")) expect(fold.open, row.label).toBe(true);
  }
});

it("leads to the choice of a model while the row itself waits for one", async () => {
  await render(DEFAULT_OLLAMA_SETTINGS);
  await type("润色程度"); await key("Enter");
  expect(found()!.querySelector("h4")!.textContent).toBe("默认模型");
});

it("leads to the choice of a picture while there is none", async () => {
  await render(withModel, false);
  for (const label of ["正文垫纸", "背景图片"]) {
    await type(label); await key("Enter");
    expect(found()!.textContent, label).toContain("图片…");
  }
});

it("finds a shortcut by its keys even behind the filter of its own page", async () => {
  await render();
  await type("快捷键"); await key("Enter");
  await type("粗体", field("查找快捷键"));
  await type("ctrl+n"); await key("Enter");
  expect(found()!.textContent).toContain("新建文档");
});

it("takes back the search on the first Escape and closes on the next", async () => {
  await render();
  await type("没有这一项");
  expect(host.querySelector("[role=status]")!.textContent).toBe("没有匹配的设置");
  await key("Escape");
  expect(field().value).toBe("");
  expect(host.querySelector('nav[aria-label="设置分类"]')).not.toBeNull();
  expect(onClose).not.toHaveBeenCalled();
  await key("Escape");
  expect(onClose).toHaveBeenCalledOnce();
});
