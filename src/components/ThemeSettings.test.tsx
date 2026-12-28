import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_THEME_PREFERENCES } from "../utils/themePreferences";
import { ThemeSettings } from "./ThemeSettings";

describe("ThemeSettings", () => {
  it("shows controlled presets, five semantic colors, preview and contrast protection", () => {
    const markup = renderToStaticMarkup(
      <ThemeSettings
        preferences={{ ...DEFAULT_THEME_PREFERENCES }}
        onChange={vi.fn()}
      />
    );

    expect(markup).toContain("主题颜色");
    expect(markup).toContain("深蓝轨道");
    expect(markup).toContain("暖纸");
    expect(markup).toContain("雾蓝");
    expect(markup.match(/type="color"/g)).toHaveLength(5);
    expect(markup).toContain('aria-label="主题设置预览"');
    expect(markup).toContain("编辑区与界面背景");
    expect(markup).toContain("正文与界面文字");
    expect(markup).toContain("历史　AI　设置");
    expect(markup).toContain("确认应用这项修改？");
    expect(markup).toContain("文字对比度最低要求 4.5:1");
    expect(markup).toContain("其余颜色会自动配好");
    expect(markup).toContain("当前文件夹");
    expect(markup).toContain("活动文档");
    expect(markup).toContain("多选文档");
    expect(markup).toContain("应用主题");
  });
});
