import { useEffect, useMemo, useState, type CSSProperties } from "react";
import {
  DEFAULT_THEME_PREFERENCES,
  SIDEBAR_TEXT_COLOR,
  THEME_PRESETS,
  matchingThemePreset,
  themeContrastRatio,
  themeCssVariables,
  themePreferencesEqual,
  validateThemePreferences,
  type ThemePreferences
} from "../utils/themePreferences";

interface ThemeSettingsProps {
  preferences: ThemePreferences;
  onChange: (preferences: ThemePreferences) => void;
}

const COLOR_FIELDS: ReadonlyArray<{
  key: keyof ThemePreferences;
  label: string;
}> = [
  { key: "accentColor", label: "强调色" },
  { key: "sidebarBackground", label: "左侧栏背景" },
  { key: "editorBackground", label: "编辑区与界面背景" },
  { key: "bodyColor", label: "正文与界面文字" },
  { key: "selectionBackground", label: "选中背景" }
];

export function ThemeSettings({ preferences, onChange }: ThemeSettingsProps) {
  const [draft, setDraft] = useState<ThemePreferences>({ ...preferences });
  useEffect(() => setDraft({ ...preferences }), [preferences]);

  const issues = useMemo(() => validateThemePreferences(draft), [draft]);
  const presetId = matchingThemePreset(draft);
  const dirty = !themePreferencesEqual(draft, preferences);
  const previewStyle = themeCssVariables(draft) as CSSProperties;
  const bodyContrast = themeContrastRatio(draft.bodyColor, draft.editorBackground);
  const selectionContrast = themeContrastRatio(draft.bodyColor, draft.selectionBackground);
  const sidebarContrast = themeContrastRatio(SIDEBAR_TEXT_COLOR, draft.sidebarBackground);

  return (
    <section className="theme-settings" aria-labelledby="theme-settings-title">
      <div className="theme-settings__heading">
        <div>
          <strong id="theme-settings-title">主题颜色</strong>
          <span>内置主题使用固定的完整角色色表；自定义颜色会保守派生工具栏、表面与状态色，错误、冲突和红绿差异继续使用固定安全色。</span>
        </div>
        <span>{presetId ? THEME_PRESETS.find((preset) => preset.id === presetId)?.label : "自定义"}</span>
      </div>

      <div className="theme-preset-list" role="group" aria-label="内置主题预设">
        {THEME_PRESETS.map((preset) => (
          <button
            type="button"
            key={preset.id}
            className={presetId === preset.id ? "is-active" : ""}
            aria-pressed={presetId === preset.id}
            onClick={() => setDraft({ ...preset.colors })}
          >
            <span className="theme-preset-list__swatches" aria-hidden="true">
              <i style={{ background: preset.colors.sidebarBackground }} />
              <i style={{ background: preset.colors.editorBackground }} />
              <i style={{ background: preset.colors.accentColor }} />
            </span>
            <strong>{preset.label}</strong>
            <small>{preset.description}</small>
          </button>
        ))}
      </div>

      <div className="theme-color-grid">
        {COLOR_FIELDS.map((field) => (
          <label key={field.key}>
            <span>{field.label}</span>
            <input
              type="color"
              value={draft[field.key]}
              aria-label={field.label}
              onChange={(event) => setDraft((current) => ({
                ...current,
                [field.key]: event.target.value
              }))}
            />
            <code>{draft[field.key].toUpperCase()}</code>
          </label>
        ))}
      </div>

      <div className="theme-live-preview" style={previewStyle} aria-label="主题设置预览">
        <aside>
          <strong>ThoughtRail</strong>
          <span>普通文件夹</span>
          <b>当前文件夹</b>
          <span className="is-active-document">活动文档</span>
          <span className="is-multi-selected">多选文档</span>
        </aside>
        <div className="theme-live-preview__main">
          <header>
            <span>单篇　 一图流</span>
            <b>历史　AI　设置</b>
          </header>
          <article>
            <small>实时预览</small>
            <h4>让想法沿轨道自然生长</h4>
            <p>正文颜色与编辑区背景保持清晰，<mark>选中文字也继续可读</mark>。</p>
          </article>
          <footer>
            <span>确认应用这项修改？</span>
            <button type="button" tabIndex={-1}>确认</button>
          </footer>
        </div>
      </div>

      <div className="theme-contrast-status" aria-live="polite">
        <span className={bodyContrast >= 4.5 ? "is-valid" : "is-invalid"}>正文 {bodyContrast.toFixed(1)}:1</span>
        <span className={selectionContrast >= 4.5 ? "is-valid" : "is-invalid"}>选区 {selectionContrast.toFixed(1)}:1</span>
        <span className={sidebarContrast >= 4.5 ? "is-valid" : "is-invalid"}>侧栏 {sidebarContrast.toFixed(1)}:1</span>
        <small>文字对比度最低要求 4.5:1</small>
      </div>
      {issues.length > 0 && (
        <ul className="theme-validation-errors" role="alert">
          {issues.map((issue) => <li key={issue}>{issue}</li>)}
        </ul>
      )}

      <div className="theme-settings__actions">
        <button
          type="button"
          disabled={themePreferencesEqual(preferences, DEFAULT_THEME_PREFERENCES)}
          onClick={() => {
            setDraft({ ...DEFAULT_THEME_PREFERENCES });
            onChange({ ...DEFAULT_THEME_PREFERENCES });
          }}
        >
          恢复默认主题
        </button>
        <button
          type="button"
          className="is-primary"
          disabled={!dirty || issues.length > 0}
          onClick={() => onChange({ ...draft })}
        >
          应用主题
        </button>
      </div>
    </section>
  );
}
