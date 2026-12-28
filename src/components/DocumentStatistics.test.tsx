import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import {
  DocumentStatistics,
  DocumentStatisticsPanel,
  documentStatisticsTriggerText
} from "./DocumentStatistics";

function documentWithSelection(anchor: number, head: number): ThoughtDocument {
  return {
    id: "document-1",
    title: "统计测试",
    body: "中文 e\u0301 😀\n第二段",
    folderId: "inbox",
    kind: "灵感碎片",
    tags: [],
    updatedLabel: "刚刚",
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    sequence: 0,
    viewState: { documentId: "document-1", anchor, head, scrollTop: 0, updatedAt: 0 }
  };
}

describe("DocumentStatistics", () => {
  it("labels the whole-document count explicitly as a word count", () => {
    const markup = renderToStaticMarkup(
      <DocumentStatistics document={documentWithSelection(0, 0)} />
    );
    expect(markup).toContain("7 字");
    expect(markup).toContain("查看详细统计");
    expect(markup).not.toContain("已选");
  });

  it("uses the current editor selection for the compact status", () => {
    const markup = renderToStaticMarkup(
      <DocumentStatistics document={documentWithSelection(0, 2)} />
    );
    expect(markup).toContain("已选 2 / 7 字");
  });

  it("formats compact counts consistently and renders a non-modal application panel", () => {
    expect(documentStatisticsTriggerText(850, null)).toBe("850 字");
    expect(documentStatisticsTriggerText(850, 120)).toBe("已选 120 / 850 字");
    const markup = renderToStaticMarkup(
      <DocumentStatisticsPanel
        document={documentWithSelection(0, 2)}
        panelId="statistics-panel"
        onClose={() => undefined}
      />
    );
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="false"');
    expect(markup).toContain('aria-labelledby="statistics-panel-title"');
    expect(markup).toContain('aria-label="关闭详细统计"');
  });
});
