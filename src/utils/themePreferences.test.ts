import { describe, expect, it } from "vitest";
import {
  DEFAULT_THEME_PREFERENCES,
  THEME_PREFERENCES_KEY,
  THEME_PRESETS,
  loadThemePreferences,
  matchingThemePreset,
  parseThemePreferences,
  persistThemePreferences,
  themeContrastRatio,
  themeCssVariables,
  themePreferencesFromStorageChange,
  validateThemePreferences
} from "./themePreferences";

function memoryStorage(initialValue: string | null = null) {
  const values = new Map<string, string>();
  if (initialValue !== null) values.set(THEME_PREFERENCES_KEY, initialValue);
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    value: () => values.get(THEME_PREFERENCES_KEY) ?? null
  };
}

describe("theme preferences", () => {
  it("keeps every built-in preset above the text contrast floor", () => {
    for (const preset of THEME_PRESETS) {
      expect(validateThemePreferences(preset.colors), preset.label).toEqual([]);
      expect(themeContrastRatio(preset.colors.bodyColor, preset.colors.editorBackground)).toBeGreaterThanOrEqual(4.5);
      expect(themeContrastRatio(preset.colors.bodyColor, preset.colors.selectionBackground)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("rejects unreadable or damaged saved themes and falls back to prototype B", () => {
    expect(parseThemePreferences("not-json")).toEqual(DEFAULT_THEME_PREFERENCES);
    expect(parseThemePreferences(JSON.stringify({
      ...DEFAULT_THEME_PREFERENCES,
      bodyColor: "#ffffff",
      editorBackground: "#ffffff"
    }))).toEqual(DEFAULT_THEME_PREFERENCES);
    expect(parseThemePreferences(JSON.stringify({
      ...DEFAULT_THEME_PREFERENCES,
      sidebarBackground: "transparent"
    }))).toEqual(DEFAULT_THEME_PREFERENCES);
  });

  it("round-trips a valid custom theme without involving the vault", () => {
    const storage = memoryStorage();
    const custom = {
      ...DEFAULT_THEME_PREFERENCES,
      accentColor: "#476f78"
    };
    persistThemePreferences(custom, storage);

    expect(loadThemePreferences(storage)).toEqual(custom);
    expect(JSON.parse(storage.value() ?? "")).toEqual(custom);
    expect(matchingThemePreset(custom)).toBeNull();
    expect(matchingThemePreset(DEFAULT_THEME_PREFERENCES)).toBe("prototype-b");
  });

  it("reproduces the historical prototype B role table exactly", () => {
    const variables = themeCssVariables(DEFAULT_THEME_PREFERENCES);

    expect(variables["--accent"]).toBe(DEFAULT_THEME_PREFERENCES.accentColor);
    expect(variables["--sidebar"]).toBe(DEFAULT_THEME_PREFERENCES.sidebarBackground);
    expect(variables["--editor-background"]).toBe(DEFAULT_THEME_PREFERENCES.editorBackground);
    expect(variables["--body-color"]).toBe(DEFAULT_THEME_PREFERENCES.bodyColor);
    expect(variables["--selection"]).toBe(DEFAULT_THEME_PREFERENCES.selectionBackground);
    expect(variables["--canvas"]).toBe("#e8e9ed");
    expect(variables["--toolbar-background"]).toBe("#f7f7f9");
    expect(variables["--toolbar-text"]).toBe("#686c78");
    expect(variables["--dialog-background"]).toBe(DEFAULT_THEME_PREFERENCES.editorBackground);
    expect(variables["--dialog-text"]).toBe(DEFAULT_THEME_PREFERENCES.bodyColor);
    expect(variables["--surface-raised"]).toBe("#ffffff");
    expect(variables["--folder-focus-background"]).toBe("#3b4152");
    expect(variables["--active-document-background"]).toBe("#343947");
    expect(variables["--multi-select-background"]).toBe("#454955");
    expect(variables["--keyboard-focus"]).toBe("#d98a3d");
    expect(themeContrastRatio(variables["--accent-strong"], DEFAULT_THEME_PREFERENCES.editorBackground)).toBeGreaterThanOrEqual(4.5);
    expect(themeContrastRatio(variables["--accent-contrast"], DEFAULT_THEME_PREFERENCES.accentColor)).toBeGreaterThanOrEqual(4.5);
    expect(themeContrastRatio(variables["--text-secondary"], variables["--surface-primary"])).toBeGreaterThanOrEqual(4.5);
  });

  it("derives different toolbar, dialog and folder focus colors for every preset", () => {
    const tokenSets = THEME_PRESETS.map((preset) => themeCssVariables(preset.colors));

    expect(new Set(tokenSets.map((tokens) => tokens["--toolbar-background"])).size).toBe(THEME_PRESETS.length);
    expect(new Set(tokenSets.map((tokens) => tokens["--toolbar-text"])).size).toBe(THEME_PRESETS.length);
    expect(new Set(tokenSets.map((tokens) => tokens["--dialog-background"])).size).toBe(THEME_PRESETS.length);
    expect(new Set(tokenSets.map((tokens) => tokens["--folder-focus-background"])).size).toBe(THEME_PRESETS.length);
  });

  it("does not let a custom accent color tint large sidebar state backgrounds", () => {
    const first = themeCssVariables({ ...DEFAULT_THEME_PREFERENCES, accentColor: "#476f78" });
    const second = themeCssVariables({ ...DEFAULT_THEME_PREFERENCES, accentColor: "#925216" });

    expect(first["--folder-focus-background"]).toBe(second["--folder-focus-background"]);
    expect(first["--active-document-background"]).toBe(second["--active-document-background"]);
    expect(first["--multi-select-background"]).toBe(second["--multi-select-background"]);
    expect(first["--keyboard-focus"]).not.toBe(second["--keyboard-focus"]);
  });

  it("accepts only this preference key when synchronizing another full window", () => {
    const serialized = JSON.stringify(THEME_PRESETS[2].colors);

    expect(themePreferencesFromStorageChange("unrelated", serialized)).toBeNull();
    expect(themePreferencesFromStorageChange(THEME_PREFERENCES_KEY, null)).toBeNull();
    expect(themePreferencesFromStorageChange(THEME_PREFERENCES_KEY, serialized)).toEqual(
      THEME_PRESETS[2].colors
    );
  });
});
