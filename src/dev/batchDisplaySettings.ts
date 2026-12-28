import batches from "../../scripts/manual-acceptance/batch-switches.json";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, EDITOR_DISPLAY_PREFERENCES_KEY as displayKey } from "../utils/editorDisplayPreferences";

/** `enabled` switches start on and `disabled` ones off in the acceptance library, until the author changes them there. */
interface BatchSwitches { enabled: string[]; disabled?: string[]; hiddenQuickTools: string[] }
const registry: Record<string, BatchSwitches> = batches;
type StorageAccess = Pick<Storage, "getItem" | "setItem">;

function fields(raw: string | null): Record<string, unknown> {
  try { return JSON.parse(raw ?? "{}") ?? {}; } catch { return {}; }
}

function hiddenTools(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [...(DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden ?? [])];
}

// Only the registered features have vault-specific values. All other settings keep
// using the normal application store, including changes from its other windows.
export function batchDisplaySettings(vault: string, batch: string, storage: StorageAccess = localStorage) {
  const switches = registry[batch];
  if (!switches) return undefined;
  const storageKey = "thoughtrail.acceptance.switches." + vault + "." + batch;
  return {
    storageKey,
    getItem(key: string) {
      if (key !== displayKey) return storage.getItem(key);
      const base = fields(storage.getItem(displayKey));
      const choices = fields(storage.getItem(storageKey));
      for (const name of switches.enabled) base[name] = choices[name] ?? true;
      for (const name of switches.disabled ?? []) base[name] = choices[name] ?? false;
      const hidden = new Set(hiddenTools(base.quickToolbarHidden));
      for (const tool of switches.hiddenQuickTools) {
        if (choices["hide." + tool] === false) hidden.delete(tool);
        else hidden.add(tool);
      }
      base.quickToolbarHidden = [...hidden];
      return JSON.stringify(base);
    },
    setItem(key: string, raw: string) {
      if (key !== displayKey) { storage.setItem(key, raw); return; }
      const base = fields(storage.getItem(displayKey));
      const next = fields(raw);
      const choices = fields(storage.getItem(storageKey));
      for (const name of [...switches.enabled, ...switches.disabled ?? []]) {
        choices[name] = next[name] === true;
        if (name in base) next[name] = base[name];
        else delete next[name];
      }
      const hidden = new Set(hiddenTools(next.quickToolbarHidden));
      const original = hiddenTools(base.quickToolbarHidden);
      for (const tool of switches.hiddenQuickTools) {
        choices["hide." + tool] = hidden.has(tool);
        if (original.includes(tool)) hidden.add(tool);
        else hidden.delete(tool);
      }
      next.quickToolbarHidden = [...hidden];
      storage.setItem(storageKey, JSON.stringify(choices));
      storage.setItem(displayKey, JSON.stringify(next));
    }
  };
}
