// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { buildMockDocuments } from "../data/mock";
import { OrganizationSuggestionDialog } from "./OrganizationSuggestionDialog";

it("applies only checked suggestions, including none, without implying deletion of existing tags", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host); const apply = vi.fn();
  try {
    await act(async () => root.render(<OrganizationSuggestionDialog document={buildMockDocuments(1)[0]}
      providerLabel="测试" usesCloud={false} candidate={{ documentType: "资料", seriesName: null,
        tags: ["甲", "乙"], reason: "测试", confidence: 1, model: "test", elapsedMs: 1, inputTruncated: false }}
      generating={false} cancelling={false} applying={false} error={null} applicationBlocked={false}
      onRetry={vi.fn()} onCancel={vi.fn()} onApply={apply} onClose={vi.fn()} />));
    const checks = [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    const button = [...host.querySelectorAll('button')].find((item) => item.textContent === "确认应用整理")!;
    await act(async () => checks[1].click());
    await act(async () => button.click());
    expect(apply).toHaveBeenLastCalledWith(["甲"]);
    await act(async () => checks[0].click());
    await act(async () => button.click());
    expect(apply).toHaveBeenLastCalledWith([]);
    expect(host.textContent).toContain("已有标签全部保留");
    expect(host.textContent).toContain("本次添加 0 个选中标签");
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

describe("OrganizationSuggestionDialog", () => {
  it("shows candidates while explaining locked fields and explicit confirmation", () => {
    const markup = renderToStaticMarkup(
      <OrganizationSuggestionDialog
        providerLabel="Claude"
        usesCloud
        document={{
          id: "document-id",
          title: "雨夜列车",
          body: "正文",
          folderId: "inbox",
          kind: "独立原创故事",
          typeLocked: true,
          seriesName: "午夜列车",
          seriesLocked: true,
          tags: ["列车"],
          updatedLabel: "今天",
          updatedAt: 100,
          sequence: 0,
          viewState: { documentId: "document-id", anchor: 0, head: 0, scrollTop: 0, updatedAt: 100 }
        }}
        candidate={{
          documentType: "续作",
          seriesName: "其他系列",
          tags: ["悬疑", "夜雨"],
          reason: "延续故事",
          confidence: 0.8,
          model: "example-text:small",
          elapsedMs: 1200,
          inputTruncated: false
        }}
        generating={false}
        cancelling={false}
        applying={false}
        error={null}
        applicationBlocked
        forceApplyAvailable
        onRetry={() => undefined}
        onCancel={() => undefined}
        onApply={() => undefined}
        onForceApply={() => undefined}
        onClose={() => undefined}
      />
    );
    expect(markup).toContain("人工已锁定，将保留");
    expect(markup).toContain("#悬疑");
    expect(markup).toContain("确认应用整理");
    expect(markup).toContain("确认后才写入");
    expect(markup).toContain("Claude 候选");
    expect(markup).toContain("正文会发送给 Claude");
    expect(markup).toContain("先保存尚未落盘的正文并核对数据库快照");
    expect(markup).toContain("无视变化仍应用");
    expect(markup).toContain("人工锁定内容仍会保留");
  });
});
