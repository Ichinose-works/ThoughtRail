import type { AiProvider, DocumentSortMode } from "../types";
import { AI_SETTINGS_STORAGE_KEY, migrateOllamaSettings, validAiProvider } from "./aiSettings";
import {
  folderMoveStorageKey, getFolderMoveShortcutId, isRecordedShortcut, loadFolderMoveShortcutBindings, loadShortcutPreferences,
  SHORTCUT_DEFINITIONS, SHORTCUT_STORAGE_KEY, validateFolderMoveShortcutBindings, validateShortcutPreferences,
  type FolderMoveShortcutBinding, type FolderMoveShortcutOperation, type FolderMoveShortcutTarget,
  type ShortcutActionId
} from "./shortcutPreferences";
import {
  DEFAULT_THEME_PREFERENCES, loadThemePreferences, THEME_PREFERENCES_KEY,
  validateThemePreferences, type ThemePreferences
} from "./themePreferences";

export interface PortableLibrarySettings {
  ordinaryDocumentSort: DocumentSortMode;
  aggregateDocumentSort: DocumentSortMode;
  foldersFirst: boolean;
  aggregateCapacity: number;
  aggregateRootSort: DocumentSortMode;
  snapshotLimitBytes: number;
}

interface PortableBinding {
  operation: FolderMoveShortcutOperation;
  path: string[] | null;
  shortcut: string;
  ambiguous?: true;
}

const providerFields = ["titleProvider", "polishProvider", "organizationProvider"] as const;
const modelFields = ["titleModel", "polishModel", "organizationModel", "embeddingModel"] as const;
type PortableModels = Partial<Record<typeof providerFields[number], AiProvider> & Record<typeof modelFields[number], string>>;
type PortableShortcuts = Partial<Record<ShortcutActionId, string>>;

export interface PortableSections {
  library?: PortableLibrarySettings;
  folderMoves?: PortableBinding[];
  theme?: ThemePreferences;
  shortcuts?: PortableShortcuts;
  models?: PortableModels;
}
export type SectionId = keyof PortableSections;
export type SettingsReader = Pick<Storage, "getItem"> & { otherFolderShortcuts?: ReadonlySet<string> };
export const SECTION_NAMES: Record<SectionId, string> = {
  library: "库内排序、总集与快照",
  folderMoves: "此库的文件夹移动快捷键",
  theme: "通用主题颜色",
  shortcuts: "通用操作快捷键",
  models: "通用 AI 模型选择"
};
export const SECTION_IDS = Object.keys(SECTION_NAMES) as SectionId[];
export const DEFAULT_SECTIONS: SectionId[] = ["library", "folderMoves"];
const themeFields = Object.keys(DEFAULT_THEME_PREFERENCES) as (keyof ThemePreferences)[];
const sortNames: Record<DocumentSortMode, string> = { manual: "手动", created: "创建时间", updated: "修改时间", title: "标题" };
const libraryNames: Record<keyof PortableLibrarySettings, string> = {
  ordinaryDocumentSort: "普通文件夹默认排序", aggregateDocumentSort: "总集子文件夹默认排序",
  foldersFirst: "文件夹优先", aggregateCapacity: "总集容量", aggregateRootSort: "总集根目录排序",
  snapshotLimitBytes: "文件快照上限"
};
const themeNames: Record<keyof ThemePreferences, string> = {
  accentColor: "强调色", sidebarBackground: "侧栏底色", editorBackground: "编辑区底色",
  bodyColor: "正文颜色", selectionBackground: "选区底色"
};
const modelNames: Record<keyof PortableModels, string> = {
  titleProvider: "拟题服务", titleModel: "拟题模型", polishProvider: "润色服务", polishModel: "润色模型",
  organizationProvider: "整理服务", organizationModel: "整理模型", embeddingModel: "向量模型"
};
const samePath = (a?: string[] | null, b?: string[] | null) =>
  !!a && !!b && a.length === b.length && a.every((name, i) => name === b[i]);

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("库设置文件的字段格式错误。");
  return value as Record<string, unknown>;
}

function sort(value: unknown): DocumentSortMode {
  if (value === "manual" || value === "created" || value === "updated" || value === "title") return value;
  throw new Error("库设置中的排序方式无效。");
}

function numberIn(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error("库设置中的数值超出允许范围。");
  }
  return value;
}

function librarySection(value: unknown): PortableLibrarySettings {
  const data = object(value);
  if (typeof data.foldersFirst !== "boolean") throw new Error("文件夹优先的设置值无效。");
  return {
    ordinaryDocumentSort: sort(data.ordinaryDocumentSort), aggregateDocumentSort: sort(data.aggregateDocumentSort),
    foldersFirst: data.foldersFirst, aggregateCapacity: numberIn(data.aggregateCapacity, 1, 10_000),
    aggregateRootSort: sort(data.aggregateRootSort), snapshotLimitBytes: numberIn(data.snapshotLimitBytes, 1048576, 4294967296)
  };
}

function themeSection(value: unknown): ThemePreferences {
  const data = object(value);
  const theme = { ...DEFAULT_THEME_PREFERENCES };
  for (const field of themeFields) {
    if (typeof data[field] !== "string" || !/^#[a-f0-9]{6}$/i.test(data[field])) throw new Error("主题颜色格式无效。");
    theme[field] = data[field];
  }
  const issues = validateThemePreferences(theme);
  if (issues.length) throw new Error(issues.join(" "));
  return theme;
}

function keyCombo(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 64 || !isRecordedShortcut(value) || /[\s\x00-\x1f]/u.test(value)) {
    throw new Error("快捷键的格式无效。");
  }
  return value;
}

function shortcutsSection(value: unknown): PortableShortcuts {
  const data = object(value);
  const result: PortableShortcuts = {};
  for (const { id } of SHORTCUT_DEFINITIONS) {
    if (Object.hasOwn(data, id)) result[id] = keyCombo(data[id]);
  }
  return result;
}

function portableModel(value: unknown): value is string {
  return typeof value === "string" && value.length <= 256 && (value === "" ||
    /^[\p{L}\p{N}_.@:+/-]+$/u.test(value) && !value.startsWith("/") && !value.includes("//") &&
    !/^[a-z]:/i.test(value) && !value.split("/").some(segment => segment === "." || segment === ".."));
}

function modelsSection(value: unknown, exporting = false): PortableModels {
  const data = object(value);
  const result: PortableModels = {};
  for (const key of providerFields) {
    if (!Object.hasOwn(data, key)) continue;
    const provider = data[key];
    if (!validAiProvider(provider)) throw new Error("库设置中的 AI 服务无效。");
    result[key] = provider;
  }
  for (const key of modelFields) {
    if (!Object.hasOwn(data, key)) continue;
    const model = data[key];
    if (portableModel(model)) result[key] = model;
    else if (!exporting) throw new Error("模型选项必须是模型名称。");
    else if (key !== "embeddingModel") delete result[providerFields[modelFields.indexOf(key)]];
  }
  return result;
}

function movesSection(value: unknown): PortableBinding[] {
  if (!Array.isArray(value) || value.length > 256) throw new Error("文件夹快捷键列表无效。");
  return value.map(raw => {
    const row = object(raw);
    if (row.operation !== "library" && row.operation !== "aggregate") throw new Error("文件夹类型无效。");
    const path = row.path;
    if (path !== null && (!Array.isArray(path) || !path.length || path.length > 256 ||
      !path.every(part => typeof part === "string" && part.length > 0 && part.length <= 1024 && !/[\x00-\x1f]/u.test(part)))) {
      throw new Error("文件夹路径格式无效。");
    }
    return { operation: row.operation, path, shortcut: keyCombo(row.shortcut), ...(row.ambiguous === true ? { ambiguous: true as const } : {}) };
  });
}

/** Whitelist fields both when reading an untrusted file and when producing a portable copy. */
export function readSettingsFile(text: string): PortableSections {
  if (text.length > 524288) throw new Error("库设置文件超过 512 KiB。");
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error("库设置文件不是有效的 JSON。"); }
  const file = object(value);
  if (file.format !== "thoughtrail-library-settings" || file.version !== 1) throw new Error("不支持此库设置文件格式或版本。");
  const incoming = object(file.sections);
  const sections: PortableSections = {};
  if (incoming.library !== undefined) sections.library = librarySection(incoming.library);
  if (incoming.folderMoves !== undefined) sections.folderMoves = movesSection(incoming.folderMoves);
  if (incoming.theme !== undefined) sections.theme = themeSection(incoming.theme);
  if (incoming.shortcuts !== undefined) sections.shortcuts = shortcutsSection(incoming.shortcuts);
  if (incoming.models !== undefined) sections.models = modelsSection(incoming.models);
  if (!Object.keys(sections).length) throw new Error("文件中没有可导入的设置。");
  return sections;
}

export function exportSettingsFile(library: PortableLibrarySettings, libraryId: string, targets: FolderMoveShortcutTarget[],
  selected: SectionId[], storage: SettingsReader): string {
  const sections: PortableSections = {};
  if (selected.includes("library")) sections.library = librarySection(library);
  if (selected.includes("folderMoves")) {
    sections.folderMoves = loadFolderMoveShortcutBindings(libraryId, storage).map(binding => {
      const target = targets.find(folder => folder.operation === binding.operation && folder.folderId === binding.folderId);
      const path = target?.path ?? null;
      const ambiguous = path && targets.filter(folder => folder.operation === binding.operation && samePath(folder.path, path)).length > 1;
      return { operation: binding.operation, path, shortcut: binding.shortcut, ...(ambiguous ? { ambiguous: true as const } : {}) };
    });
  }
  if (selected.includes("theme")) sections.theme = themeSection(loadThemePreferences(storage));
  if (selected.includes("shortcuts")) sections.shortcuts = shortcutsSection(loadShortcutPreferences(storage));
  if (selected.includes("models")) {
    const raw = storage.getItem(AI_SETTINGS_STORAGE_KEY);
    sections.models = modelsSection(migrateOllamaSettings(raw ? object(JSON.parse(raw)) : null, null), true);
  }
  const json = JSON.stringify({ format: "thoughtrail-library-settings", version: 1, sections }, null, 2);
  readSettingsFile(json);
  return json;
}

/** An ID from the source library is never consulted, including when both libraries happen to use it. */
export function matchFolders(rows: PortableBinding[], targets: FolderMoveShortcutTarget[]): string[] {
  return rows.map(row => {
    if (!row.path || row.ambiguous) return "";
    const matches = targets.filter(target => target.operation === row.operation && samePath(target.path, row.path));
    return matches.length === 1 ? matches[0].folderId : "";
  });
}

interface Difference { label: string; before: string; after: string }
export interface LocalWrite { key: string; before: string | null; after: string }
export interface SettingsPlan {
  differences: Difference[];
  errors: string[];
  writes: LocalWrite[];
  guard: { key: string; value: string | null }[];
  change: { expected: PortableLibrarySettings; value: PortableLibrarySettings } | null;
  targets: { folderId: string; operation: FolderMoveShortcutOperation; path: string[] }[];
  changedGlobalShortcuts: string[];
}

export function buildSettingsPlan(library: PortableLibrarySettings, sections: PortableSections, selected: SectionId[],
  libraryId: string, targets: FolderMoveShortcutTarget[], mappedIds: string[], storage: SettingsReader): SettingsPlan {
  const plan: SettingsPlan = { differences: [], writes: [], guard: [], errors: [], change: null, targets: [], changedGlobalShortcuts: [] };
  const describe = (field: string, value: unknown) => {
    if (field === "snapshotLimitBytes") return String(Number(value) / 1048576) + " MiB";
    if (typeof value === "boolean") return value ? "开启" : "关闭";
    if (typeof value === "string" && Object.hasOwn(sortNames, value)) return sortNames[value as DocumentSortMode];
    return value === "" || value == null ? "未设置" : String(value);
  };
  function diff(field: string, label: string, before: unknown, after: unknown) {
    if (before !== after) plan.differences.push({ label, before: describe(field, before), after: describe(field, after) });
  }
  function queue(key: string, before: string | null, value: unknown) {
    const after = JSON.stringify(value);
    if (before !== after) plan.writes.push({ key, before, after });
  }
  function guard(key: string) {
    const value = storage.getItem(key);
    plan.guard.push({ key, value });
    return value;
  }
  const incomingLibrary = selected.includes("library") && sections.library;
  if (incomingLibrary) {
    plan.change = { expected: library, value: incomingLibrary };
    for (const field of Object.keys(libraryNames) as (keyof PortableLibrarySettings)[]) {
      diff(field, libraryNames[field], library[field], incomingLibrary[field]);
    }
  }
  if (selected.includes("theme") && sections.theme) {
    const raw = guard(THEME_PREFERENCES_KEY);
    const current = loadThemePreferences(storage);
    for (const key of themeFields) diff(key, themeNames[key], current[key], sections.theme[key]);
    if (themeFields.some(key => current[key] !== sections.theme![key])) queue(THEME_PREFERENCES_KEY, raw, sections.theme);
  }
  if (selected.includes("models") && sections.models) {
    const raw = guard(AI_SETTINGS_STORAGE_KEY);
    const stored = raw ? object(JSON.parse(raw)) : {};
    const current = migrateOllamaSettings(stored, null);
    const fields = Object.keys(sections.models) as (keyof PortableModels)[];
    for (const key of fields) diff(key, modelNames[key], current[key], sections.models[key]);
    if (fields.some(key => current[key] !== sections.models![key])) {
      queue(AI_SETTINGS_STORAGE_KEY, raw, { ...stored, ...sections.models });
    }
  }
  const moves = selected.includes("folderMoves") && sections.folderMoves;
  const shortcuts = selected.includes("shortcuts") && sections.shortcuts;
  if (moves || shortcuts) {
    const key = folderMoveStorageKey(libraryId);
    const [rawMoves, rawShortcuts] = [guard(key), guard(SHORTCUT_STORAGE_KEY)];
    const currentShortcuts = loadShortcutPreferences(storage);
    const nextShortcuts = { ...currentShortcuts, ...(shortcuts || {}) };
    if (shortcuts) {
      const n = plan.differences.length;
      for (const { id, label } of SHORTCUT_DEFINITIONS) {
        if (Object.hasOwn(shortcuts, id) && currentShortcuts[id] !== nextShortcuts[id]) {
          diff(id, label, currentShortcuts[id], nextShortcuts[id]);
          plan.changedGlobalShortcuts.push(nextShortcuts[id]);
          if (storage.otherFolderShortcuts?.has(nextShortcuts[id])) plan.errors.push(label + "：与另一个库的文件夹移动快捷键冲突");
        }
      }
      if (n !== plan.differences.length) {
        const stored = rawShortcuts ? object(JSON.parse(rawShortcuts)) : {};
        queue(SHORTCUT_STORAGE_KEY, rawShortcuts, { ...stored, ...shortcuts });
      }
      const issues = validateShortcutPreferences(nextShortcuts);
      for (const [id, error] of Object.entries(issues)) plan.errors.push((SHORTCUT_DEFINITIONS.find(s => s.id === id)?.label ?? "快捷键") + "：" + error);
    }
    const bindings = loadFolderMoveShortcutBindings(libraryId, storage);
    const next = new Map(bindings.map(binding => [getFolderMoveShortcutId(binding), binding]));
    if (moves) {
      const used = new Set<string>();
      const n = plan.differences.length;
      moves.forEach((move, index) => {
        if (!mappedIds[index]) return;
        const target = targets.find(t => t.operation === move.operation && t.folderId === mappedIds[index]);
        if (!target?.path) { plan.errors.push("所选文件夹已变化，请重新匹配。"); return; }
        const id = getFolderMoveShortcutId(target);
        if (used.has(id)) { plan.errors.push("多条快捷键映射到同一个文件夹：" + target.label); return; }
        used.add(id);
        plan.targets.push({ folderId: target.folderId, operation: target.operation, path: [...target.path] });
        const binding: FolderMoveShortcutBinding = { libraryId, folderId: target.folderId, operation: target.operation, shortcut: move.shortcut };
        diff("folder", target.label, next.get(id)?.shortcut, binding.shortcut);
        next.set(id, binding);
      });
      if (next.size > 256) plan.errors.push("此库最多可保存 256 条文件夹移动快捷键。");
      if (n !== plan.differences.length) queue(key, rawMoves, { version: 1, libraryId, bindings: [...next.values()] });
    }
    for (const [id, issue] of Object.entries(validateFolderMoveShortcutBindings([...next.values()], nextShortcuts))) {
      const target = targets.find(t => getFolderMoveShortcutId(t) === id);
      plan.errors.push((target?.label ?? "文件夹快捷键") + "：" + issue);
    }
  }
  return plan;
}
