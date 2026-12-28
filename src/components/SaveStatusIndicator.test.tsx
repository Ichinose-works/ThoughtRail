import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SaveStatusIndicator } from "./SaveStatusIndicator";
import type { DocumentSaveStatus } from "../types";

describe("save feedback", () => {
  it.each(["draft", "pending", "saving", "saved"] as const)("does not flash the internal %s state", (state) => {
    const markup = renderToStaticMarkup(<SaveStatusIndicator status={{ state } as DocumentSaveStatus} />);
    expect(markup).toContain("自动保存已开启");
    expect(markup).not.toContain("保存异常");
    expect(markup).toContain("最新输入可能仍在等待写入");
  });
  it.each(["error", "conflict"] as const)("shows %s and its reason independently of AI", (state) => {
    const markup = renderToStaticMarkup(<SaveStatusIndicator status={{ state, message: "正文未写入：磁盘或版本问题" }} />);
    expect(markup).toContain("保存异常");
    expect(markup).toContain("正文未写入：磁盘或版本问题");
    expect(markup).toContain('role="alert"');
    expect(renderToStaticMarkup(<SaveStatusIndicator status={{ state: "saved" }} />)).not.toContain("保存异常");
  });
});
