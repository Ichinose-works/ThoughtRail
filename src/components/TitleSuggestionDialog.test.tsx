import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TitleSuggestionDialog } from "./TitleSuggestionDialog";

const handlers = {
  onRetry: vi.fn(),
  onCancel: vi.fn(),
  onApply: vi.fn(),
  onClose: vi.fn()
};

describe("TitleSuggestionDialog", () => {
  it("shows the old and candidate titles before explicit confirmation", () => {
    const markup = renderToStaticMarkup(
      <TitleSuggestionDialog
        {...handlers}
        documentTitle="临时标题"
        providerLabel="Ollama"
        usesCloud={false}
        candidate={{
          title: "雨夜列车的无名来信",
          reason: "突出核心意象，便于检索。",
          confidence: 0.86,
          model: "local-model:4b",
          elapsedMs: 1234,
          inputTruncated: false
        }}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        forceApplyAvailable
        onForceApply={vi.fn()}
      />
    );

    expect(markup).toContain("临时标题");
    expect(markup).toContain("雨夜列车的无名来信");
    expect(markup).toContain("置信度 86%");
    expect(markup).toContain("确认应用");
    expect(markup).toContain("应用前确认");
    expect(markup).toContain("无视变化仍应用");
  });

  it("does not allow applying while generation is unfinished", () => {
    const markup = renderToStaticMarkup(
      <TitleSuggestionDialog
        {...handlers}
        documentTitle="当前标题"
        providerLabel="OpenAI"
        usesCloud
        candidate={null}
        generating
        cancelling={false}
        applying={false}
        error={null}
      />
    );

    expect(markup).toContain("正在由 OpenAI 生成…");
    expect(markup).toContain("正文会发送给 OpenAI");
    expect(markup).toContain("取消任务");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>确认应用<\/button>/);
  });
});
