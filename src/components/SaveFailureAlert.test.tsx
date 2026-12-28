import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SaveFailureAlert } from "./SaveFailureAlert";

describe("SaveFailureAlert", () => {
  it("keeps the unsaved state explicit and offers retry", () => {
    const markup = renderToStaticMarkup(
      <SaveFailureAlert count={2} message="database is locked" onRetry={() => undefined} />
    );

    expect(markup).toContain('role="alert"');
    expect(markup).toContain("2 篇文档保存失败");
    expect(markup).toContain("正文仍保留在当前窗口");
    expect(markup).toContain("重试保存");
    expect(markup).toContain("database is locked");
    expect(markup).not.toContain("已保存到本地想法库");
  });

  it("renders nothing when no document has failed", () => {
    expect(
      renderToStaticMarkup(<SaveFailureAlert count={0} onRetry={() => undefined} />)
    ).toBe("");
  });
});
