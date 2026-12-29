// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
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
    expect(markup).toContain("处理队列");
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

  it("lists the tasks for this draft before library-wide titling", () => {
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

    const order = ["生成标题", "润色", "为全库未命名文档拟题"].map(label => markup.indexOf(label));
    expect(order.every(index => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps every task and its model in reach without one chosen, and offers the choice instead of running", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div"), root = createRoot(host), run = vi.fn(), open = vi.fn(), settings = vi.fn();
    document.body.append(host);
    const models: Record<string, string> = { title: "", polish: "local-polish", organization: "" };
    const common = { unreadCount: 0, pendingCount: 0, processing: false, hasFailure: false, statusText: "", titleHint: "", polishHint: "", organizationHint: "" };
    await act(async () => root.render(<AiToolbarMenu {...common} initiallyOpen onOpenSettings={settings} hasResult={kind => kind === "organization"}
      modelMenu={{ getSelection: kind => ({ provider: "ollama", model: models[kind] }), hasChoice: () => false, open }}
      titleLabel="生成标题" titleDisabled={false} polishLabel="润色" polishDisabled={false} organizationLabel="整理标签" organizationDisabled={false}
      onGenerateTitle={() => run("title")} onPolish={() => run("polish")} onOrganize={() => run("organization")} onOpenQueue={vi.fn()} />));
    const item = (text: string) => [...host.querySelectorAll<HTMLElement>("[role=menuitem]")].find(element => element.textContent === text)!;
    expect([...host.querySelectorAll("[data-model-kind]")].map(element => element.textContent)).toEqual(["选择模型", "local-polish", "选择模型"]);
    await act(async () => item("生成标题").click());
    expect(run).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledExactlyOnceWith("title", host.querySelector('[data-model-kind="title"]'));
    expect(host.querySelector('[aria-label="AI 功能"]')).not.toBeNull();
    // An earlier result can still be read without a model.
    await act(async () => item("整理标签").click());
    expect(run).toHaveBeenCalledExactlyOnceWith("organization");
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
  });

  it("opens the models of one task beside the menu when a shortcut finds none chosen", async () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const host = document.createElement("div"), root = createRoot(host), open = vi.fn(() => { expect(document.activeElement).toBe(document.body); });
    document.body.append(host);
    const render = (openRequest?: { pick?: "polish" }) => act(async () => root.render(<AiToolbarMenu openRequest={openRequest} unreadCount={0} pendingCount={0} processing={false} hasFailure={false} statusText=""
      modelMenu={{ getSelection: () => ({ provider: "ollama", model: "" }), hasChoice: () => false, open }}
      titleLabel="生成标题" titleDisabled={false} titleHint="" polishLabel="润色" polishDisabled={false} polishHint="" organizationLabel="整理标签" organizationDisabled={false} organizationHint=""
      onGenerateTitle={vi.fn()} onPolish={vi.fn()} onOrganize={vi.fn()} onOpenQueue={vi.fn()} />));
    await render(); expect(host.querySelector("[role=menu]")).toBeNull();
    await render({ pick: "polish" });
    expect(open).toHaveBeenCalledExactlyOnceWith("polish", host.querySelector('[data-model-kind="polish"]'));
    // The menu must not take the focus back: that would close the picker it just opened.
    expect(document.activeElement).toBe(document.body);
    await render({ pick: "polish" });
    expect(open).toHaveBeenCalledTimes(2);
    await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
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
