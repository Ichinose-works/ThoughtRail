import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import { SingleDocumentView } from "./SingleDocumentView";

const document: ThoughtDocument = {
  id: "document-1",
  title: "低干扰标题",
  body: "快速记录的正文",
  folderId: "inbox",
  kind: "灵感碎片",
  seriesName: "夜间列车",
  tags: ["雨夜", "车站"],
  updatedLabel: "刚刚",
  sequence: 0,
  viewState: {
    documentId: "document-1",
    anchor: 0,
    head: 0,
    scrollTop: 0,
    updatedAt: 0
  }
};

describe("SingleDocumentView quick idea mode", () => {
  it.each([false, true])("optionally shows a retained document's real path without obscuring save failures (quick=%s)", quickMode => {
    const render = (alwaysShowDocumentPath: boolean) => renderToStaticMarkup(<SingleDocumentView
      document={document} persistent quickMode={quickMode} alwaysShowDocumentPath={alwaysShowDocumentPath}
      temporaryDraftIndicator={false} temporaryDraftPath="验收库／写作／随笔"
      saveStatus={{ state: "error", message: "磁盘写入失败" }} onChange={() => undefined} />);
    expect(render(false)).not.toContain("验收库／写作／随笔");
    expect(render(true)).toContain("验收库／写作／随笔");
    expect(render(true)).toContain("磁盘写入失败");
  });
  it.each([false, true])("keeps draft location and failures when statistics are hidden (quick=%s)", quickMode => {
    const markup = renderToStaticMarkup(<SingleDocumentView
      document={{ ...document, temporaryDraft: true }} persistent quickMode={quickMode}
      wordCountVisible={false} temporaryDraftPath="验收库／测试文件夹"
      saveStatus={{ state: "conflict", message: "存在较新版本" }}
      aiStatusText="AI 异常 · 连接失败" onChange={() => undefined}
    />);
    expect(markup).not.toContain("查看详细统计");
    expect(markup).toContain("验收库／测试文件夹");
    expect(markup).toContain("保存异常");
    expect(markup).toContain("存在较新版本");
    expect(markup).toContain("AI 异常 · 连接失败");
  });
  it("keeps the title, editor and word count while removing routine status noise", () => {
    const markup = renderToStaticMarkup(
      <SingleDocumentView
        document={document}
        persistent
        quickMode
        saveStatus={{ state: "saved" }}
        onChange={() => undefined}
      />
    );

    expect(markup).toContain('class="single-view single-view--quick"');
    expect(markup).toContain('class="single-document single-document--quick"');
    expect(markup).toContain("低干扰标题");
    expect(markup).not.toContain("已保存到本地想法库");
    expect(markup).toContain("7 字");
    expect(markup).not.toContain("document-meta");
    expect(markup).not.toContain("document-tags");
    expect(markup).not.toContain("AI 已连接");
    expect(markup).not.toContain("Markdown · 可粘贴/拖入图片");
    expect(markup).not.toContain("人工修改标题");
    expect(markup).not.toContain(">修改<");
  });

  it("hides the quick title independently but reveals it for inline editing", () => {
    const hiddenMarkup = renderToStaticMarkup(
      <SingleDocumentView
        document={document}
        persistent
        quickMode
        quickTitleVisible={false}
        saveStatus={{ state: "saved" }}
        onChange={() => undefined}
      />
    );
    expect(hiddenMarkup).not.toContain("低干扰标题");
    expect(hiddenMarkup).toContain('class="markdown-editor"');

    const editingMarkup = renderToStaticMarkup(
      <SingleDocumentView
        document={document}
        persistent
        quickMode
        quickTitleVisible={false}
        titleEditor={{ editing: true, saving: false, onSave: () => undefined, onCancel: () => undefined }}
        saveStatus={{ state: "saved" }}
        onChange={() => undefined}
      />
    );
    expect(editingMarkup).toContain('aria-label="文档标题"');
    expect(editingMarkup).toContain('value="低干扰标题"');
  });

  it("keeps saving, conflict and AI activity feedback while hiding successful summaries", () => {
    const savingMarkup = renderToStaticMarkup(
      <SingleDocumentView
        document={document}
        persistent
        saveStatus={{ state: "saving" }}
        aiStatusText="OpenAI · 正在生成标题…"
        onChange={() => undefined}
      />
    );
    expect(savingMarkup).toContain("自动保存已开启");
    expect(savingMarkup).not.toContain("正在保存…");
    expect(savingMarkup).toContain("OpenAI · 正在生成标题…");

    const conflictMarkup = renderToStaticMarkup(
      <SingleDocumentView
        document={document}
        persistent
        saveStatus={{ state: "conflict", message: "存在较新版本" }}
        aiStatusText="AI 异常 · 连接失败"
        onChange={() => undefined}
      />
    );
    expect(conflictMarkup).toContain("保存异常");
    expect(conflictMarkup).toContain("存在较新版本");
    expect(conflictMarkup).toContain("AI 异常 · 连接失败");
    expect(conflictMarkup).toContain('role="alert"');
  });

  it("keeps metadata and tags in the standard single view", () => {
    const markup = renderToStaticMarkup(
      <SingleDocumentView document={document} onChange={() => undefined} />
    );
    expect(markup).toContain("document-meta");
    expect(markup).toContain("document-tags");
    expect(markup).toContain("#雨夜");
  });
});
