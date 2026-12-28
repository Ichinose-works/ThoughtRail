import { measuredInvoke as invoke } from "./diagnostics";
import { broadcastVaultChange } from "./windowing";
import { signalSettingChange } from "./settingsSync";
import { AI_SETTINGS_STORAGE_KEY } from "../utils/aiSettings";
import { DEFAULT_THEME_PREFERENCES, THEME_PREFERENCES_KEY } from "../utils/themePreferences";
import {
  folderMoveStorageKey, getFolderMoveShortcutId, loadFolderMoveShortcutBindings, SHORTCUT_DEFINITIONS, SHORTCUT_STORAGE_KEY,
  type FolderMoveShortcutBinding
} from "../utils/shortcutPreferences";
import type { PortableLibrarySettings, SettingsPlan, SettingsReader } from "../utils/librarySettingsTransfer";

interface Snapshot { settings: PortableLibrarySettings; lastImportId: string }
const readNative = (libraryId: string) => invoke<Snapshot>("read_portable_library_settings", { libraryId });
export const chooseSettingsFile = () => invoke<string | null>("choose_library_settings_file");
export const saveSettingsFile = (libraryId: string, contents: string) => invoke<boolean>("save_library_settings_file", { libraryId, contents });
const journalKey = (id: string) => "thoughtrail.settings-import.pending." + encodeURIComponent(id);
const modelFields = ["titleProvider", "titleModel", "polishProvider", "polishModel", "organizationProvider", "organizationModel", "embeddingModel"];

type ObjectScope = "theme" | "shortcuts" | "models";
interface SavedField { name: string; before?: unknown; after: unknown }
type UndoEntry =
  | { scope: ObjectScope; absent: boolean; fields: SavedField[] }
  | { scope: "folderMoves"; absent: boolean; bindings: { before?: FolderMoveShortcutBinding; after: FolderMoveShortcutBinding }[] };
interface Journal { version: 1; libraryId: string; requestId: string; committed?: boolean; undo: UndoEntry[] }

const scopeKey: Record<ObjectScope, string> = { theme: THEME_PREFERENCES_KEY, shortcuts: SHORTCUT_STORAGE_KEY, models: AI_SETTINGS_STORAGE_KEY };
function allowedFields(scope: ObjectScope): string[] {
  if (scope === "theme") return Object.keys(DEFAULT_THEME_PREFERENCES);
  if (scope === "models") return modelFields;
  return SHORTCUT_DEFINITIONS.map(item => item.id);
}
function fields(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  const value = JSON.parse(raw);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("本机设置格式无效。");
  return value;
}
function storageEvent(key: string, storage: Storage) {
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: storage.getItem(key) }));
}
function otherFolderShortcuts(libraryId: string, storage: Storage) {
  const used = new Set<string>();
  const prefix = folderMoveStorageKey("");
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix) || key === folderMoveStorageKey(libraryId)) continue;
    let id: string;
    try { id = decodeURIComponent(key.slice(prefix.length)); } catch { continue; }
    for (const binding of loadFolderMoveShortcutBindings(id, storage)) used.add(binding.shortcut);
  }
  return used;
}
function entriesForRollback(libraryId: string, plan: SettingsPlan): UndoEntry[] {
  return plan.writes.map(write => {
    const absent = write.before === null;
    if (write.key === folderMoveStorageKey(libraryId)) {
      const read = (raw: string | null) => loadFolderMoveShortcutBindings(libraryId, { getItem: () => raw });
      const before = new Map(read(write.before).map(binding => [getFolderMoveShortcutId(binding), binding]));
      return { scope: "folderMoves", absent, bindings: read(write.after).flatMap(after => {
        const previous = before.get(getFolderMoveShortcutId(after));
        return previous?.shortcut === after.shortcut ? [] : [{ before: previous, after }];
      }) };
    }
    const scope = (Object.keys(scopeKey) as ObjectScope[]).find(name => scopeKey[name] === write.key);
    if (!scope) throw Error("未知的设置类别。");
    const before = fields(write.before);
    const after = fields(write.after);
    return { scope, absent, fields: allowedFields(scope).filter(name => Object.hasOwn(after, name) && before[name] !== after[name])
      .map(name => ({ name, before: before[name], after: after[name] })) };
  });
}

// Only reverse fields still equal to this import. Other windows can change unrelated options (including
// saved prompts) while the database is acknowledging the transaction.
function rollback(journal: Journal, storage: Storage) {
  for (const entry of [...journal.undo].reverse()) {
    if (entry.scope === "folderMoves") {
      const key = folderMoveStorageKey(journal.libraryId);
      const bindings = new Map(loadFolderMoveShortcutBindings(journal.libraryId, storage).map(binding => [getFolderMoveShortcutId(binding), binding]));
      let changed = false;
      for (const { before, after } of entry.bindings) {
        const id = getFolderMoveShortcutId(after);
        if (after.libraryId !== journal.libraryId || bindings.get(id)?.shortcut !== after.shortcut) continue;
        if (before && before.libraryId === journal.libraryId && getFolderMoveShortcutId(before) === id) bindings.set(id, before);
        else bindings.delete(id);
        changed = true;
      }
      if (!changed) continue;
      if (entry.absent && !bindings.size) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify({ version: 1, libraryId: journal.libraryId, bindings: [...bindings.values()] }));
      storageEvent(key, storage);
    } else {
      if (!Object.hasOwn(scopeKey, entry.scope)) throw Error("导入恢复记录中含有未知类别。");
      const key = scopeKey[entry.scope];
      const object = fields(storage.getItem(key));
      let changed = false;
      for (const field of entry.fields) {
        if (!allowedFields(entry.scope).includes(field.name) || object[field.name] !== field.after) continue;
        if (field.before === undefined) delete object[field.name];
        else object[field.name] = field.before;
        changed = true;
      }
      if (!changed) continue;
      if (entry.absent && !Object.keys(object).length) {
        if (entry.scope === "theme") {
          storage.setItem(key, JSON.stringify(DEFAULT_THEME_PREFERENCES));
          storageEvent(key, storage);
        }
        storage.removeItem(key);
      }
      else storage.setItem(key, JSON.stringify(object));
      storageEvent(key, storage);
    }
  }
  storage.removeItem(journalKey(journal.libraryId));
}

// The database receipt stays in SQLite until the undo fields have been replaced by a durable
// completion marker. Either operation may be interrupted, including between two application runs.
async function finish(journal: Journal, storage: Storage) {
  const key = journalKey(journal.libraryId);
  storage.setItem(key, JSON.stringify({ ...journal, committed: true, undo: [] }));
  await invoke("finish_library_settings_import", { libraryId: journal.libraryId, requestId: journal.requestId });
  storage.removeItem(key);
}

async function recover(libraryId: string, storage: Storage): Promise<"committed" | "rolled-back" | null> {
  const raw = storage.getItem(journalKey(libraryId));
  if (!raw) return null;
  const journal: Journal = JSON.parse(raw);
  if (journal?.version !== 1 || journal.libraryId !== libraryId || !Array.isArray(journal.undo) || journal.undo.length > 4 ||
    typeof journal.requestId !== "string") throw Error("库设置导入恢复记录无效。");
  if (journal.committed || (await readNative(libraryId)).lastImportId === journal.requestId) {
    await finish(journal, storage);
    return "committed";
  }
  rollback(journal, storage);
  return "rolled-back";
}

let fallbackLock: Promise<void> = Promise.resolve();
async function withImportLock<T>(action: () => Promise<T>): Promise<T> {
  if (navigator.locks) return await navigator.locks.request("thoughtrail.settings-import", action);
  const result = fallbackLock.then(action);
  fallbackLock = result.then(() => {}, () => {});
  return result;
}

export function notifyImportedLibrarySettings(libraryId: string) {
  for (const topic of ["folder-order", "snapshot-limit"]) {
    const key = "thoughtrail.settings." + topic + "." + libraryId;
    signalSettingChange(key);
    storageEvent(key, window.localStorage);
  }
  return broadcastVaultChange(null, "library");
}

export async function recoverLibrarySettingsImport(libraryId: string, storage = window.localStorage) {
  if (!storage.getItem(journalKey(libraryId))) return;
  const result = await withImportLock(() => recover(libraryId, storage));
  if (result) await notifyImportedLibrarySettings(libraryId);
}

export async function previewLocalSettings(libraryId: string, storage = window.localStorage) {
  return withImportLock(async () => {
    await recover(libraryId, storage);
    const { settings } = await readNative(libraryId);
    const values = new Map([...Object.values(scopeKey), folderMoveStorageKey(libraryId)].map(key => [key, storage.getItem(key)]));
    const reader: SettingsReader = { getItem: key => values.get(key) ?? null, otherFolderShortcuts: otherFolderShortcuts(libraryId, storage) };
    return { library: settings, reader };
  });
}

export async function applySettingsPlan(libraryId: string, plan: SettingsPlan, storage = window.localStorage) {
  if (plan.errors.length) throw Error(plan.errors.join(" "));
  await withImportLock(async () => {
    await recover(libraryId, storage);
    const check = (key: string, expected: string | null) => {
      if (storage.getItem(key) !== expected) throw Error("预览后偏好已变化，请重新预览。");
    };
    for (const guard of plan.guard) check(guard.key, guard.value);
    if (plan.changedGlobalShortcuts.length) {
      const used = otherFolderShortcuts(libraryId, storage);
      if (plan.changedGlobalShortcuts.some(key => used.has(key))) throw Error("另一个库已使用所选快捷键，请重新预览。");
    }
    const journal: Journal = { version: 1, libraryId, requestId: crypto.randomUUID(), undo: entriesForRollback(libraryId, plan) };
    storage.setItem(journalKey(libraryId), JSON.stringify(journal));
    let sent = false;
    try {
      for (const write of plan.writes) {
        check(write.key, write.before);
        storage.setItem(write.key, write.after);
      }
      sent = true;
      await invoke("apply_portable_library_settings", { libraryId, requestId: journal.requestId, change: plan.change, targets: plan.targets });
    } catch (error) {
      // A transport failure can occur after SQLite committed. Read the durable receipt before
      // touching either store; if the window is already gone, startup can make the same decision.
      if (!sent || (await readNative(libraryId)).lastImportId !== journal.requestId) {
        rollback(journal, storage);
        throw error;
      }
    }
    for (const write of plan.writes) storageEvent(write.key, storage);
    await finish(journal, storage);
  });
}
