import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { EditorDisplayDialog } from "./EditorDisplayDialog";
import { DEFAULT_THEME_PREFERENCES } from "../utils/themePreferences";

describe("EditorDisplayDialog", () => {
  it("shows persistent editor-only scale and font choices", () => {
    const markup = renderToStaticMarkup(
      <EditorDisplayDialog
        preferences={{
          quickIdeaMode: false,
          quickIdeaTitleVisible: true,
          quickIdeaTopDividerVisible: false,
          multiTabEnabled: true,
          autoDiscardClearedDrafts: true,
          fontScale: 1.25,
          fontFamily: "serif",
          titleFontFamily: "custom", titleFontSize: 24, titleDividerVisible: false, titleCustomFontName: "标题专用"
        }}
        themePreferences={{ ...DEFAULT_THEME_PREFERENCES }}
        onChange={() => undefined}
        onThemeChange={() => undefined}
        onClose={() => undefined}
      />
    );
    expect(markup).toContain("正文显示");
    expect(markup).toContain("125%");
    expect(markup).toContain("系统无衬线");
    expect(markup).toContain("衬线阅读");
    expect(markup).toContain("等宽");
    expect(markup).toContain("显示小标题");
    expect(markup).toContain("显示顶部分隔线");
    expect(markup).toContain('checked=""');
    expect(markup).toContain('value="serif" selected=""');
    expect(markup).toContain("只缩放正文，不放大目录、工具栏或弹窗");
    expect(markup).toContain("--editor-font-size:20px");
    expect(markup).toContain("稿名本机字体名称");
    expect(markup).toContain("--manuscript-title-size:24px");
    expect(markup).toContain("--manuscript-title-rule:0px");
    expect(markup).toContain('value="24" selected=""');
    expect(markup).toContain('aria-label="稿名预览"');
  });

  it("embeds in the settings detail pane without creating another modal backdrop", () => {
    const markup = renderToStaticMarkup(
      <EditorDisplayDialog
        embedded
        preferences={{
          quickIdeaMode: false,
          quickIdeaTitleVisible: true,
          quickIdeaTopDividerVisible: true,
          multiTabEnabled: true,
          autoDiscardClearedDrafts: true,
          fontScale: 1,
          fontFamily: "system"
        }}
        themePreferences={{ ...DEFAULT_THEME_PREFERENCES }}
        onChange={() => undefined}
        onThemeChange={() => undefined}
        onClose={() => undefined}
      />
    );
    expect(markup).toContain("settings-embedded-dialog");
    expect(markup).toContain('role="region"');
    expect(markup).toContain('aria-label="返回设置首页"');
    expect(markup).not.toContain("dialog-backdrop");
  });
});
