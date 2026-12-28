import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { AiJob } from "../types";
import { AiQueueDialog } from "./AiQueueDialog";

const baseJob: AiJob = {
  id: "job-1",
  batchId: "batch-1",
  documentId: "doc-1",
  documentTitle: "雨夜列车",
  documentRank: 0,
  taskRank: 0,
  kind: "title",
  status: "awaiting_review",
  provider: "ollama",
  model: "example-text:small",
  options: {},
  sourceContentHash: "hash",
  sourceUpdatedAt: 1,
  sourceTitle: "旧标题",
  result: {
    candidate: {
      title: "雨夜的末班车",
      reason: "概括正文",
      confidence: 0.9,
      model: "example-text:small",
      elapsedMs: 20,
      inputTruncated: false
    }
  },
  error: null,
  attemptCount: 1,
  createdAt: 1,
  startedAt: 2,
  finishedAt: 3,
  batchExecutionMode: "review_gated"
};

describe("AiQueueDialog", () => {
  it("shows serial queue state, safe defaults, and review actions", () => {
    const markup = renderToStaticMarkup(
      <AiQueueDialog
        jobs={[
          baseJob,
          {
            ...baseJob,
            id: "job-2",
            kind: "polish",
            status: "queued",
            provider: "openai",
            model: "gpt-5-mini"
          },
          {
            ...baseJob,
            id: "job-3",
            batchId: "batch-older",
            status: "applied",
            createdAt: 0
          }
        ]}
        paused={false}
        loading={false}
        busy={false}
        processing={false}
        blockedReason="尚未保存 OpenAI API 密钥。"
        error={null}
        bulkEligibleCount={1}
        bulkApplying={false}
        bulkNotice={null}
        targetCount={4}
        targetLabel="左侧已选择 4 篇"
        preferences={{
          title: true,
          polish: false,
          organization: true,
          executionMode: "review_gated"
        }}
        viewOrder="newest"
        initialScrollPosition={{ scrollTop: 120, anchorJobId: "job-1", anchorOffset: -12 }}
        onScrollPositionChange={vi.fn()}
        onPreferencesChange={vi.fn()}
        onViewOrderChange={vi.fn()}
        onDeleteHistory={vi.fn()}
        onEnqueue={vi.fn()}
        onPausedChange={vi.fn()}
        onRetry={vi.fn()}
        onSkip={vi.fn()}
        onReleaseBatch={vi.fn()}
        onBulkApply={vi.fn()}
        onReview={vi.fn()}
        onRecheck={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(markup).toContain("审核不耽误其他文档");
    expect(markup).toContain("左侧已选择 4 篇");
    expect(markup).toContain("润色（逐篇确认）");
    expect(markup).toContain("雨夜的末班车");
    expect(markup).toContain("查看结果");
    expect(markup).toContain("暂停领取");
    expect(markup).toContain("逐步确认（推荐）");
    expect(markup).toContain("批量应用标题与标签 (1)");
    expect(markup).toContain("立即生成本批剩余项");
    expect(markup).toContain("尚未保存 OpenAI API 密钥");
    expect(markup).toContain("队列已保留");
    expect(markup).toContain("OpenAI / gpt-5-mini");
    expect(markup).toContain("显示顺序");
    expect(markup).toContain("清理已结束记录");
    expect(markup).toContain("已完成 1");
    expect(markup).toContain("删除任务并丢弃未应用候选");
    expect(markup).toContain('data-ai-job-id="job-1"');
  });
});
