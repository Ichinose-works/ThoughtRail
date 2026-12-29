import type { EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { SettingsGroup, ToggleRow } from "./SettingsRows";

/** What the editor does while writing. */
export function WritingSettings({ preferences, onChange, more = false }: {
  preferences: EditorDisplayPreferences;
  onChange: (preferences: EditorDisplayPreferences) => void;
  /** The rarely changed half, for the folded part of the page. */
  more?: boolean;
}) {
  if (more) return <>
    <SettingsGroup title="编辑">
      <ToggleRow label="高亮与选区相同的文字" checked={preferences.highlightMatchingSelection === true}
        onToggle={() => onChange({ ...preferences, highlightMatchingSelection: !preferences.highlightMatchingSelection })} />
    </SettingsGroup>
    <SettingsGroup title="专注">
      <ToggleRow label="显示标题" checked={preferences.quickIdeaTitleVisible}
        onToggle={() => onChange({ ...preferences, quickIdeaTitleVisible: !preferences.quickIdeaTitleVisible })} />
      <ToggleRow label="滚动时显示顶部分隔线" checked={preferences.quickIdeaTopDividerVisible}
        onToggle={() => onChange({ ...preferences, quickIdeaTopDividerVisible: !preferences.quickIdeaTopDividerVisible })} />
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
