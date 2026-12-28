import { useState } from "react";
import { createRoot } from "react-dom/client";
import { EditorDisplayDialog } from "../../src/components/EditorDisplayDialog";
import { OrganizationSuggestionDialog } from "../../src/components/OrganizationSuggestionDialog";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../../src/utils/editorDisplayPreferences";
import { DEFAULT_THEME_PREFERENCES, themeCssVariables } from "../../src/utils/themePreferences";
import { buildMockDocuments } from "../../src/data/mock";

Object.assign(window, { __TAURI_INTERNALS__: { invoke: async (command: string) => {
  if (command === 'list_local_font_families') return ['Consolas', '宋体', ...Array.from({length: 3261}, (_, i) => `合成字体族 ${i}`)];
  throw new Error(`Unexpected fixture command: ${command}`);
} } });
function Fixture() {
  const [preferences, setPreferences] = useState({ ...DEFAULT_EDITOR_DISPLAY_PREFERENCES, fontFamily: 'custom' as const, customFontName: 'Consolas' });
  return <div style={themeCssVariables(DEFAULT_THEME_PREFERENCES) as React.CSSProperties}>
    {location.search.includes('fonts') ? <EditorDisplayDialog preferences={preferences} onChange={value => setPreferences(value as typeof preferences)}
      themePreferences={DEFAULT_THEME_PREFERENCES} onThemeChange={() => undefined} onClose={() => undefined} /> :
      <OrganizationSuggestionDialog document={buildMockDocuments(1)[0]} providerLabel="合成样本" usesCloud={false}
        candidate={{ documentType: '资料', seriesName: '界面维护验收', tags: Array.from({length: 60}, (_, i) => `建议标签${i}`),
          reason: '这是需要人工核对的整理理由，不能挤压确认操作。'.repeat(100), confidence: 1, model: 'fixture', elapsedMs: 1, inputTruncated: false }}
        generating={false} cancelling={false} applying={false} applicationBlocked={false} error={null} onRetry={() => undefined}
        onCancel={() => undefined} onApply={() => undefined} onReject={() => undefined} onClose={() => undefined} />}
  </div>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
