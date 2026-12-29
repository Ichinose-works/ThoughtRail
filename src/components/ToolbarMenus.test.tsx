import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { AiToolbarMenu, WorkspaceMenu } from "./ToolbarMenus";

describe("toolbar menus", () => {
  it("separates the window unread badge from the queue's real pending count", () => {
    const markup = renderToStaticMarkup(
      <AiToolbarMenu
        initiallyOpen
        unreadCount={2}
        pendingCount={4}
        processing
        hasFailure={false}
        statusText="Ollama 已连接"
        titleLabel="生成标题"
        titleDisabled={false}
        titleHint="Ctrl+Shift+T"
        polishLabel="润色"
        polishDisabled={false}
        polishHint="Ctrl+Shift+L"
        organizationLabel="AI 整理"
        organizationDisabled={false}
        organizationHint="Ctrl+Shift+O"
        onGenerateTitle={vi.fn()}
        onPolish={vi.fn()}
        onOrganize={vi.fn()}
        onOpenQueue={vi.fn()}
      />
    );

    expect(markup).toContain('aria-label="AI 功能"');
    expect(markup).toContain("生成标题");
    expect(markup).toContain("润色");
    expect(markup).toContain("AI 整理");
    expect(markup).toContain("AI 处理队列");
    expect(markup).toContain('aria-label="2 条 AI 新通知"');
    expect(markup).toContain("4 项待处理 · 2 条新通知");
    expect(markup).toContain("Ollama 已连接");
    expect(markup).not.toContain("AI 设置");
  });

  it("does not show a numeric badge merely because work remains in the queue", () => {
    const markup = renderToStaticMarkup(
      <AiToolbarMenu
        initiallyOpen
        unreadCount={0}
        pendingCount={4}
        processing={false}
        hasFailure={false}
        statusText="待机"
        titleLabel="生成标题"
        titleDisabled={false}
        titleHint=""
        polishLabel="润色"
        polishDisabled={false}
        polishHint=""
        organizationLabel="AI 整理"
        organizationDisabled={false}
        organizationHint=""
        onGenerateTitle={vi.fn()}
        onPolish={vi.fn()}
        onOrganize={vi.fn()}
        onOpenQueue={vi.fn()}
      />
    );

    expect(markup).toContain("4 项待处理");
    expect(markup).not.toContain("toolbar-count-badge");
    expect(markup).not.toContain("条新通知");
  });

  it("offers library-wide titling right after the title row", () => {
    const markup = renderToStaticMarkup(
      <AiToolbarMenu
        initiallyOpen
        unreadCount={0}
        pendingCount={0}
        processing={false}
        hasFailure={false}
        statusText=""
        titleLabel="生成标题"
        titleDisabled={false}
        titleHint=""
        libraryTitles={{ label: "为全库未命名文档拟题", disabled: false, hint: "可随时暂停", run: vi.fn() }}
        polishLabel="润色"
        polishDisabled={false}
        polishHint=""
        organizationLabel="AI 整理"
        organizationDisabled={false}
        organizationHint=""
        onGenerateTitle={vi.fn()}
        onPolish={vi.fn()}
        onOrganize={vi.fn()}
        onOpenQueue={vi.fn()}
      />
    );

    const order = ["生成标题", "为全库未命名文档拟题", "润色"].map(label => markup.indexOf(label));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).toContain('class="ai-task-menu__library-titles" title="可随时暂停"');
  });

  it("groups document actions and marks the ones kept on the toolbar", () => {
    const markup = renderToStaticMarkup(
      <WorkspaceMenu
        initiallyOpen
        hidden={["history", "transfer"]}
        onTogglePin={vi.fn()}
        groups={[[false],
          [{ tool: "history", label: "历史", run: vi.fn() }, { tool: "organize", label: "整理", run: vi.fn() }],
          [{ label: "快速记录", checked: true, run: vi.fn() }]]}
      />
    );

    expect(markup).toContain('aria-label="放到工具栏：历史"');
    expect(markup).toContain('aria-label="从工具栏移除：整理"');
    expect(markup).toContain('role="menuitemcheckbox" aria-checked="true"');
    expect(markup.match(/toolbar-menu__separator/g)).toHaveLength(1);
    expect(markup).not.toContain("生成标题");
  });
});
