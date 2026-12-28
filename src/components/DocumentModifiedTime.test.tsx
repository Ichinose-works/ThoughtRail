// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { ThoughtDocument } from "../types";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
it("ticks only at boundaries, stops for fixed dates and cleans up timers without changing document data", () => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const now = new Date(2026, 8, 12, 12).getTime(); vi.setSystemTime(now);
  const doc = { updatedAt: now, updatedLabel: "刚刚" } as ThoughtDocument;
  const original = JSON.stringify(doc);
  const container = document.createElement("div"); const root = createRoot(container);
  try {
    act(() => root.render(<StrictMode><DocumentModifiedTime document={doc} /></StrictMode>));
    expect(vi.getTimerCount()).toBe(1);
    act(() => vi.advanceTimersByTime(299_999)); expect(container.textContent).toBe("刚刚");
    act(() => vi.advanceTimersByTime(1)); expect(container.textContent).toBe("5 分钟前");
    expect(container.querySelector("span")?.title).toContain("修改时间：");
    act(() => root.render(<DocumentModifiedTime document={{ ...doc, displayModifiedAt: Date.now() }} />));
    expect(container.textContent).toBe("刚刚"); expect(container.querySelector("span")?.title).toContain("待保存");
    act(() => root.render(<DocumentModifiedTime document={{ ...doc, updatedAt: now - 7 * 86400_000 }} />));
    expect(container.textContent).toBe("2026-09-05"); expect(vi.getTimerCount()).toBe(0);
    expect(JSON.stringify(doc)).toBe(original);
  } finally { act(() => root.unmount()); vi.useRealTimers(); vi.unstubAllGlobals(); }
});
