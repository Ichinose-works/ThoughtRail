import { expect, it } from "vitest";
import batches from "../../scripts/manual-acceptance/batch-switches.json";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES as defaults, EDITOR_DISPLAY_PREFERENCES_KEY as key, loadEditorDisplayPreferences, persistEditorDisplayPreferences, QUICK_TOOLBAR_ITEMS } from "../utils/editorDisplayPreferences";
import { batchDisplaySettings } from "./batchDisplaySettings";

function memoryStorage() {
  const values = new Map<string, string>();
  return { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}

it("prepares the M28 switches over a personal profile and preserves manual changes across reopening", () => {
  const storage = memoryStorage();
  storage.setItem(key, JSON.stringify({...defaults, quickToolbarHidden: ["history"], fontScale: 1.25}));
  const first = batchDisplaySettings("author", "M28", storage)!;
  const prepared = loadEditorDisplayPreferences(first);
  for (const flag of batches.M28.enabled) expect(prepared[flag as keyof typeof defaults]).toBe(true);
  expect(prepared.quickToolbarHidden).toEqual(["history", "navigation"]);
  expect(prepared.fontScale).toBe(1.25);
  persistEditorDisplayPreferences({...prepared, showDraftTitles:false, quickToolbarHidden:["history"]}, first);
  const reopened = loadEditorDisplayPreferences(batchDisplaySettings("author", "M28", storage));
  expect(reopened.showDraftTitles).toBe(false);
  expect(reopened.quickToolbarHidden).toEqual(["history"]);
  expect(loadEditorDisplayPreferences(storage).collapseOnLocate).toBe(false);
  expect(loadEditorDisplayPreferences(storage).quickToolbarHidden).toEqual(["history"]);
  expect(loadEditorDisplayPreferences(batchDisplaySettings("another", "M28", storage)).showDraftTitles).toBe(true);
});

it("only registers boolean display options and supported toolbar items", () => {
  for (const batch of Object.values(batches)) {
    const disabled: string[] = "disabled" in batch ? batch.disabled : [];
    for (const name of [...batch.enabled, ...disabled]) expect(typeof defaults[name as keyof typeof defaults]).toBe("boolean");
    for (const name of batch.hiddenQuickTools) expect(QUICK_TOOLBAR_ITEMS.some(item => item.id === name)).toBe(true);
  }
  expect(batchDisplaySettings("author", "unregistered", memoryStorage())).toBeUndefined();
});

it("keeps M29's pinned history choice separate from the user's regular toolbar", () => {
  const storage = memoryStorage();
  storage.setItem(key, JSON.stringify({...defaults, showDraftTitles: false, quickToolbarHidden: ["transfer"]}));
  const profile = batchDisplaySettings("daily", "M29", storage)!;
  const prepared = loadEditorDisplayPreferences(profile);
  expect(prepared.showDraftTitles).toBe(true);
  expect(prepared.quickToolbarHidden).toEqual(["transfer", "history", "navigation"]);
  persistEditorDisplayPreferences({...prepared, quickToolbarHidden: ["transfer", "navigation"]}, profile);
  const reopened = loadEditorDisplayPreferences(batchDisplaySettings("daily", "M29", storage));
  expect(reopened.quickToolbarHidden).toEqual(["transfer", "navigation"]);
  const regular = loadEditorDisplayPreferences(storage);
  expect(regular.quickToolbarHidden).toEqual(["transfer"]);
  expect(regular.showDraftTitles).toBe(false);
});

it("keeps a fresh installation's hidden tools alongside the current batch examples", () => {
  const profile = batchDisplaySettings("fresh", "M29", memoryStorage());
  const actual = loadEditorDisplayPreferences(profile).quickToolbarHidden;
  expect(new Set(actual)).toEqual(new Set([...(defaults.quickToolbarHidden ?? []), ...batches.M29.hiddenQuickTools]));
});

it("starts M36 with proposed titles hidden and keeps the author's choice in that library only", () => {
  const storage = memoryStorage();
  storage.setItem(key, JSON.stringify({...defaults, showDraftTitles: true}));
  const profile = batchDisplaySettings("author", "M36", storage)!;
  const prepared = loadEditorDisplayPreferences(profile);
  expect(prepared.showDraftTitles).toBe(false);
  expect(prepared.multiTabEnabled).toBe(true);
  persistEditorDisplayPreferences({...prepared, showDraftTitles: true}, profile);
  expect(loadEditorDisplayPreferences(batchDisplaySettings("author", "M36", storage)).showDraftTitles).toBe(true);
  expect(loadEditorDisplayPreferences(batchDisplaySettings("another", "M36", storage)).showDraftTitles).toBe(false);
  expect(loadEditorDisplayPreferences(storage).showDraftTitles).toBe(true);
});
