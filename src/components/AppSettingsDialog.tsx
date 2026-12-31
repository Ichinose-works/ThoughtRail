import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { SettingLookup, SettingsGroup, ToggleRow } from "./SettingsRows";
import { revealSetting, SettingsSearch } from "./SettingsSearch";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { FolderCreationSettings } from "./FolderCreationSettings";
import { AboutSettings } from "./AboutSettings";
import { EDITOR_FONT_FAMILIES, type EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { normalizeLibraryName } from "../services/libraries";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { matchingThemePreset, THEME_PRESETS, type ThemePreferences } from "../utils/themePreferences";
import type { SettingsEntry } from "../utils/settingsSearch";

export type AppSettingsSection = "editor" | "shortcuts" | "ai" | "library" | "backup" | "other" | "about";

/** Below this width the section list and its content take turns. Matches the stylesheet. */
export const settingsFitsTwoPanes = () => window.innerWidth > 860;

interface AppSettingsDialogProps {
  librarySettingsTransfer?: ReactNode;
  /** Backup, shown under the library it protects. */
  backup?: ReactNode;
  /** Editing preferences, shown among the writing ones. */
  writing?: ReactNode;
  writingMore?: ReactNode;
  onPreferenceToggle?: (key: "collapseOnLocate" | "newWindowSidebarHidden" | "createOutsideResolved" | "flowTabsEnabled" | "autoDraftTitles" | "showDraftTitles" | "exportSetAside") => void;
  warningNotices?: ReactNode;
  activeSection: AppSettingsSection | null;
  editorPreferences: EditorDisplayPreferences;
  themePreferences: ThemePreferences;
  shortcuts: ShortcutPreferences;
  aiStatus: string;
  aiHasError: boolean;
  backupWarning: string | null;
  documentCount: number;
  vaultPath?: string | null;
  vaultError?: string | null;
  libraryId?: string;
  libraryName?: string | null;
  librarySwitchShortcut?: string;
  libraryRenameBusy?: boolean;
  libraryRenameError?: string | null;
  libraryRenameNotice?: OperationNoticeValue | null;
  multiTabBusy: boolean;
  children?: ReactNode;
  onSectionChange: (section: AppSettingsSection | null) => void;
  onToggleMultiTab: () => void;
  onToggleAutoDiscardDrafts?: () => void;
  onToggleTemporaryDraftIndicator?: () => void;
  onToggleSidebarSingleClick?: () => void;
  onToggleAlwaysDocumentPath?: () => void;
  onToggleMarkdownConversion?: () => void;
  onOpenLibrarySwitcher?: () => void;
  onCreateLibrary?: () => void;
  onRenameLibrary?: (name: string) => void;
  onClose: () => void;
}

export function AppSettingsDialog({
  warningNotices, onPreferenceToggle, librarySettingsTransfer, backup, writing, writingMore,
  activeSection,
  editorPreferences,
  themePreferences,
  shortcuts,
  aiStatus,
  aiHasError,
  backupWarning,
  documentCount,
  vaultPath,
  vaultError,
  libraryName, libraryId,
  librarySwitchShortcut,
  libraryRenameBusy = false,
  libraryRenameError = null,
  libraryRenameNotice = null,
  multiTabBusy,
  children,
  onSectionChange,
  onToggleMultiTab,
  onToggleAutoDiscardDrafts,
  onToggleTemporaryDraftIndicator,
  onToggleSidebarSingleClick,
  onToggleAlwaysDocumentPath,
  onToggleMarkdownConversion,
  onOpenLibrarySwitcher,
  onCreateLibrary,
  onRenameLibrary,
  onClose
}: AppSettingsDialogProps) {
  const [libraryRenameEditing, setLibraryRenameEditing] = useState(false);
  const [libraryNameDraft, setLibraryNameDraft] = useState(libraryName ?? "");
  const [libraryNameLocalError, setLibraryNameLocalError] = useState<string | null>(null);

  useEffect(() => {
    setLibraryNameDraft(libraryName ?? "");
    setLibraryRenameEditing(false);
  }, [libraryName]);

  const dialog = useRef<HTMLElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (!dialog.current?.contains(previous)) dialog.current?.focus({ preventScroll: true });
    return () => previous?.focus?.({ preventScroll: true });
  }, []);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    // Listen on the window: a button that disables itself drops the focus out of the dialog.
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const focused = document.activeElement;
      const nested = focused?.closest('[role="dialog"], [popover], [role="menu"]');
      if (nested && nested !== dialog.current) return;
      if ([...document.querySelectorAll('[role="dialog"]')].at(-1) !== dialog.current) return;
      event.preventDefault();
      closeRef.current();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  const cancelLibraryRename = () => {
    if (libraryRenameBusy) return;
    setLibraryNameDraft(libraryName ?? "");
    setLibraryNameLocalError(null);
    setLibraryRenameEditing(false);
  };

  const submitLibraryRename = () => {
    const validation = normalizeLibraryName(libraryNameDraft);
    if (validation.error) {
      setLibraryNameLocalError(validation.error);
      return;
    }
    const name = validation.name;
    if (name === libraryName) {
      cancelLibraryRename();
      return;
    }
    setLibraryNameLocalError(null);
    onRenameLibrary?.(name);
  };
  const fontLabel = EDITOR_FONT_FAMILIES.find(
    (option) => option.value === editorPreferences.fontFamily
  )?.label ?? "默认字体";
  const themePresetId = matchingThemePreset(themePreferences);
  const themeLabel = THEME_PRESETS.find((preset) => preset.id === themePresetId)?.label ?? "自定义主题";
  const sections: Array<{
    id: AppSettingsSection;
    icon: IconName;
    label: string;
    summary: string;
    warning?: boolean;
  }> = [
    { id: "editor", icon: "type", label: "外观", summary: `${themeLabel} · ${fontLabel} · 正文 ${Math.round(editorPreferences.fontScale * 100)}%` },
    { id: "other", icon: "toggles", label: "写作与目录", summary: "标签、新建、编辑辅助与工具栏" },
    { id: "shortcuts", icon: "keyboard", label: "快捷键", summary: `新建 ${shortcuts.newDocument} · 搜索 ${shortcuts.focusSearch}` },
    { id: "ai", icon: "sparkle", label: "AI", summary: aiStatus, warning: aiHasError },
    { id: "library", icon: "library", label: "想法库与备份", summary: vaultError ?? backupWarning ?? libraryName ?? "当前想法库", warning: Boolean(vaultError || backupWarning) },
    { id: "about", icon: "info", label: "关于", summary: "版本、帮助与诊断" }
  ];
  // Backup lives on the library's page; reminders and saved sessions may still name it.
  const shownSection = activeSection === "backup" ? "library" : activeSection;
  useEffect(() => {
    if (activeSection === "backup") dialog.current?.querySelector(".backup-dialog")?.scrollIntoView?.({ block: "start" });
  }, [activeSection]);
  const page = useRef<HTMLDivElement>(null);
  const [lookup, setLookup] = useState<SettingsEntry | null>(null);
  useEffect(() => { if (lookup && page.current) revealSetting(page.current, lookup); }, [lookup]);
  // Windows returns verbatim paths; the prefix means nothing to a reader.
  const readableVaultPath = vaultPath?.replace(/^\\\\\?\\(UNC\\)?/u, (_all, unc) => unc ? "\\\\" : "");
  const vaultSummary = (
    <section className={`settings-vault-summary${vaultError ? " has-warning" : ""}`} aria-label="本地想法库状态">
      <strong>{vaultError ? "本地库读取异常" : `本地库 · ${documentCount.toLocaleString()} 篇`}</strong>
      <span title={vaultError ?? readableVaultPath}>{vaultError ?? readableVaultPath ?? "数据仅保存在当前电脑"}</span>
    </section>
  );

  return (
    <div className="dialog-backdrop app-settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog app-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-settings-title"
        data-detail-open={activeSection !== null}
        ref={dialog}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header app-settings-header">
          <div>
            <h2 id="app-settings-title">设置</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭设置" title="关闭（Esc）" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="app-settings-layout">
          <div className="settings-master-pane">
            <SettingsSearch sections={sections} shortcuts={shortcuts} onChoose={entry => { onSectionChange(entry.section); setLookup({ ...entry }); }}>
              <nav className="settings-sections" aria-label="设置分类">
                {sections.map((section) => (
                  <button
                    type="button"
                    key={section.id}
                    className={`settings-section-row${shownSection === section.id ? " is-active" : ""}${section.warning ? " has-warning" : ""}`}
                    aria-current={shownSection === section.id ? "page" : undefined}
                    title={section.summary}
                    onClick={() => onSectionChange(section.id)}
                  >
                    <Icon name={section.icon} size={18} />
                    <strong>{section.label}</strong>
                    {section.warning && <span className="warning-dot warning-indicator" role="img" aria-label={`有提示：${section.summary}`} />}
                  </button>
                ))}
              </nav>
            </SettingsSearch>
          </div>

          <div className="settings-detail-pane" ref={page}>
            {warningNotices}
            {activeSection === null && (
              <div className="settings-overview">
                <h3>选择一项设置</h3>
                {vaultSummary}
              </div>
            )}
            {shownSection === "library" && (
              <section className="settings-other-pane" aria-labelledby="library-settings-title">
                <header className="settings-detail-header">
                  <div>
                    <h3 id="library-settings-title">想法库与备份</h3>
                  </div>
                  <button type="button" className="dialog-close is-back" aria-label="返回设置首页" onClick={() => onSectionChange(null)}><Icon name="chevronLeft" size={18} /></button>
                </header>
                <div className="settings-other-body">
                  <SettingsGroup title="当前库">
                    {(onOpenLibrarySwitcher || onCreateLibrary || onRenameLibrary) && (
                      <section className="settings-inline-section" aria-labelledby="library-switch-setting-title">
                        <div className="settings-library-identity">
                          <strong id="library-switch-setting-title">{libraryName ?? "当前想法库"}</strong>
                          {libraryRenameEditing ? (
                            <form
                              className="settings-library-rename"
                              onSubmit={(event) => {
                                event.preventDefault();
                                submitLibraryRename();
                              }}
                            >
                              <input
                                value={libraryNameDraft}
                                maxLength={80}
                                autoFocus
                                aria-label="新的想法库名称"
                                aria-invalid={Boolean(libraryNameLocalError || libraryRenameError)}
                                disabled={libraryRenameBusy}
                                onChange={(event) => setLibraryNameDraft(event.target.value)}
                                onKeyDown={(event) => {
                                  if (event.key !== "Escape") return;
                                  event.preventDefault();
                                  cancelLibraryRename();
                                }}
                              />
                              <button type="submit" disabled={libraryRenameBusy || !libraryNameDraft.trim()}>
                                {libraryRenameBusy ? "正在修改…" : "保存"}
                              </button>
                              <button type="button" disabled={libraryRenameBusy} onClick={cancelLibraryRename}>
                                取消
                              </button>
                            </form>
                          ) : (
                            <small title={vaultError ?? readableVaultPath}>
                              {vaultError ? `读取异常：${vaultError}` : `${documentCount.toLocaleString()} 篇 · ${readableVaultPath ?? "只存在这台电脑上"}`}
                            </small>
                          )}
                          {(libraryNameLocalError || libraryRenameError) && (
                            <small className="settings-library-message is-error" role="alert">
                              {libraryNameLocalError ?? libraryRenameError}
                            </small>
                          )}
                          {!libraryRenameEditing &&
                            !libraryNameLocalError &&
                            !libraryRenameError &&
                            libraryRenameNotice && (
                            <OperationNotice as="small" notice={libraryRenameNotice} className="settings-library-message" />
                          )}
                        </div>
                        {!libraryRenameEditing && (
                          <div className="settings-inline-actions">
                            {onRenameLibrary && (
                              <button
                                type="button"
                                disabled={libraryRenameBusy}
                                onClick={() => {
                                  setLibraryNameLocalError(null);
                                  setLibraryNameDraft(libraryName ?? "");
                                  setLibraryRenameEditing(true);
                                }}
                              >
                                改名
                              </button>
                            )}
                            {onOpenLibrarySwitcher && (
                              <button type="button" disabled={libraryRenameBusy} title={librarySwitchShortcut} onClick={onOpenLibrarySwitcher}>
                                切换…
                              </button>
                            )}
                            {onCreateLibrary && (
                              <button type="button" disabled={libraryRenameBusy} onClick={onCreateLibrary}>
                                新建想法库…
                              </button>
                            )}
                          </div>
                        )}
                      </section>
                    )}
                    {!onOpenLibrarySwitcher && !onCreateLibrary && !onRenameLibrary && vaultSummary}
                  </SettingsGroup>
                  {backup}
                  <details className="settings-more"><summary>更多选项</summary>
                    <SettingsGroup title="这个库的约定">
                      <FolderCreationSettings libraryId={libraryId} />
                      {librarySettingsTransfer}
                    </SettingsGroup>
                  </details>
                </div>
              </section>
            )}
            {activeSection === "other" && (
              <section className="settings-other-pane" aria-labelledby="other-settings-title">
                <header className="settings-detail-header">
                  <div>
                    <h3 id="other-settings-title">写作与目录</h3>
                  </div>
                  <button type="button" className="dialog-close is-back" aria-label="返回设置首页" onClick={() => onSectionChange(null)}><Icon name="chevronLeft" size={18} /></button>
                </header>
                <div className="settings-other-body">
                  <SettingsGroup title="打开与新建">
                    <ToggleRow titleId="window-preferences-title" label="多页签" checked={editorPreferences.multiTabEnabled}
                      tip={multiTabBusy ? "正在保存…" : `关闭后每个窗口只留一篇，${shortcuts.newDocument || "新建"} 会另开窗口`}
                      disabled={multiTabBusy} onToggle={onToggleMultiTab} />
                    <ToggleRow label="一图流单独开页签" checked={editorPreferences.flowTabsEnabled === true}
                      tip="可以同时开着几个文件夹，切走后仍留在页签上；关闭时用工具栏的开关来回切换" onToggle={() => onPreferenceToggle?.("flowTabsEnabled")} />
                    <ToggleRow label="单击目录即打开文档" checked={editorPreferences.sidebarSingleClickOpens !== false}
                      tip="关闭后改用双击打开；Ctrl+单击始终用来多选" onToggle={onToggleSidebarSingleClick} />
                    <ToggleRow label="关闭时删除空白新稿" checked={editorPreferences.autoDiscardClearedDrafts}
                      tip="只限没写过、没改名也没整理过的新稿，不进回收站" onToggle={onToggleAutoDiscardDrafts} />
                  </SettingsGroup>
                  {writing}
                  <details className="settings-more"><summary>更多选项</summary>
                    <SettingsGroup title="目录与窗口">
                      <ToggleRow label="新窗口收起目录" checked={!!editorPreferences.newWindowSidebarHidden}
                        onToggle={() => onPreferenceToggle?.("newWindowSidebarHidden")} />
                      <ToggleRow label="定位时折叠其他文件夹" checked={!!editorPreferences.collapseOnLocate}
                        onToggle={() => onPreferenceToggle?.("collapseOnLocate")} />
                      <ToggleRow label="底部显示完整路径" checked={editorPreferences.alwaysShowDocumentPath === true} onToggle={onToggleAlwaysDocumentPath} />
                      <ToggleRow label="在「已解决」里新建时放到上一层" checked={!!editorPreferences.createOutsideResolved}
                        onToggle={() => onPreferenceToggle?.("createOutsideResolved")} />
                      <ToggleRow label="标出还可能被清理的新稿" checked={editorPreferences.temporaryDraftIndicator !== false}
                        tip="在页签、窗口标题和底部注明「临时」" onToggle={onToggleTemporaryDraftIndicator} />
                    </SettingsGroup>
                    {writingMore}
                    <SettingsGroup title="导出">
                      <ToggleRow label="转换为通用 Markdown" checked={editorPreferences.convertMarkdownExtensions !== false}
                        tip="下划线、绿色注释、分隔线和折叠块改写成其他软件能识别的写法；只影响导出的副本" onToggle={onToggleMarkdownConversion} />
                      <ToggleRow label="包含收在侧稿里的段落" checked={!!editorPreferences.exportSetAside}
                        tip="正文里隐藏的段落默认不导出" onToggle={() => onPreferenceToggle?.("exportSetAside")} />
                    </SettingsGroup>
                  </details>
                </div>
              </section>
            )}
            {activeSection === "about" && <AboutSettings shortcuts={shortcuts} onBack={() => onSectionChange(null)} />}
            {activeSection !== null && !["library", "backup", "other", "about"].includes(activeSection) &&
              <SettingLookup.Provider value={lookup}>{children}</SettingLookup.Provider>}
          </div>
        </div>
      </section>
    </div>
  );
}
