import { describe, expect, it } from "vitest";
import type { AiOrganizationPreparation, ThoughtDocument } from "../types";
import {
  canRefreshFromOrganizationPreparation,
  organizationPreparationMatchesDocument
} from "./organization";

const preparedDocument: ThoughtDocument = {
  id: "document-id",
  title: "雨夜列车",
  titleOrigin: "manual",
  titleLocked: true,
  body: "候选生成时正文",
  folderId: "story-folder",
  kind: "独立原创故事",
  typeLocked: false,
  seriesName: "午夜列车",
  seriesLocked: false,
  tags: ["夜雨", "列车"],
  status: "organized",
  updatedLabel: "今天",
  updatedAt: 100,
  sequence: 0,
  viewState: { documentId: "document-id", anchor: 0, head: 0, scrollTop: 0, updatedAt: 100 }
};

const preparation: AiOrganizationPreparation = {
  document: preparedDocument,
  snapshotToken: "a".repeat(64)
};

describe("organizationPreparationMatchesDocument", () => {
  it("accepts an unchanged document regardless of tag display order", () => {
    expect(
      organizationPreparationMatchesDocument(preparation, {
        ...preparedDocument,
        tags: ["列车", "夜雨"]
      })
    ).toBe(true);
  });

  it("blocks unsaved body edits even when updatedAt has not changed", () => {
    expect(
      organizationPreparationMatchesDocument(preparation, {
        ...preparedDocument,
        body: "模型运行期间继续输入的新正文",
        updatedAt: preparedDocument.updatedAt
      })
    ).toBe(false);
  });

  it("blocks same-timestamp organization and tag changes", () => {
    expect(
      organizationPreparationMatchesDocument(preparation, {
        ...preparedDocument,
        kind: "资料",
        tags: ["列车", "新标签"],
        updatedAt: preparedDocument.updatedAt
      })
    ).toBe(false);
  });

  it("never refreshes local state over newer unsaved typing", () => {
    expect(canRefreshFromOrganizationPreparation(true, "刚输入的新正文", "数据库旧正文"))
      .toBe(false);
    expect(canRefreshFromOrganizationPreparation(false, "刚输入的新正文", "数据库旧正文"))
      .toBe(false);
    expect(canRefreshFromOrganizationPreparation(false, "数据库正文", "数据库正文"))
      .toBe(true);
  });
});
