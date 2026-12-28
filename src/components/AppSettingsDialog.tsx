import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";
import { SettingsGroup, ToggleRow } from "./SettingsRows";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { FolderCreationSettings } from "./FolderCreationSettings";
import { AboutSettings } from "./AboutSettings";
import { EDITOR_FONT_FAMILIES, type EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { normalizeLibraryName } from "../services/libraries";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { matchingThemePreset, THEME_PRESETS, type ThemePreferences } from "../utils/themePreferences";

export type AppSettingsSection = "editor" | "shortcuts" | "ai" | "library" | "backup" | "other" | "about";

/** Below this width the section list and its content take turns. Matches the stylesheet. */
export const settingsFitsTwoPanes = () => window.innerWidth > 860;

interface AppSettingsDialogProps {
  librarySettingsTransfer?: ReactNode;
  onPreferenceToggle?: (key: "collapseOnLocate" | "newWindowSidebarHidden" | "createOutsideResolved" | "autoDraftTitles" | "showDraftTitles") => void;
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
  onToggleAiTitleOrigin?: () => void;
  onToggleAlwaysDocumentPath?: () => void;
  onToggleMarkdownConversion?: () => void;
  onOpenLibrarySwitcher?: () => void;
  onCreateLibrary?: () => void;
  onRenameLibrary?: (name: string) => void;
  onClose: () => void;
}

export function AppSettingsDialog({
  warningNotices, onPreferenceToggle, librarySettingsTransfer,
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
  onToggleAiTitleOrigin,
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
    { id: "editor", icon: "type", label: "编辑与显示", summary: `${themeLabel} · ${fontLabel} · 正文 ${Math.round(editorPreferences.fontScale * 100)}%` },
    { id: "shortcuts", icon: "keyboard", label: "快捷键", summary: `新建 ${shortcuts.newDocument} · 搜索 ${shortcuts.focusSearch}` },
    { id: "ai", icon: "sparkle", label: "AI 与提示词", summary: aiStatus, warning: aiHasError },
    { id: "library", icon: "library", label: "想法库", summary: libraryName ?? "当前想法库", warning: Boolean(vaultError) },
    { id: "backup", icon: "database", label: "数据库备份", summary: backupWarning ?? "自动备份、手动备份与恢复验证", warning: Boolean(backupWarning) },
    { id: "other", icon: "toggles", label: "其他偏好", summary: editorPreferences.multiTabEnabled ? "单篇窗口标签已开启" : "单篇窗口标签已关闭" },
    { id: "about", icon: "info", label: "关于", summary: "ThoughtRail · 帮助手册与版本迭代" }
  ];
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
          <nav className="settings-master-pane" aria-label="设置分类">
            {sections.map((section) => (
              <button
                type="button"
                key={section.id}
                className={`settings-section-row${activeSection === section.id ? " is-active" : ""}${section.warning ? " has-warning" : ""}`}
                aria-current={activeSection === section.id ? "page" : undefined}
                title={section.summary}
                onClick={() => onSectionChange(section.id)}
              >
                <Icon name={section.icon} size={18} />
                <strong>{section.label}</strong>
                {section.warning && <span className="warning-dot warning-indicator" role="img" aria-label={`有提示：${section.summary}`} />}
              </button>
            ))}
          </nav>

          <div className="settings-detail-pane">
            {warningNotices}
            {activeSection === null && (
              <div className="settings-overview">
                <h3>选择一项设置</h3>
                {vaultSummary}
              </div>
            )}
            {activeSection === "library" && (
              <section className="settings-other-pane" aria-labelledby="library-settings-title">
                <header className="settings-detail-header">
                  <div>
                    <h3 id="library-settings-title">想法库</h3>
                    <span>只影响当前打开的库</span>
                  </div>
                  <button type="button" className="dialog-close" aria-label="返回设置首页" onClick={() => onSectionChange(null)}><Icon name="chevronLeft" size={18} /></button>
                </header>
                <div className="settings-other-body">
                  <SettingsGroup title="当前库">
                    {(onOpenLibrarySwitcher || onCreateLibrary || onRenameLibrary) && (
                      <section className="settings-inline-section" aria-labelledby="library-switch-setting-title">
                        <div className="settings-library-identity">
                          <strong id="library-switch-setting-title">想法库</strong>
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
                            <small>
                              {libraryName ?? "当前想法库"}
                              {librarySwitchShortcut ? ` · 切换 ${librarySwitchShortcut}` : ""}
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
                                修改名称
                              </button>
                            )}
                            {onOpenLibrarySwitcher && (
                              <button type="button" disabled={libraryRenameBusy} onClick={onOpenLibrarySwitcher}>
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
                    {vaultSummary}
                  </SettingsGroup>
                  <SettingsGroup title="库内约定">
                    <FolderCreationSettings libraryId={libraryId} />
                    {librarySettingsTransfer}
                  </SettingsGroup>
                </div>
              </section>
            )}
            {activeSection === "other" && (
              <section className="settings-other-pane" aria-labelledby="other-settings-title">
                <header className="settings-detail-header">
                  <div>
                    <h3 id="other-settings-title">其他偏好</h3>
                    <span>更改即时生效</span>
                  </div>
                  <button type="button" className="dialog-close" aria-label="返回设置首页" onClick={() => onSectionChange(null)}><Icon name="chevronLeft" size={18} /></button>
                </header>
                <div className="settings-other-body">
                  <SettingsGroup title="窗口与目录">
                    <ToggleRow titleId="window-preferences-title" label="单篇窗口标签" checked={editorPreferences.multiTabEnabled}
                      hint={multiTabBusy ? "正在保存…" : `关闭后只保留当前一篇，已固定的标签会收起；${shortcuts.newDocument || "新建"} 会在新的完整窗口中创建想法。`}
                      disabled={multiTabBusy} onToggle={onToggleMultiTab} />
                    <ToggleRow label="新窗口默认收起侧栏" checked={!!editorPreferences.newWindowSidebarHidden}
                      onToggle={() => onPreferenceToggle?.("newWindowSidebarHidden")} />
                    <ToggleRow label="单击侧栏文档立即打开" checked={editorPreferences.sidebarSingleClickOpens !== false}
                      hint="关闭后普通单击不操作文档；Ctrl+单击可多选，双击、右键打开和拖放仍然有效。" onToggle={onToggleSidebarSingleClick} />
                    <ToggleRow label="定位文档时折叠其他文件夹" checked={!!editorPreferences.collapseOnLocate}
                      onToggle={() => onPreferenceToggle?.("collapseOnLocate")} />
                    <ToggleRow label="始终显示文档路径" checked={editorPreferences.alwaysShowDocumentPath === true}
                      hint="在编辑区底部显示完整的库／文件夹路径；关闭时仍按下面的临时文档提示显示草稿路径。" onToggle={onToggleAlwaysDocumentPath} />
                  </SettingsGroup>
                  <SettingsGroup title="新建与草稿">
                    <ToggleRow label="显示临时文档提示" checked={editorPreferences.temporaryDraftIndicator !== false}
                      hint="显示首次会话草稿所在的文件夹和 Windows 标题里的临时标记；不影响保存或自动删除。" onToggle={onToggleTemporaryDraftIndicator} />
                    <ToggleRow label="自动删除首次关闭时仍为空白的草稿" checked={editorPreferences.autoDiscardClearedDrafts}
                      hint="只清理没有正文、没有改过标题也没整理过的新稿，连同历史一起删除，不进回收站。最后一个窗口或标签关闭时判断；留下来的草稿永久退出自动删除资格。"
                      onToggle={onToggleAutoDiscardDrafts} />
                    <ToggleRow label="在「已解决」内新建时使用母文件夹" checked={!!editorPreferences.createOutsideResolved}
                      onToggle={() => onPreferenceToggle?.("createOutsideResolved")} />
                  </SettingsGroup>
                  <SettingsGroup title="拟定标题">
                    <ToggleRow label="空闲时用本机模型拟定无标题文档的标题" checked={!!editorPreferences.autoDraftTitles}
                      onToggle={() => onPreferenceToggle?.("autoDraftTitles")} />
                    <ToggleRow label="用拟定标题显示文档名" checked={!!editorPreferences.showDraftTitles}
                      onToggle={() => onPreferenceToggle?.("showDraftTitles")} />
                    <ToggleRow label="显示 AI 标题来源" checked={editorPreferences.showAiTitleOrigin === true}
                      hint="在侧栏标出当前由 AI 写入的标题，不改变标题和人工锁。" onToggle={onToggleAiTitleOrigin} />
                  </SettingsGroup>
                  <SettingsGroup title="导出">
                    <ToggleRow label="导出时转换 ThoughtRail 扩展语法" checked={editorPreferences.convertMarkdownExtensions !== false}
                      hint={<>只改 Markdown 副本：下划线转为 &lt;u&gt;，绿色注释保留文字，分隔线受保护；折叠块保留 details/summary。关闭时仍复制附件并改写相对路径。</>}
                      onToggle={onToggleMarkdownConversion} />
                  </SettingsGroup>
                </div>
              </section>
            )}
            {activeSection === "about" && <AboutSettings shortcuts={shortcuts} onBack={() => onSectionChange(null)} />}
            {activeSection !== null && !["library", "other", "about"].includes(activeSection) && children}
          </div>
        </div>
      </section>
    </div>
  );
}
