import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../utils/editorDisplayPreferences";
import { DEFAULT_SHORTCUT_PREFERENCES } from "../utils/shortcutPreferences";
import { DEFAULT_THEME_PREFERENCES } from "../utils/themePreferences";
import { AppSettingsDialog } from "./AppSettingsDialog";

describe("AppSettingsDialog", () => {
  it("collects display, shortcuts, AI, database backup and low-frequency preferences", () => {
    const markup = renderToStaticMarkup(
      <AppSettingsDialog
        activeSection={null}
        editorPreferences={DEFAULT_EDITOR_DISPLAY_PREFERENCES}
        themePreferences={DEFAULT_THEME_PREFERENCES}
        shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
        aiStatus="Ollama 已连接"
        aiHasError={false}
        backupWarning={null}
        documentCount={144}
        vaultPath="C:\\ThoughtRail\\vault.db"
        libraryName="默认想法库"
        librarySwitchShortcut="Ctrl+Shift+P"
        vaultError={null}
        multiTabBusy={false}
        onSectionChange={vi.fn()}
        onToggleMultiTab={vi.fn()}
        onOpenLibrarySwitcher={vi.fn()}
        onCreateLibrary={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain(">设置<");
    expect(markup).toContain("外观");
    expect(markup).toContain("快捷键");
    expect(markup).toContain("想法库与备份");
    expect(markup).toContain("写作与目录");
    expect(markup).toContain("选择一项设置");
    expect(markup).toContain("本地库 · 144 篇");
    expect(markup).toContain('aria-label="设置分类"');
  });

  it("surfaces AI, backup and vault warnings without hiding settings", () => {
    const render = (activeSection: "other" | "library") => renderToStaticMarkup(
      <AppSettingsDialog
        activeSection={activeSection}
        editorPreferences={DEFAULT_EDITOR_DISPLAY_PREFERENCES}
        themePreferences={DEFAULT_THEME_PREFERENCES}
        shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
        aiStatus="连接失败"
        aiHasError
        backupWarning="今日自动备份失败"
        documentCount={0}
        vaultError="数据库暂时不可读"
        libraryName="默认想法库"
        librarySwitchShortcut="Ctrl+Shift+P"
        libraryRenameBusy={false}
        multiTabBusy
        onSectionChange={vi.fn()}
        onToggleMultiTab={vi.fn()}
        onOpenLibrarySwitcher={vi.fn()}
        onCreateLibrary={vi.fn()}
        onRenameLibrary={vi.fn()}
        onClose={vi.fn()}
      />
    );

    const markup = render("other");
    expect(markup.match(/settings-section-row[^"]* has-warning/g)).toHaveLength(2);
    expect(markup).toContain("正在保存…");
    expect(markup).toContain("多页签");
    expect(markup).toContain('aria-label="关闭时删除空白新稿"');
    expect(markup).toContain("不进回收站");
    expect(markup).toContain('aria-label="返回设置首页"');
    expect(markup).toContain('data-detail-open="true"');

    const library = render("library");
    expect(library).toContain("数据库暂时不可读");
    expect(library).toContain("切换…");
    expect(library).toContain("新建文档库…");
    expect(library).toContain("改名");
    expect(library).toContain("Ctrl+Shift+P");

    const about = render("about" as "other");
    expect(about).toContain("数据库暂时不可读");
  });

  it("shows rename completion or failure feedback without leaving settings", () => {
    const markup = renderToStaticMarkup(
      <AppSettingsDialog
        activeSection="library"
        editorPreferences={DEFAULT_EDITOR_DISPLAY_PREFERENCES}
        themePreferences={DEFAULT_THEME_PREFERENCES}
        shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
        aiStatus="Ollama 已连接"
        aiHasError={false}
        backupWarning={null}
        documentCount={3}
        libraryName="作者库"
        librarySwitchShortcut="Ctrl+Shift+P"
        libraryRenameBusy={false}
        libraryRenameError="想法库名称未修改：manifest 已变化"
        libraryRenameNotice="已将当前想法库改名为「作者库」。"
        multiTabBusy={false}
        onSectionChange={vi.fn()}
        onToggleMultiTab={vi.fn()}
        onOpenLibrarySwitcher={vi.fn()}
        onCreateLibrary={vi.fn()}
        onRenameLibrary={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("作者库");
    expect(markup).toContain("想法库名称未修改：manifest 已变化");
    expect(markup).not.toContain("已将当前想法库改名为");
    expect(markup).toContain('role="alert"');
  });

  it("keeps secondary settings inside the master-detail surface", () => {
    const markup = renderToStaticMarkup(
      <AppSettingsDialog
        activeSection="editor"
        editorPreferences={DEFAULT_EDITOR_DISPLAY_PREFERENCES}
        themePreferences={DEFAULT_THEME_PREFERENCES}
        shortcuts={DEFAULT_SHORTCUT_PREFERENCES}
        aiStatus="Ollama 已连接"
        aiHasError={false}
        backupWarning={null}
        documentCount={1}
        multiTabBusy={false}
        onSectionChange={vi.fn()}
        onToggleMultiTab={vi.fn()}
        onClose={vi.fn()}
      >
        <section data-testid="embedded-settings">正文设置内容</section>
      </AppSettingsDialog>
    );
    expect(markup).toContain('aria-current="page"');
    expect(markup).toContain('data-testid="embedded-settings"');
    expect(markup.match(/dialog-backdrop/g)).toHaveLength(1);
  });
});
