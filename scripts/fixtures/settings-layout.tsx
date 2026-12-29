import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppSettingsDialog, type AppSettingsSection } from "../../src/components/AppSettingsDialog";
import { EditorDisplayDialog } from "../../src/components/EditorDisplayDialog";
import { ShortcutSettingsDialog } from "../../src/components/ShortcutSettingsDialog";
import { AiSettingsDialog } from "../../src/components/AiSettingsDialog";
import { BackupDialog } from "../../src/components/BackupDialog";
import { WritingSettings } from "../../src/components/WritingSettings";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../../src/utils/editorDisplayPreferences";
import { DEFAULT_SHORTCUT_PREFERENCES } from "../../src/utils/shortcutPreferences";
import { DEFAULT_OLLAMA_SETTINGS } from "../../src/utils/aiSettings";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";

// All data is synthetic; this fixture never connects to a vault, provider or credential store.
const noop = () => undefined;
const longValue = "ThoughtRail_layout_regression_".repeat(12);
const settings = { ...DEFAULT_OLLAMA_SETTINGS, titleProvider: "openai" as const,
  titleModel: "gpt-5", polishModel: longValue, organizationModel: longValue };
function Fixture({ initial, theme }: { initial: AppSettingsSection | null; theme: number }) {
  const [section, setSection] = useState(initial);
  const [preferences, setPreferences] = useState(DEFAULT_EDITOR_DISPLAY_PREFERENCES);
  const [ai, setAi] = useState(settings);
  const back = () => setSection(null);
  const themePreferences = THEME_PRESETS[theme].colors;
  return <div style={themeCssVariables(themePreferences)}>
    <AppSettingsDialog activeSection={section} editorPreferences={preferences}
      writing={<WritingSettings preferences={preferences} onChange={setPreferences} />}
      writingMore={<WritingSettings more preferences={preferences} onChange={setPreferences} />}
      backup={<BackupDialog embedded
        backups={Array.from({ length: 12 }, (_, i) => ({ id: String(i), kind: "migration" as const,
          createdAt: 1788652800000, documentCount: 10000, assetCount: 1000, sizeBytes: 5000000,
          assetSizeBytes: 1000000, schemaVersion: 22, databaseSha256: longValue, periodKey: 20260906,
          fileName: longValue, assetDirectory: null, assetManifestSha256: null }))}
        loading={false} creating={false} verifyingId={null} warning={`备份提醒 ${longValue}`} error={null}
        lastDrill={{ backupId: "0", valid: false, message: `演练反馈 ${longValue}`, documentCount: null, schemaVersion: null }} libraryExportBusy={false}
        libraryExportReport={null} libraryExportError={`导出反馈 ${longValue}`}
        onClose={back} onCreate={noop} onVerify={noop} onOpenDirectory={noop} onExportLibrary={noop} />}
      themePreferences={themePreferences} shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
      aiStatus={longValue} aiHasError backupWarning={`备份提醒 ${longValue}`} documentCount={10000}
      vaultPath={`C:\\验收\\${longValue}\\测试.idea-vault`} libraryName={longValue}
      librarySwitchShortcut="Ctrl+Shift+P" multiTabBusy={false}
      onSectionChange={setSection} onClose={back} onToggleMultiTab={noop}
      onOpenLibrarySwitcher={noop} onCreateLibrary={noop} onRenameLibrary={noop}
      onToggleAutoDiscardDrafts={() => setPreferences(p => ({ ...p, autoDiscardClearedDrafts: !p.autoDiscardClearedDrafts }))}>
      {section === "editor" && <EditorDisplayDialog embedded preferences={preferences}
        themePreferences={themePreferences} onChange={setPreferences} onThemeChange={noop} onClose={back} />}
      {section === "shortcuts" && <ShortcutSettingsDialog embedded preferences={DEFAULT_SHORTCUT_PREFERENCES}
        onClose={back} onSave={back} />}
      {section === "ai" && <AiSettingsDialog embedded settings={ai} models={[]} onPickModel={noop}
        cloudModels={{ openai: [{ name: "gpt-5", displayName: "GPT-5" }, { name: longValue, displayName: longValue }], gemini: [], claude: [] }}
        cloudCredentials={{ openai: false, gemini: false, claude: false }} cloudCredentialsLoading={false}
        cloudBusyProvider={null} cloudErrors={{ openai: `连接失败 ${longValue}` }} connectionState="unchecked"
        error={null} embeddingIndexStatus={null} embeddingIndexLoading={false} embeddingIndexBusy={false}
        embeddingIndexError={`索引状态测试 ${longValue}`} onBaseUrlChange={noop}
        onTitleProviderChange={noop} onTitleModelChange={noop} onPolishProviderChange={noop}
        onPolishModelChange={noop} onOrganizationProviderChange={noop} onOrganizationModelChange={noop}
        onGenerationControlsChange={noop} onEmbeddingModelChange={noop} onSemanticSearchEnabledChange={noop}
        onPolishStrengthChange={noop} onTaskInstructionChange={(kind, value) => setAi(a => ({ ...a, taskInstructions: { ...a.taskInstructions, [kind]: value } }))}
        onProtectedTermsChange={noop} onRefresh={noop} onRefreshCloudModels={noop}
        onSaveCloudCredential={async () => false} onDeleteCloudCredential={async () => false}
        onRefreshEmbeddingIndex={noop} onRebuildEmbeddingIndex={noop} onDeleteEmbeddingIndex={noop} onClose={back} />}
    </AppSettingsDialog>
  </div>;
}
const root = createRoot(document.getElementById("root")!);
let revision = 0;
Object.assign(window, { renderSettings: (initial: AppSettingsSection | null, theme = 0) => {
  root.render(<StrictMode><Fixture key={++revision} initial={initial} theme={theme} /></StrictMode>);
} });
