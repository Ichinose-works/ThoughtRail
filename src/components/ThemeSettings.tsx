import { useEffect, useState, type ReactNode } from "react";
import {
  THEME_PRESETS,
  matchingThemePreset,
  themePreferencesEqual,
  validateThemePreferences,
  type ThemePreferences
} from "../utils/themePreferences";

interface ThemeSettingsProps {
  preferences: ThemePreferences;
  onChange: (preferences: ThemePreferences) => void;
  /** The theme made from a picture stands beside the built-in ones; choosing one of those leaves it. */
  picture?: { tile: ReactNode; on: boolean; onLeave: () => void };
}

const COLOR_FIELDS: ReadonlyArray<{
  key: keyof ThemePreferences;
  label: string;
}> = [
  { key: "accentColor", label: "强调色" },
  { key: "sidebarBackground", label: "目录" },
  { key: "editorBackground", label: "背景" },
  { key: "bodyColor", label: "文字" },
  { key: "selectionBackground", label: "选中" }
];

export function ThemeSettings({ preferences, onChange, picture }: ThemeSettingsProps) {
  // Colours that would leave text unreadable stay here with their reason; the last readable set stays in use.
  const [rejected, setRejected] = useState<ThemePreferences | null>(null);
  useEffect(() => setRejected(null), [preferences]);
  const shown = rejected ?? preferences;
  const issues = rejected ? validateThemePreferences(rejected) : [];
  const presetId = picture?.on ? null : matchingThemePreset(preferences);
  const choose = (next: ThemePreferences) => {
    if (validateThemePreferences(next).length) setRejected(next);
    else { setRejected(null); if (!themePreferencesEqual(next, preferences)) onChange(next); }
  };

  return (
    <section className="theme-settings" aria-label="主题">
      <div className="theme-preset-list" role="group" aria-label="内置主题">
        {THEME_PRESETS.map((preset) => (
          <button
            type="button"
            key={preset.id}
            className={presetId === preset.id ? "is-active" : ""}
            aria-pressed={presetId === preset.id}
            title={preset.description}
            onClick={() => { if (picture?.on) picture.onLeave(); choose({ ...preset.colors }); }}
          >
            <span className="theme-preset-list__sample" aria-hidden="true" style={{ background: preset.colors.editorBackground, color: preset.colors.bodyColor }}>
              <i style={{ background: preset.colors.sidebarBackground }}><b style={{ background: preset.colors.accentColor }} /></i>
              <span>文</span>
            </span>
            <strong>{preset.label}</strong>
          </button>
        ))}
        {picture?.tile}
      </div>
      <details className="theme-custom" open={presetId || picture?.on ? undefined : true}>
        <summary>自定义颜色</summary>
        <div className="theme-color-grid">
          {COLOR_FIELDS.map((field) => (
            <label key={field.key}>
              <input
                type="color"
                value={shown[field.key]}
                aria-label={field.label}
                onChange={(event) => choose({ ...shown, [field.key]: event.target.value })}
              />
              <span>{field.label}</span>
            </label>
          ))}
        </div>
        {issues.length > 0 && (
          <ul className="theme-validation-errors" role="alert">
            {issues.map((issue) => <li key={issue}>{issue}</li>)}
          </ul>
        )}
      </details>
    </section>
  );
}
