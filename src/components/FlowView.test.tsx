import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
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
    const props = { documents: [], viewKey: "sort", activeDocumentId: null, onActivate: vi.fn(), onChange: vi.fn(), onSortModeChange: vi.fn() };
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
            title="“故事”中还没有文档"
            description="可以导入已有文本。"
          />
        )}
      />
    );

    expect(markup).toContain("“故事”中还没有文档");
    expect(markup).toContain("总字数 0 字");
    expect(markup).not.toContain("flow-scroll");
    expect(markup).not.toContain("overview-rail");
    expect(markup).not.toContain("flow-header");
    expect(markup).not.toContain("0 篇");
  });

  it("can select a persisted manual root order without offering unsupported root dragging", () => {
    const markup = renderToStaticMarkup(
      <FlowView
        documents={[]}
        viewKey="aggregate-root"
        activeDocumentId={null}
        sortMode="updated"
        manualSortSelectable
        manualSortingAvailable={false}
        onActivate={vi.fn()}
        onChange={vi.fn()}
        onSortModeChange={vi.fn()}
        onReorderModeChange={vi.fn()}
      />
    );

    expect(markup).toContain('<option value="manual">手动顺序</option>');
    expect(markup).toContain('class="flow-reorder-toggle" disabled=""');
    expect(markup).toContain('class="flow-statusbar__controls"');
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

  it("shows the scope name in the application toolbar and total words plus complete sorting in the footer", () => {
    const documents = buildMockDocuments(2).map((document, index) => ({
      ...document,
      body: index === 0 ? "中文 abc" : "日本語"
    }));
    const totalWords = documents.reduce(
      (total, document) => total + calculateTextStatistics(document.body).nonWhitespaceGraphemes,
      0
    );
    const titleMarkup = renderToStaticMarkup(<FlowRangeTitle name="#时间错位" />);
    const viewMarkup = renderToStaticMarkup(
      <FlowView
        documents={documents}
        viewKey="tag-time"
        activeDocumentId={documents[0].id}
        sortMode="title"
        manualSortingAvailable
        onActivate={vi.fn()}
        onChange={vi.fn()}
        onSortModeChange={vi.fn()}
        onReorderModeChange={vi.fn()}
      />
    );

    expect(titleMarkup).toContain("当前一图流范围：#时间错位");
    expect(titleMarkup).toContain("#时间错位");
    expect(viewMarkup).toContain(`总字数 ${totalWords.toLocaleString()} 字`);
    expect(viewMarkup).toContain('aria-label="一图流排序方式"');
    expect(viewMarkup).toContain('<option value="title" selected="">标题</option>');
    expect(viewMarkup).toContain("调整顺序");
    expect(viewMarkup).not.toContain("2 篇");
    expect(viewMarkup).not.toContain("flow-header");
  });
});
