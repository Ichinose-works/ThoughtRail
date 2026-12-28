import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PolishSuggestionDialog } from "./PolishSuggestionDialog";

const candidate = {
  id: "018f2457-9d20-7ca1-bb4c-100000000001",
  documentId: "018f2457-9d20-7ca1-bb4c-100000000002",
  createdAt: 100,
  status: "pending" as const,
  provider: "ollama" as const,
  polishStrength: "light" as const,
  originalBody: "这句话读起来不太顺畅。",
  originalText: "这句话读起来不太顺畅。",
  revisedText: "这句话读起来更顺畅。",
  selectionStart: 0,
  selectionEnd: 12,
  summary: "调整重复表达",
  confidence: 0.9,
  model: "local-model:8b",
  elapsedMs: 2500,
  appliedBody: null,
  resolvedAt: null
};

describe("PolishSuggestionDialog", () => {
  it("renders local red-delete and green-insert differences", () => {
    const markup = renderToStaticMarkup(
      <PolishSuggestionDialog
        documentTitle="测试文档"
        providerLabel="Ollama"
        usesCloud={false}
        candidate={candidate}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        sourceNotice={null}
        applicationBlocked={false}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onAcknowledgeNoChanges={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("红色删除线");
    expect(markup).toContain("绿色：建议文字");
    expect(markup).toContain("<del");
    expect(markup).toContain("<ins");
    expect(markup).toContain("接受全部并应用");
    expect(markup).toContain("未确认前数据库正文保持原样");
  });

  it("disables application while the model is still running", () => {
    const markup = renderToStaticMarkup(
      <PolishSuggestionDialog
        documentTitle="测试文档"
        providerLabel="Gemini"
        usesCloud
        candidate={null}
        generating
        cancelling={false}
        applying={false}
        error={null}
        sourceNotice={null}
        applicationBlocked={false}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onAcknowledgeNoChanges={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(markup).toContain("会在后台继续");
    expect(markup).toContain("正在由 Gemini 生成轻量润色");
    expect(markup).toContain("正文会发送给 Gemini");
    expect(markup).toContain("暂时关闭");
    expect(markup).toContain("取消任务");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>应用已选（0\/0）<\/button>/);
  });

  it("hides spacing-only edits and keeps them unapplied", () => {
    const markup = renderToStaticMarkup(
      <PolishSuggestionDialog
        documentTitle="测试文档"
        providerLabel="Ollama"
        usesCloud={false}
        candidate={{
          ...candidate,
          originalBody: "作品于2001年发布。",
          originalText: "作品于2001年发布。",
          revisedText: "作品于 2001 年发布。",
          selectionEnd: 11
        }}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        sourceNotice={null}
        applicationBlocked={false}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onAcknowledgeNoChanges={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("仅包含空格格式调整，已全部忽略");
    expect(markup).toContain("确认无需修改");
    expect(markup).not.toContain("<del");
    expect(markup).not.toContain("<ins");
    expect(markup).not.toContain("应用已选（0/0）");
  });

  it("shows an exact no-change proposal as a completed saved result", () => {
    const markup = renderToStaticMarkup(
      <PolishSuggestionDialog
        documentTitle="测试文档"
        providerLabel="Ollama"
        usesCloud={false}
        candidate={{
          ...candidate,
          revisedText: candidate.originalText,
          summary: "原文已经足够清晰，无需修改。"
        }}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        sourceNotice={null}
        applicationBlocked={false}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onAcknowledgeNoChanges={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("润色已完成：模型认为原文无需修改");
    expect(markup).toContain("确认无需修改");
    expect(markup).toContain("不会建立重复的历史版本");
    expect(markup).not.toContain("<del");
    expect(markup).not.toContain("<ins");
    expect(markup).not.toContain("应用已选（0/0）");
  });

  it("marks diff text as directly clickable and restores an applied selection", () => {
    const markup = renderToStaticMarkup(
      <PolishSuggestionDialog
        documentTitle="测试文档"
        providerLabel="Ollama"
        usesCloud={false}
        candidate={{
          ...candidate,
          status: "applied",
          appliedBody: candidate.revisedText,
          resolvedAt: 200
        }}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        sourceNotice={null}
        applicationBlocked={false}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
        onDiscard={vi.fn()}
        onApply={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("这是上次已经应用的结果");
    expect(markup).toContain("生成新建议");
    expect(markup).toContain("重新应用选择（1/1）");
    expect(markup).toContain("aria-label=\"修改 1，当前接受；点击切换\"");
    expect(markup).toContain("polish-hunk-marker");
    expect(markup).not.toContain("放弃建议");
  });
});
