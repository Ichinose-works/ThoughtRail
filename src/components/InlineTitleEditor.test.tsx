import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InlineTitleEditor, validateInlineTitle } from "./InlineTitleEditor";

describe("InlineTitleEditor", () => {
  it("keeps empty and oversized titles out of the save path", () => {
    expect(validateInlineTitle("   ")).toBe("标题不能为空。");
    expect(validateInlineTitle("标题")).toBeNull();
    expect(validateInlineTitle("字".repeat(41))).toBe("标题不能超过 40 个字符。");
    expect(validateInlineTitle("两行\n标题")).toBe("标题必须是单行文字。");
  });

  it("renders title editing in place instead of as a dialog", () => {
    const markup = renderToStaticMarkup(
      <InlineTitleEditor
        currentTitle="河流改道"
        editing
        saving={false}
        onStart={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(markup).toContain('aria-label="文档标题"');
    expect(markup).not.toContain('role="dialog"');
  });

  it("keeps all quote characters as ordinary title text without dedicated typography", () => {
    const markup = renderToStaticMarkup(
      <InlineTitleEditor
        currentTitle={'“中文”与"ASCII"及「日本語」'}
        editing={false}
        saving={false}
        onStart={vi.fn()}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    );
    expect(markup).not.toContain("inline-title-quote");
    expect(markup).toContain("“");
    expect(markup).toContain("”");
    expect(markup).toContain("「");
    expect(markup).toContain("」");
    expect(markup).toContain("&quot;ASCII&quot;");
  });
});
