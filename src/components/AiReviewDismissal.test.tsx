// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { TitleSuggestionDialog } from "./TitleSuggestionDialog";
import { OrganizationSuggestionDialog } from "./OrganizationSuggestionDialog";
import { buildMockDocuments } from "../data/mock";

it.each(["title", "organization"])("%s closes viewing without rejection, cancellation or a new request", async kind => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const onClose = vi.fn(), onReject = vi.fn(), onCancel = vi.fn(), onRetry = vi.fn();
  const base = { providerLabel: "测试", usesCloud: false, cancelling: false, error: null,
    onClose, onReject, onCancel, onRetry, onApply: vi.fn() };
  const render = async (generating = false, applying = false) => act(async () => root.render(kind === "title"
    ? <TitleSuggestionDialog {...base} generating={generating} applying={applying} documentTitle="测试文档"
      candidate={{ title: "保留的候选", reason: "理由", confidence: 1, elapsedMs: 1, model: "test", inputTruncated: false }} />
    : <OrganizationSuggestionDialog {...base} generating={generating} applying={applying} document={buildMockDocuments(1)[0]} applicationBlocked={false}
      candidate={{ documentType: "资料", seriesName: null, tags: ["甲"], reason: "保留的候选", confidence: 1, elapsedMs: 1, model: "test", inputTruncated: false }} />));
  try {
    await render();
    await act(async () => host.querySelector<HTMLElement>('.dialog-close')!.click());
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    await act(async () => host.querySelector('.dialog-backdrop')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(3);
    expect(onReject).not.toHaveBeenCalled(); expect(onCancel).not.toHaveBeenCalled(); expect(onRetry).not.toHaveBeenCalled();
    await render();
    expect(host.textContent).toContain('保留的候选');
    await act(async () => [...host.querySelectorAll('button')].find(el => el.textContent === '拒绝结果')!.click());
    expect(onReject).toHaveBeenCalledOnce();
    await render(true);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(4); expect(onCancel).not.toHaveBeenCalled();
    await render(false, true);
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(onClose).toHaveBeenCalledTimes(4);
  } finally { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
