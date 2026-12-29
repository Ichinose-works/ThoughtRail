// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { DocumentTabs } from "./DocumentTabs";
import type { ThoughtDocument } from "../types";

it("updates temporary labels from lifecycle and the existing preference without changing title or tab identity", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host);
  const doc = { id: "new", title: "无标题 12", body: "", temporaryDraft: true } as ThoughtDocument;
  const render = async (indicator = true) => act(async () => root.render(<DocumentTabs
    documentMap={new Map([[doc.id, doc]])} pinnedIds={[doc.id]} previewId={null} activeId={doc.id}
    temporaryDraftIndicator={indicator} onActivate={vi.fn()} onClosePinned={vi.fn()} />));
  try {
    await render(); const tab = host.querySelector('[role="tab"]');
    expect(tab?.textContent).toBe("无标题 12临时");
    await render(false); expect(tab?.textContent).toBe("无标题 12");
    // Nothing written is lost on closing, so text takes the mark away.
    doc.body = "六点开船。"; await render(); expect(tab?.textContent).toBe("无标题 12"); doc.body = "";
    doc.temporaryDraft = false; await render();
    expect(tab?.textContent).toBe("无标题 12");
    expect(host.querySelector('[role="tab"]')).toBe(tab);
    expect(doc.title).toBe("无标题 12");
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("keeps a background preview without activating or closing it", async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  const root = createRoot(host);
  const keep = vi.fn(), activate = vi.fn(), close = vi.fn();
  const docs = ["原稿", "地图"].map(id => [id, { id, title: id } as ThoughtDocument] as const);
  try {
    await act(async () => root.render(<DocumentTabs documentMap={new Map(docs)} activeId="原稿"
      pinnedIds={["原稿"]} previewId="地图" onPinPreview={keep} onActivate={activate} onClosePinned={close} />));
    const pin = host.querySelector<HTMLButtonElement>('[aria-label="固定页签 地图"]')!;
    const mouseDown = () => new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    expect(pin.dispatchEvent(mouseDown())).toBe(false);
    pin.click();
    expect(keep).toHaveBeenCalledWith("地图");
    expect(activate).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-selected="true"]')?.textContent).toBe("原稿");
    const closeMap = host.querySelector<HTMLButtonElement>('[aria-label="关闭 地图"]')!;
    expect(closeMap.dispatchEvent(mouseDown())).toBe(false);
    closeMap.click();
    expect(close).toHaveBeenCalledWith("地图");
    expect(activate).not.toHaveBeenCalled();
    expect(host.querySelector('[aria-label="关闭 原稿"]')!.dispatchEvent(mouseDown())).toBe(true);
  } finally { await act(async () => root.unmount()); }
});
