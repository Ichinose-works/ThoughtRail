import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceEmptyState } from "./WorkspaceEmptyState";

describe("WorkspaceEmptyState", () => {
  it("renders contextual guidance and only the supplied existing actions", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceEmptyState
        title="故事还没有文档"
        description="可以快速记录一个新想法，或把现有文本导入到这里。"
        primaryAction={{ label: "快速记录", onClick: vi.fn() }}
        secondaryAction={{ label: "导入到故事", onClick: vi.fn() }}
      />
    );

    expect(markup).toContain('role="status"');
    expect(markup).toContain("故事还没有文档");
    expect(markup).toContain("快速记录");
    expect(markup).toContain("导入到故事");
  });

  it("does not create empty action controls for passive loading feedback", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceEmptyState title="正在打开想法库…" description="正在读取本地文档和窗口状态。" />
    );

    expect(markup).not.toContain("workspace-empty-state__actions");
    expect(markup).not.toContain("<button");
  });
});
