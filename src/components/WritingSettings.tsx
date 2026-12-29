import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, QUICK_TOOLBAR_ITEMS, type EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { SettingsGroup, ToggleRow } from "./SettingsRows";

/** What the editor does while writing, and which tools stay on the toolbar. */
export function WritingSettings({ preferences, onChange, more = false }: {
  preferences: EditorDisplayPreferences;
  onChange: (preferences: EditorDisplayPreferences) => void;
  /** The rarely changed half, for the folded part of the page. */
  more?: boolean;
}) {
  const hidden = preferences.quickToolbarHidden ?? [];
  const defaults = DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden ?? [];
  const untouched = hidden.length === defaults.length && defaults.every(id => hidden.includes(id));
  if (more) return <>
    <SettingsGroup title="编辑">
      <ToggleRow label="高亮与选区相同的文字" checked={preferences.highlightMatchingSelection === true}
        onToggle={() => onChange({ ...preferences, highlightMatchingSelection: !preferences.highlightMatchingSelection })} />
    </SettingsGroup>
    <SettingsGroup title="专注">
      <ToggleRow label="显示小标题" checked={preferences.quickIdeaTitleVisible}
        onToggle={() => onChange({ ...preferences, quickIdeaTitleVisible: !preferences.quickIdeaTitleVisible })} />
      <ToggleRow label="滚动时显示顶部分隔线" checked={preferences.quickIdeaTopDividerVisible}
        onToggle={() => onChange({ ...preferences, quickIdeaTopDividerVisible: !preferences.quickIdeaTopDividerVisible })} />
    </SettingsGroup>
    <SettingsGroup title="工具栏">
      <section className="settings-inline-section toolbar-choices" role="group" aria-label="工具栏上的按钮">
        <div>{QUICK_TOOLBAR_ITEMS.map(({ id, label }) => <button type="button" key={id} aria-pressed={!hidden.includes(id)}
          onClick={() => onChange({ ...preferences, quickToolbarHidden: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] })}>{label}</button>)}</div>
        <button type="button" disabled={untouched} onClick={() => onChange({ ...preferences, quickToolbarHidden: defaults })}>恢复默认</button>
      </section>
    </SettingsGroup>
  </>;
  return <>
    <SettingsGroup title="编辑">
      <ToggleRow label="自动补全" tip="配对符号、包裹选区，换行后延续列表" checked={preferences.autoCompletion !== false}
        onToggle={() => onChange({ ...preferences, autoCompletion: preferences.autoCompletion === false })} />
      <ToggleRow label="显示字数" checked={preferences.wordCountVisible !== false}
        onToggle={() => onChange({ ...preferences, wordCountVisible: preferences.wordCountVisible === false })} />
    </SettingsGroup>
  </>;
}
