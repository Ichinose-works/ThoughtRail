import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ThoughtDocument } from "../types";
import { OrganizeDialog } from "./OrganizeDialog";

const document: ThoughtDocument = {
  id: "018f2457-9d20-7ca1-bb4c-100000000001",
  title: "雨夜列车",
  body: "正文",
  folderId: "inbox",
  kind: "二次创作",
  typeLocked: true,
  seriesName: "午夜车站",
  seriesLocked: false,
  tags: ["列车", "悬疑"],
  updatedLabel: "今天",
  sequence: 0,
  viewState: { documentId: "018f2457-9d20-7ca1-bb4c-100000000001", anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
};

describe("OrganizeDialog", () => {
  it("shows current structured fields, locks and canonical tag preview", () => {
    const markup = renderToStaticMarkup(
      <OrganizeDialog
        document={document}
        saving={false}
        error={null}
        onSave={vi.fn()}
        onClose={vi.fn()}
      />
    );

    expect(markup).toContain("人工整理");
    expect(markup).toMatch(/value="二次创作" selected=""/);
    expect(markup).toContain("checked=\"\"");
    expect(markup).toContain("午夜车站");
    expect(markup).toContain("2/30");
    expect(markup).toContain("#列车");
    expect(markup).toContain("#悬疑");
    expect(markup).toContain("独立整理历史");
  });
});
