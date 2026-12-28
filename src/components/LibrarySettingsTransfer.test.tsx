// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LibrarySettingsTransfer } from "./LibrarySettingsTransfer";
import { applySettingsPlan, previewLocalSettings, recoverLibrarySettingsImport } from "../services/librarySettingsTransfer";
import { AI_SETTINGS_STORAGE_KEY } from "../utils/aiSettings";
import {
  buildSettingsPlan, exportSettingsFile, matchFolders, readSettingsFile, SECTION_IDS,
  type PortableLibrarySettings
} from "../utils/librarySettingsTransfer";
import {
  folderMoveStorageKey, loadFolderMoveShortcutBindings, persistFolderMoveShortcutBindings,
  SHORTCUT_STORAGE_KEY, type FolderMoveShortcutTarget
} from "../utils/shortcutPreferences";
import { THEME_PREFERENCES_KEY, THEME_PRESETS } from "../utils/themePreferences";

const native = vi.hoisted(() => vi.fn());
vi.mock("../services/diagnostics", () => ({ measuredInvoke: native }));
vi.mock("../services/windowing", () => ({ broadcastVaultChange: vi.fn(async () => {}) }));

const libraryId = "target-library";
const defaults: PortableLibrarySettings = {
  ordinaryDocumentSort: "manual", aggregateDocumentSort: "created", foldersFirst: false,
  aggregateCapacity: 20, aggregateRootSort: "manual", snapshotLimitBytes: 67108864
};
const targets: FolderMoveShortcutTarget[] = [
  { folderId: "same-id", operation: "library", path: ["其他"], label: "想法库 / 其他" },
  { folderId: "target-child", operation: "library", path: ["写作", "草稿 / 旧"], label: "想法库 / 写作 / 草稿 / 旧" },
  { folderId: "aggregate-child", operation: "aggregate", path: ["写作", "草稿 / 旧"], label: "总集 / 写作 / 草稿 / 旧" }
];
const payload = (sections: unknown) => JSON.stringify({ format: "thoughtrail-library-settings", version: 1, sections });
let root: Root | null;
let host: HTMLDivElement;
let library: PortableLibrarySettings;
let lastImportId: string;
let selectedFile: string | null;
let exportedFile: string;
let transportFails: boolean;
let commitHappened: boolean;
let loseRead: boolean;
const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label)!;
const click = (element: HTMLElement) => act(async () => { element.click(); });

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear();
  root = null;
  host = document.createElement("div");
  document.body.appendChild(host);
  library = { ...defaults };
  lastImportId = "";
  selectedFile = null;
  exportedFile = "";
  transportFails = false;
  commitHappened = true;
  loseRead = false;
  native.mockReset().mockImplementation(async (command, args) => {
    if (command === "choose_library_settings_file") return selectedFile;
    if (command === "save_library_settings_file") { exportedFile = args.contents; return true; }
    if (command === "read_portable_library_settings") {
      if (loseRead) throw Error("窗口中断");
      return { settings: { ...library }, lastImportId };
    }
    if (command === "apply_portable_library_settings") {
      if (args.change && JSON.stringify(args.change.expected) !== JSON.stringify(library)) throw Error("预览后库设置已变化");
      if (commitHappened) { if (args.change) library = { ...args.change.value }; lastImportId = args.requestId; }
      if (transportFails) { loseRead = true; throw Error("连接中断"); }
      if (!commitHappened) throw Error("事务未提交");
      return;
    }
    if (command === "finish_library_settings_import") { if (args.requestId === lastImportId) lastImportId = ""; return; }
    throw Error("意外的本机命令 " + command);
  });
});
afterEach(async () => { if (root) await act(() => root!.unmount()); host.remove(); });

async function mount() {
  const refresh = vi.fn(async () => {});
  root = createRoot(host);
  await act(() => root!.render(<LibrarySettingsTransfer libraryId={libraryId} targets={targets} onLibraryChange={refresh} />));
  return refresh;
}

describe("库设置文件与实际设置入口", () => {
  it("只写入已勾选字段，凭据、端点、文件路径、提示词、正文、私密入口与源库 ID 不随文件迁移", async () => {
    localStorage.setItem("thoughtrail.private.access", "hidden-key");
    localStorage.setItem("source-document", "我的正文");
    localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({
      titleProvider: "openai", titleModel: "company/foo", polishModel: "C:\\users\\model.bin",
      baseUrl: "http://model-host.invalid:11434", credential: "sample-secret", protectedTerms: "个人术语", taskInstructions: { title: "私人模板" }
    }));
    persistFolderMoveShortcutBindings(libraryId, [{ libraryId, folderId: "target-child", operation: "library", shortcut: "Alt+1" }]);
    await mount();
    await click(button("导出库设置…"));
    const models = [...host.querySelectorAll("label")].find(label => label.textContent === "通用 AI 模型选择")!.querySelector("input")!;
    await click(models);
    await click(button("选择位置并导出"));
    expect(host.textContent).toContain("已导出所选库设置");
    const data = readSettingsFile(exportedFile);
    expect(Object.keys(data)).toEqual(["library", "folderMoves", "models"]);
    expect(data.folderMoves).toEqual([{ path: ["写作", "草稿 / 旧"], operation: "library", shortcut: "Alt+1" }]);
    expect(data.models?.titleModel).toBe("company/foo");
    expect(data.models?.polishModel).toBeUndefined();
    for (const forbidden of ["chosenPrivate", "hidden-key", "我的正文", "target-library", "target-child", "model-host.invalid",
      "users", "model.bin", "sample-secret", "个人术语", "私人模板"]) expect(exportedFile).not.toContain(forbidden);
  });

  it("预览覆盖、按路径匹配、允许手选缺失文件夹；只有确认后更新当前库及本机设置", async () => {
    selectedFile = payload({
      library: { ...defaults, aggregateCapacity: 42 },
      folderMoves: [
        { operation: "library", folderId: "same-id", path: ["写作", "草稿 / 旧"], shortcut: "Alt+1" },
        { operation: "library", folderId: "target-child", path: ["找不到"], shortcut: "Alt+2" }
      ],
      theme: THEME_PRESETS[1].colors
    });
    const refresh = await mount();
    await click(button("导入库设置…"));
    expect(host.textContent).toContain("20 → 42");
    const selects = host.querySelectorAll("select");
    expect([selects[0].value, selects[1].value]).toEqual(["target-child", ""]);
    expect(library.aggregateCapacity).toBe(20);
    expect(localStorage.getItem(folderMoveStorageKey(libraryId))).toBeNull();
    await act(() => { selects[1].value = "same-id"; selects[1].dispatchEvent(new Event("change", { bubbles: true })); });
    await click(button("应用所选设置"));
    expect(host.textContent).toContain("已应用 3 项设置");
    expect(library.aggregateCapacity).toBe(42);
    expect(refresh).toHaveBeenCalledOnce();
    expect(loadFolderMoveShortcutBindings(libraryId).map(item => [item.folderId, item.shortcut]))
      .toEqual([["target-child", "Alt+1"], ["same-id", "Alt+2"]]);
    expect(localStorage.getItem(THEME_PREFERENCES_KEY)).toBeNull();
    expect(lastImportId).toBe("");
    expect(Object.keys(localStorage).filter(k => k.includes(".pending."))).toEqual([]);
  });

  it("同名路径、路径中的分隔符、另一个分类和过期 ID 都不能静默映射", () => {
    const source = [
      ...targets,
      { ...targets[1], folderId: "duplicate" },
      { folderId: "flat", operation: "library" as const, path: ["写作 / 草稿 / 旧"], label: "同样的展示文本" }
    ];
    persistFolderMoveShortcutBindings(libraryId, [
      { libraryId, folderId: "target-child", operation: "library", shortcut: "Alt+1" },
      { libraryId, folderId: "flat", operation: "library", shortcut: "Alt+2" },
      { libraryId, folderId: "missing", operation: "library", shortcut: "Alt+3" }
    ]);
    const data = readSettingsFile(exportSettingsFile(defaults, libraryId, source, SECTION_IDS, localStorage));
    expect(matchFolders(data.folderMoves!, targets)).toEqual(["", "", ""]);
    expect(matchFolders([{ operation: "library", path: targets[1].path!, shortcut: "Alt+1" }], source)).toEqual([""]);
    expect(matchFolders([{ operation: "aggregate", path: targets[1].path!, shortcut: "Alt+5" }], source)).toEqual(["aggregate-child"]);
    expect(() => readSettingsFile(payload({ library: { ...defaults, snapshotLimitBytes: 0 } }))).toThrow();
    expect(() => readSettingsFile(payload({ models: { embeddingModel: "file:///private/model" } }))).toThrow();
  });

  it("快捷键冲突会阻止应用，预览后其他窗口改动也会触发重新预览", async () => {
    persistFolderMoveShortcutBindings("other-library", [{ libraryId: "other-library", operation: "library", folderId: "elsewhere", shortcut: "Alt+1" }]);
    const preview = await previewLocalSettings(libraryId);
    const conflict = buildSettingsPlan(defaults, { shortcuts: { newDocument: "Alt+1" } }, ["shortcuts"], libraryId, targets, [], preview.reader);
    expect(conflict.errors.join(" ")).toContain("另一个库");
    const duplicate = buildSettingsPlan(defaults, { folderMoves: [{ operation: "library", path: ["其他"], shortcut: "Ctrl+N" }] },
      ["folderMoves"], libraryId, targets, ["same-id"], preview.reader);
    await expect(applySettingsPlan(libraryId, duplicate)).rejects.toThrow("冲突");
    const theme = buildSettingsPlan(defaults, { theme: THEME_PRESETS[2].colors }, ["theme"], libraryId, targets, [], preview.reader);
    localStorage.setItem(THEME_PREFERENCES_KEY, JSON.stringify(THEME_PRESETS[1].colors));
    await expect(applySettingsPlan(libraryId, theme)).rejects.toThrow("重新预览");
    expect(native.mock.calls.filter(call => call[0] === "apply_portable_library_settings")).toHaveLength(0);
    expect(localStorage.getItem(SHORTCUT_STORAGE_KEY)).toBeNull();
  });

  it.each([false, true])("进程中断时按 SQLite 回执恢复，事务已提交=%s", async committed => {
    const rawModels = { titleProvider: "ollama", titleModel: "old", baseUrl: "http://private-host", protectedTerms: "个人词" };
    localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(rawModels));
    const preview = await previewLocalSettings(libraryId);
    const plan = buildSettingsPlan(defaults, { library: { ...defaults, foldersFirst: true }, models: { titleProvider: "openai", titleModel: "new" } },
      ["library", "models"], libraryId, targets, [], preview.reader);
    commitHappened = committed;
    transportFails = true;
    await expect(applySettingsPlan(libraryId, plan)).rejects.toThrow("窗口中断");
    const pendingKey = Object.keys(localStorage).find(key => key.includes(".pending."))!;
    expect(localStorage.getItem(pendingKey)).not.toMatch(/private-host|个人词/);
    const local = JSON.parse(localStorage.getItem(AI_SETTINGS_STORAGE_KEY)!);
    localStorage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify({ ...local, protectedTerms: "另窗刚修改" }));
    loseRead = false;
    await recoverLibrarySettingsImport(libraryId);
    expect(JSON.parse(localStorage.getItem(AI_SETTINGS_STORAGE_KEY)!)).toEqual({
      ...rawModels, titleProvider: committed ? "openai" : "ollama", titleModel: committed ? "new" : "old", protectedTerms: "另窗刚修改"
    });
    expect(localStorage.getItem(pendingKey)).toBeNull();
    expect(library.foldersFirst).toBe(committed);
    expect(lastImportId).toBe("");
  });
});
