import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { TransferDialog } from "./TransferDialog";

const handlers = {
  onAllowDuplicatesChange: vi.fn(),
  onImportFiles: vi.fn(),
  onImportFolder: vi.fn(),
  onImportDocx: vi.fn(),
  onExport: vi.fn(),
  onAiPreferencesChange: vi.fn(),
  onEnqueueImported: vi.fn(),
  onDeferImported: vi.fn(),
  onClose: vi.fn()
};

describe("TransferDialog", () => {
  it("shows the chosen destination and a complete import report", () => {
    const markup = renderToStaticMarkup(
      <TransferDialog
        {...handlers}
        targetFolderName="故事片段"
        allowDuplicates={false}
        busy={false}
        error={null}
        exportDocumentTitle="一场雨"
        exportReport={null}
        aiImportDocumentCount={1}
        aiImportPromptVisible
        aiQueueBusy={false}
        aiQueueNotice={null}
        aiPreferences={{ title: true, polish: false, organization: true, executionMode: "review_gated" }}
        docxImportReport={null}
        importReport={{
          cancelled: false,
          batchId: "018f0000-0000-7000-8000-000000000099",
          aggregateFolderId: "018f0000-0000-7000-8000-000000000088",
          aggregateFolderName: "2026-08-31 集合 01",
          batchReused: true,
          batchStartedAt: 1_800_000_000_000,
          batchReuseExpiresAt: 1_800_000_600_000,
          aggregateError: null,
          importedDocumentIds: ["018f0000-0000-7000-8000-000000000000"],
          sourceRoot: "C:\\ideas",
          rootFolderId: "018f0000-0000-7000-8000-000000000010",
          selectedCount: 4,
          importedCount: 1,
          duplicateCount: 1,
          emptyCount: 1,
          unsupportedCount: 0,
          failedCount: 1,
          totalBytes: 2048,
          elapsedMs: 12,
          createdFolders: [
            {
              sourcePath: "C:\\ideas",
              relativePath: ".",
              folderId: "018f0000-0000-7000-8000-000000000010",
              name: "ideas"
            }
          ],
          items: [
            {
              sourcePath: "C:\\ideas\\雨.txt",
              relativePath: "雨.txt",
              fileName: "雨.txt",
              sourceKind: "txt",
              status: "imported",
              encoding: "UTF-8",
              documentId: "018f0000-0000-7000-8000-000000000000",
              message: null,
              timestamps: {
                createdAt: 946684800000,
                modifiedAt: 978307200000,
                creationTimePreserved: true,
                modificationTimePreserved: true,
                message: null
              }
            }
          ]
        }}
      />
    );

    expect(markup).toContain("导入到 <strong>故事片段</strong>");
    expect(markup).toContain("已导入 1");
    expect(markup).toContain("重复 1");
    expect(markup).toContain("雨.txt");
    expect(markup).toContain("UTF-8");
    expect(markup).toContain("创建/修改时间已保留");
    expect(markup).toContain("建在目录最外层");
    expect(markup).toContain("已保留 1 个文件夹");
    expect(markup).toContain("批次 018f0000");
    expect(markup).toContain("总集：2026-08-31 集合 01");
    expect(markup).toContain("已继续最近批次");
    expect(markup).toContain("处理刚导入的 1 篇文档");
    expect(markup).toContain("稍后处理");
  });

  it("disables export when there is no persistent active document", () => {
    const markup = renderToStaticMarkup(
      <TransferDialog
        {...handlers}
        targetFolderName="根目录"
        allowDuplicates={false}
        busy={false}
        error={null}
        importReport={null}
        docxImportReport={null}
        exportReport={null}
        exportDocumentTitle={null}
        aiImportDocumentCount={0}
        aiImportPromptVisible={false}
        aiQueueBusy={false}
        aiQueueNotice={null}
        aiPreferences={{ title: true, polish: false, organization: true, executionMode: "review_gated" }}
      />
    );

    expect(markup).toContain("当前没有可导出的文档");
    expect(markup).toMatch(/<button[^>]*disabled=""[^>]*>导出当前文档…<\/button>/);
  });

  it("keeps a successful import visible when aggregate finalization needs attention", () => {
    const markup = renderToStaticMarkup(
      <TransferDialog
        {...handlers}
        targetFolderName="根目录"
        allowDuplicates={false}
        busy={false}
        error={null}
        exportReport={null}
        exportDocumentTitle={null}
        docxImportReport={null}
        importReport={{
          cancelled: false,
          batchId: null,
          aggregateFolderId: null,
          aggregateFolderName: null,
          batchReused: false,
          batchStartedAt: null,
          batchReuseExpiresAt: null,
          aggregateError: "总集写入被测试约束拒绝",
          importedDocumentIds: ["018f0000-0000-7000-8000-000000000002"],
          sourceRoot: null,
          rootFolderId: null,
          selectedCount: 1,
          importedCount: 1,
          duplicateCount: 0,
          emptyCount: 0,
          unsupportedCount: 0,
          failedCount: 0,
          totalBytes: 16,
          elapsedMs: 3,
          createdFolders: [],
          items: []
        }}
        aiImportDocumentCount={1}
        aiImportPromptVisible
        aiQueueBusy={false}
        aiQueueNotice={null}
        aiPreferences={{ title: true, polish: false, organization: true, executionMode: "review_gated" }}
      />
    );

    expect(markup).toContain("已导入 1");
    expect(markup).toContain("文档已导入，但未能加入总集");
    expect(markup).toContain("处理刚导入的 1 篇文档");
  });

  it("shows DOCX migration scope and per-file statistics", () => {
    const markup = renderToStaticMarkup(
      <TransferDialog
        {...handlers}
        targetFolderName="旧稿"
        allowDuplicates={false}
        busy={false}
        error={null}
        importReport={null}
        exportReport={null}
        exportDocumentTitle={null}
        docxImportReport={{
          cancelled: false,
          batchId: "018f0000-0000-7000-8000-000000000098",
          aggregateFolderId: "018f0000-0000-7000-8000-000000000087",
          aggregateFolderName: "2026-08-31 集合 02",
          batchReused: false,
          batchStartedAt: 1_800_000_000_000,
          batchReuseExpiresAt: 1_800_000_600_000,
          aggregateError: null,
          importedDocumentIds: ["018f0000-0000-7000-8000-000000000001"],
          selectedCount: 1,
          importedCount: 1,
          duplicateCount: 0,
          emptyCount: 0,
          failedCount: 0,
          totalBytes: 122000,
          totalCharacters: 60000,
          totalParagraphs: 320,
          totalHeadings: 8,
          ignoredImageCount: 2,
          elapsedMs: 35,
          items: [
            {
              sourcePath: "C:\\ideas\\旧长篇.docx",
              fileName: "旧长篇.docx",
              status: "imported",
              documentId: "018f0000-0000-7000-8000-000000000001",
              message: "正文与标题已迁移；2 张内嵌图片暂未导入",
              characterCount: 60000,
              paragraphCount: 320,
              headingCount: 8,
              ignoredImageCount: 2,
              timestamps: {
                createdAt: 946684800000,
                modifiedAt: 978307200000,
                creationTimePreserved: true,
                modificationTimePreserved: true,
                message: null
              }
            }
          ]
        }}
        aiImportDocumentCount={1}
        aiImportPromptVisible
        aiQueueBusy={false}
        aiQueueNotice={null}
        aiPreferences={{ title: true, polish: false, organization: true, executionMode: "review_gated" }}
      />
    );

    expect(markup).toContain("导入 Word");
    expect(markup).toContain("DOCX 迁移报告");
    expect(markup).toContain("60,000 字符");
    expect(markup).toContain("2 张图片未导入");
    expect(markup).toContain("总集：2026-08-31 集合 02");
    expect(markup).toContain("批次 018f0000");
    expect(markup).toContain("导入不会改动原文件");
  });

  it("reports a successful export even when one filesystem time cannot be preserved", () => {
    const markup = renderToStaticMarkup(
      <TransferDialog
        {...handlers}
        targetFolderName="根目录"
        allowDuplicates={false}
        busy={false}
        error={null}
        importReport={null}
        docxImportReport={null}
        exportDocumentTitle="时间测试"
        exportReport={{
          cancelled: false,
          path: "C:\\ideas\\时间测试.md",
          sizeBytes: 128,
          assetCount: 0,
          assetDirectory: null,
          timestamps: {
            createdAt: 946684800000,
            modifiedAt: 978307200000,
            creationTimePreserved: false,
            modificationTimePreserved: true,
            message: "创建时间未保留：测试文件系统拒绝写入"
          }
        }}
        aiImportDocumentCount={0}
        aiImportPromptVisible={false}
        aiQueueBusy={false}
        aiQueueNotice={null}
        aiPreferences={{ title: true, polish: false, organization: true, executionMode: "review_gated" }}
      />
    );

    expect(markup).toContain("已导出 128 B");
    expect(markup).toContain("创建时间未保留：测试文件系统拒绝写入");
  });
});
