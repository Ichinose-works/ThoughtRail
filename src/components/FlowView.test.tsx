// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildMockDocuments } from "../data/mock";
import { calculateTextStatistics } from "../utils/textStatistics";
import { FlowRangeTitle, FlowView } from "./FlowView";
import { WorkspaceEmptyState } from "./WorkspaceEmptyState";

describe("FlowView empty range", () => {
  it("can show the active ordinary folder path independently of temporary status and statistics", () => {
    const props = { documents: buildMockDocuments(1), viewKey: "folder", activeDocumentId: null,
      onActivate: vi.fn(), onChange: vi.fn(), wordCountVisible: false, temporaryDraftPath: "验收库／普通文件夹" };
    expect(renderToStaticMarkup(<FlowView {...props} />)).not.toContain("验收库／普通文件夹");
    expect(renderToStaticMarkup(<FlowView {...props} alwaysShowDocumentPath />)).toContain("验收库／普通文件夹");
  });
  it("retains sorting errors while omitting routine footer instructions", () => {
    const props = { documents: [], viewKey: "sort", activeDocumentId: null, onActivate: vi.fn(), onChange: vi.fn() };
    expect(renderToStaticMarkup(<FlowView {...props} />)).not.toContain("flow-statusbar__note");
    expect(renderToStaticMarkup(<FlowView {...props} sortError="排序保存失败，请重试" />))
      .toContain('role="alert">排序保存失败，请重试');
  });
  it("uses the empty canvas while keeping the compact range status without an internal header", () => {
    const markup = renderToStaticMarkup(
      <FlowView
        documents={[]}
        viewKey="folder-story"
        activeDocumentId={null}
        onActivate={vi.fn()}
        onChange={vi.fn()}
        emptyState={(
          <WorkspaceEmptyState
            title="「故事」中还没有文档"
            description="可以导入已有文本。"
          />
        )}
      />
    );

    expect(markup).toContain("「故事」中还没有文档");
    expect(markup).toContain("共 0 字");
    expect(markup).not.toContain("flow-scroll");
    expect(markup).not.toContain("overview-rail");
    expect(markup).not.toContain("flow-header");
    expect(markup).not.toContain("0 篇");
  });

  it("hosts a nonmodal search tool and makes the canvas inert during an atomic replacement", () => {
    const markup = renderToStaticMarkup(
      <FlowView
        documents={[]}
        viewKey="search-range"
        activeDocumentId={null}
        searchPanel={<div data-testid="flow-search">搜索工具</div>}
        searchReplaceBusy
        onActivate={vi.fn()}
        onChange={vi.fn()}
      />
    );

    expect(markup).toContain('aria-busy="true"');
    expect(markup).toContain('data-testid="flow-search"');
    expect(markup).toContain('class="flow-stage" inert=""');
  });

  it("shows the scope name in the toolbar and total words in the footer", () => {
    const documents = buildMockDocuments(2).map((document, index) => ({
      ...document,
      body: index === 0 ? "中文 abc" : "日本語"
    }));
    const totalWords = documents.reduce(
      (total, document) => total + calculateTextStatistics(document.body).nonWhitespaceGraphemes,
      0
    );
    const titleMarkup = renderToStaticMarkup(<FlowRangeTitle name="#时间错位" position={1} count={2} />);
    const viewMarkup = renderToStaticMarkup(
      <FlowView
        documents={documents}
        viewKey="tag-time"
        activeDocumentId={documents[0].id}
        sortMode="title"
        manualSortingAvailable
        onActivate={vi.fn()}
        onChange={vi.fn()}
      />
    );

    expect(titleMarkup).toContain("当前一图流范围：#时间错位");
    expect(titleMarkup).toContain("1 / 2");
    expect(viewMarkup).toContain(`共 ${totalWords.toLocaleString()} 字`);
    expect(viewMarkup).not.toContain("flow-header");
  });
});

describe("FlowRangeTitle", () => {
  let host: HTMLElement, root: Root;
  beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
  afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
  const sorting = { mode: "updated" as const, manualSelectable: true, manualAvailable: false, reordering: false, busy: false, onChange: vi.fn(), onReorderingChange: vi.fn() };
  const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role="menu"] button')];

  it("orders the flow from its own name, offering a saved manual order even where dragging is unsupported", async () => {
    await act(async () => root.render(<FlowRangeTitle name="总集" sorting={sorting} />));
    await act(async () => host.querySelector("button")!.click());
    expect(items().map(item => [item.textContent, item.getAttribute("aria-checked"), item.disabled])).toEqual([
      ["手动顺序", "false", false], ["最近修改", "true", false], ["创建时间", "false", false], ["标题", "false", false], ["拖动调整顺序", null, true]]);
    await act(async () => items()[0].click());
    expect(sorting.onChange).toHaveBeenCalledExactlyOnceWith("manual");
    await act(async () => root.render(<FlowRangeTitle name="总集" sorting={{ ...sorting, reordering: true }} />));
    await act(async () => [...host.querySelectorAll("button")].find(item => item.textContent === "完成排序")!.click());
    expect(sorting.onReorderingChange).toHaveBeenCalledExactlyOnceWith(false);
  });
});
