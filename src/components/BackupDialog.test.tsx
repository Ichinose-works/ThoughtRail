import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BackupDialog } from "./BackupDialog";

describe("BackupDialog", () => {
  it("keeps disaster-recovery backup and readable whole-library export distinct", () => {
    const markup = renderToStaticMarkup(
      <BackupDialog
        embedded
        backups={[]}
        loading={false}
        creating={false}
        verifyingId={null}
        warning={null}
        error={null}
        lastDrill={null}
        libraryExportBusy={false}
        libraryExportReport={{
          cancelled: false,
          scopeKind: "library",
          scopeLabel: "ThoughtRail 想法库",
          selectedCount: 3,
          exportedCount: 3,
          failedCount: 0,
          createdDirectoryCount: 2,
          rootDirectory: "C:\\Exports\\ThoughtRail 想法库",
          directoryIssues: [],
          items: []
        }}
        libraryExportError={null}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onVerify={vi.fn()}
        onOpenDirectory={vi.fn()}
        onExportLibrary={vi.fn()}
      />
    );

    expect(markup).toContain("整库副本，用于出错后找回");
    expect(markup).toContain("数据库备份");
    expect(markup).toContain("导出整个想法库");
    expect(markup).toContain("只按普通文件夹结构导出，每篇文档仅出现一次");
    expect(markup).toContain("Markdown 导出不能替代数据库灾难恢复备份");
    expect(markup).toContain("已导出 3/3 篇");
  });

  it("shows a readable-export failure without hiding database backup controls", () => {
    const markup = renderToStaticMarkup(
      <BackupDialog
        embedded
        backups={[]}
        loading={false}
        creating={false}
        verifyingId={null}
        warning={null}
        error={null}
        lastDrill={null}
        libraryExportBusy={false}
        libraryExportReport={null}
        libraryExportError="无法创建范围导出目录"
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onVerify={vi.fn()}
        onOpenDirectory={vi.fn()}
        onExportLibrary={vi.fn()}
      />
    );

    expect(markup).toContain("无法创建范围导出目录");
    expect(markup).toContain("立即备份");
    expect(markup).toContain("选择位置并导出");
  });
});
