import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HistoryDialog, HistoryRestorePreview } from "./HistoryDialog";

describe("HistoryDialog", () => {
  it("separates body and title history counts", () => {
    const markup = renderToStaticMarkup(
      <HistoryDialog
        documentTitle="当前标题"
        currentBody="当前正文"
        currentKind="独立故事"
        currentFolderId="current-folder"
        revisions={[{
          id: "body-revision",
          documentId: "document-id",
          createdAt: 1_700_000_000_000,
          reason: "periodic",
          title: "当时标题",
          body: "当时正文",
          kind: "未分类",
          folderId: "inbox",
          occurrences: [
            {
              id: "body-revision",
              createdAt: 1_700_000_000_000,
              reason: "periodic",
              title: "当时标题",
              kind: "未分类",
              folderId: "inbox"
            },
            {
              id: "same-body-occurrence",
              createdAt: 1_699_999_000_000,
              reason: "before_ai_polish",
              title: "当时标题",
              kind: "未分类",
              folderId: "inbox"
            }
          ]
        }]}
        titleRevisions={[{
          id: "title-revision",
          documentId: "document-id",
          createdAt: 1_700_000_100_000,
          reason: "before_manual_title",
          title: "旧标题"
        }]}
        organizationRevisions={[{
          id: "organization-revision",
          documentId: "document-id",
          createdAt: 1_700_000_200_000,
          reason: "before_ai_organization",
          documentType: "续作",
          typeLocked: true,
          seriesName: "午夜列车",
          seriesLocked: true,
          tags: [{ name: "列车", source: "manual", locked: true }]
        }]}
        loading={false}
        error={null}
        onClose={() => undefined}
        onRestore={async () => true}
        onRestoreTitle={() => undefined}
        onRestoreOrganization={() => undefined}
      />
    );

    expect(markup).toContain("正文历史 · 1 组 / 2 次");
    expect(markup).toContain("标题历史 · 1");
    expect(markup).toContain("整理历史 · 1");
    expect(markup).toContain("当时正文");
    expect(markup).toContain("查看差异");
    expect(markup).toContain("相同正文共记录 2 次");
    expect(markup).toContain("正文恢复先确认红绿差异");
  });

  it("renders exact restore direction, metadata changes and a confirmation action", () => {
    const markup = renderToStaticMarkup(
      <HistoryRestorePreview
        currentBody="当前正文"
        currentTitle="当前标题"
        currentKind="独立故事"
        currentFolderId="current-folder"
        revision={{
          id: "revision-id",
          documentId: "document-id",
          createdAt: 1_700_000_000_000,
          reason: "periodic",
          title: "历史标题",
          body: "历史正文",
          kind: "二创",
          folderId: "historical-folder",
          occurrences: []
        }}
        loading={false}
        error={null}
        onCancel={() => undefined}
        onConfirm={async () => true}
      />
    );

    expect(markup).toContain("恢复前确认差异");
    expect(markup).toContain("<del>当前</del>");
    expect(markup).toContain("<ins>历史</ins>");
    expect(markup).toContain("标题将恢复为“历史标题”");
    expect(markup).toContain("类型将恢复为“二创”");
    expect(markup).toContain("普通文件夹归属将恢复到当时位置");
    expect(markup).toContain("标签、总集归属和整理历史不随正文历史恢复");
    expect(markup).toContain("确认恢复");
  });
});
