import { useEffect, useState, type ReactNode } from "react";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import { FolderCreationSettings } from "./FolderCreationSettings";
import { AboutSettings } from "./AboutSettings";
import { EDITOR_FONT_FAMILIES, type EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { normalizeLibraryName } from "../services/libraries";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { matchingThemePreset, THEME_PRESETS, type ThemePreferences } from "../utils/themePreferences";

export type AppSettingsSection = "editor" | "shortcuts" | "ai" | "backup" | "other" | "about";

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
    icon: string;
    label: string;
    summary: string;
    warning?: boolean;
  }> = [
    { id: "editor", icon: "文", label: "编辑与显示", summary: `${themeLabel} · ${fontLabel} · 正文 ${Math.round(editorPreferences.fontScale * 100)}%` },
    { id: "shortcuts", icon: "⌨", label: "快捷键", summary: `新建 ${shortcuts.newDocument} · 搜索 ${shortcuts.focusSearch}` },
    { id: "ai", icon: "✦", label: "AI 与提示词", summary: aiStatus, warning: aiHasError },
    { id: "backup", icon: "▣", label: "数据库备份", summary: backupWarning ?? "自动备份、手动备份与恢复验证", warning: Boolean(backupWarning) },
    { id: "other", icon: "…", label: "其他偏好", summary: editorPreferences.multiTabEnabled ? "单篇窗口标签已开启" : "单篇窗口标签已关闭" },
    { id: "about", icon: "i", label: "关于", summary: "ThoughtRail · 帮助手册与版本迭代" }
  ];

  return (
    <div className="dialog-backdrop app-settings-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog app-settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-settings-title"
        data-detail-open={activeSection !== null}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header app-settings-header">
          <div>
            <span className="vault-dialog__eyebrow">应用偏好集中管理</span>
            <h2 id="app-settings-title">设置</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭设置" onClick={onClose}>×</button>
        </header>
        <div className="app-settings-layout">
          <nav className="settings-master-pane" aria-label="设置分类">
            {sections.map((section) => (
              <button
                type="button"
                key={section.id}
                className={`settings-section-row${activeSection === section.id ? " is-active" : ""}${section.warning ? " has-warning" : ""}`}
                aria-current={activeSection === section.id ? "page" : undefined}
                onClick={() => onSectionChange(section.id)}
              >
                <span className="settings-section-row__icon" aria-hidden="true">{section.icon}</span>
                <span>
                  <strong>{section.label}{section.warning && <span className="warning-indicator">有提示</span>}</strong>
                  <small>{section.summary}</small>
                </span>
                <span aria-hidden="true">›</span>
              </button>
            ))}
          </nav>

          <div className="settings-detail-pane">
            {warningNotices}
            {activeSection === null && (
              <div className="settings-overview">
                <span className="settings-overview__mark" aria-hidden="true">TR</span>
                <h3>选择一项设置</h3>
                <p>常用编辑、快捷键、AI、数据库备份和低频偏好都在这里管理，不会再跳出第二个独立设置窗口。</p>
                <section className={`settings-vault-summary${vaultError ? " has-warning" : ""}`} aria-label="本地想法库状态">
                  <strong>{vaultError ? "本地库读取异常" : `本地库 · ${documentCount.toLocaleString()} 篇`}</strong>
                  <span title={vaultPath ?? undefined}>{vaultError ?? vaultPath ?? "数据仅保存在当前电脑"}</span>
                </section>
              </div>
            )}
            {activeSection === "other" && (
              <section className="settings-other-pane" aria-labelledby="other-settings-title">
                <header className="settings-detail-header">
                  <div>
                    <span>低频应用偏好</span>
                    <h3 id="other-settings-title">其他偏好</h3>
                  </div>
                  <button type="button" className="dialog-close" aria-label="返回设置首页" onClick={() => onSectionChange(null)}>‹</button>
                </header>
                <div className="settings-other-body">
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
                  {librarySettingsTransfer}
                  <section className="settings-inline-section" aria-labelledby="window-preferences-title">
                    <div>
                      <strong id="window-preferences-title">单篇窗口标签</strong>
                      <small>关闭后，Ctrl + N 会在新的完整 ThoughtRail 窗口中创建想法。</small>
                    </div>
                    <button
                      type="button"
                      className={editorPreferences.multiTabEnabled ? "is-active" : ""}
                      aria-pressed={editorPreferences.multiTabEnabled}
                      disabled={multiTabBusy}
                      onClick={onToggleMultiTab}
                    >
                      {multiTabBusy ? "正在保存…" : editorPreferences.multiTabEnabled ? "已开启" : "已关闭"}
                    </button>
                  </section>
                  {([
                    ["collapseOnLocate", "定位文档时折叠其他文件夹"],
                    ["newWindowSidebarHidden", "新窗口默认收起侧栏"],
                    ["createOutsideResolved", "在“已解决”内新建时使用母文件夹"],
                    ["autoDraftTitles", "空闲时用本机模型拟定无标题文档的标题"],
                    ["showDraftTitles", "用拟定标题显示文档名"]
                  ] as const).map(([key, label]) => <section className="settings-inline-section" key={key}>
                    <strong>{label}</strong><button type="button" aria-label={label}
                      aria-pressed={!!editorPreferences[key]} onClick={() => onPreferenceToggle?.(key)}>
                      {editorPreferences[key] ? "已开启" : "已关闭"}
                    </button>
                  </section>)}
                  <section className="settings-inline-section" aria-labelledby="sidebar-single-click-title">
                    <div>
                      <strong id="sidebar-single-click-title">单击侧栏文档立即打开</strong>
                      <small>关闭后普通单击不操作文档；Ctrl+单击可多选，双击、右键打开和拖放仍然有效。</small>
                    </div>
                    <button type="button" aria-label="单击侧栏文档立即打开"
                      className={editorPreferences.sidebarSingleClickOpens !== false ? "is-active" : ""}
                      aria-pressed={editorPreferences.sidebarSingleClickOpens !== false}
                      onClick={onToggleSidebarSingleClick}>
                      {editorPreferences.sidebarSingleClickOpens !== false ? "已开启" : "已关闭"}
                    </button>
                  </section>
                  <section className="settings-inline-section settings-draft-lifecycle" aria-labelledby="draft-lifecycle-title">
                    <div>
                      <strong id="draft-lifecycle-title">自动删除首次关闭时仍为空白的草稿</strong>
                      <small>仅新建草稿的最后一个正式窗口或标签成功关闭时判断：默认标题且未做命名或整理的空白草稿将彻底删除（含历史，不进回收站）。其他窗口仍打开时保留临时资格；最后关闭时正文非空或此开关关闭，则保留并永久退出自动删除资格。</small>
                    </div>
                    <button
                      type="button"
                      className={editorPreferences.autoDiscardClearedDrafts ? "is-active" : ""}
                      aria-pressed={editorPreferences.autoDiscardClearedDrafts}
                      aria-label="自动删除首次关闭时仍为空白的草稿"
                      onClick={onToggleAutoDiscardDrafts}
                    >
                      {editorPreferences.autoDiscardClearedDrafts ? "已开启" : "已关闭"}
                    </button>
                  </section>
                  <FolderCreationSettings libraryId={libraryId} />
                  <section className="settings-inline-section">
                    <div><strong>导出时转换 ThoughtRail 扩展语法</strong><small>仅转换 Markdown 副本：下划线转为 &lt;u&gt;，绿色注释保留可见内容（独立块转引用），保护分隔线。折叠块保留 details/summary，显示取决于阅读器支持；不转换任意 HTML 或不完整格式。关闭时仍复制附件并改写相对路径。</small></div>
                    <button type="button" aria-label="导出时转换 ThoughtRail 扩展语法" aria-pressed={editorPreferences.convertMarkdownExtensions !== false}
                      className={editorPreferences.convertMarkdownExtensions !== false ? "is-active" : ""} onClick={onToggleMarkdownConversion}>
                      {editorPreferences.convertMarkdownExtensions !== false ? "已开启" : "已关闭"}</button>
                  </section>
                  <section className="settings-inline-section" aria-labelledby="temporary-draft-indicator-title">
                    <div><strong id="temporary-draft-indicator-title">显示临时文档提示</strong>
                      <small>编辑区显示首次会话草稿的库／文件夹路径，Windows 标题保留临时标记；只影响提示，不影响保存或自动删除规则。</small></div>
                    <button type="button" aria-label="显示临时文档提示"
                      className={editorPreferences.temporaryDraftIndicator !== false ? "is-active" : ""}
                      aria-pressed={editorPreferences.temporaryDraftIndicator !== false}
                      onClick={onToggleTemporaryDraftIndicator}
                    >{editorPreferences.temporaryDraftIndicator !== false ? "已开启" : "已关闭"}</button>
                  </section>
                  <section className="settings-inline-section">
                    <div><strong>始终显示文档路径</strong><small>在编辑区显示当前文档的库／普通文件夹路径；关闭时仍按临时文档提示设置显示草稿路径。</small></div>
                    <button type="button" aria-label="始终显示文档路径" aria-pressed={editorPreferences.alwaysShowDocumentPath === true}
                      className={editorPreferences.alwaysShowDocumentPath ? "is-active" : ""} onClick={onToggleAlwaysDocumentPath}>
                      {editorPreferences.alwaysShowDocumentPath ? "已开启" : "已关闭"}</button>
                  </section>
                  <section className="settings-inline-section">
                    <div><strong>显示 AI 标题来源</strong><small>仅在侧栏标记当前已应用的 AI 标题，不改变标题和人工锁。</small></div>
                    <button type="button" aria-label="显示 AI 标题来源" aria-pressed={editorPreferences.showAiTitleOrigin === true}
                      className={editorPreferences.showAiTitleOrigin ? "is-active" : ""} onClick={onToggleAiTitleOrigin}>
                      {editorPreferences.showAiTitleOrigin ? "已开启" : "已关闭"}</button>
                  </section>
                  <section className={`settings-vault-summary${vaultError ? " has-warning" : ""}`} aria-label="本地想法库状态">
                    <strong>{vaultError ? "本地库读取异常" : `本地库 · ${documentCount.toLocaleString()} 篇`}</strong>
                    <span title={vaultPath ?? undefined}>{vaultError ?? vaultPath ?? "数据仅保存在当前电脑"}</span>
                  </section>
                </div>
              </section>
            )}
            {activeSection === "about" && <AboutSettings shortcuts={shortcuts} onBack={() => onSectionChange(null)} />}
            {activeSection !== null && activeSection !== "other" && activeSection !== "about" && children}
          </div>
        </div>
      </section>
    </div>
  );
}
