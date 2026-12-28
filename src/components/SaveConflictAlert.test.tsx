import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SaveConflictAlert } from "./SaveConflictAlert";

describe("SaveConflictAlert", () => {
  it("keeps both conflict resolutions explicit", () => {
    const markup = renderToStaticMarkup(
      <SaveConflictAlert
        count={1}
        documentTitle="雨夜列车"
        onReload={vi.fn()}
        onOverwrite={vi.fn()}
      />
    );

    expect(markup).toContain("本窗口文字仍完整保留");
    expect(markup).toContain("采用其他窗口版本");
    expect(markup).toContain("保留本窗口版本");
  });
});
