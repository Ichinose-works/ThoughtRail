// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LibraryTitleRunPanel } from "./LibraryTitleRunPanel";
import type { LibraryTitleRunView } from "../hooks/useLibraryTitleRun";

let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); });
afterEach(async () => { await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });

async function show(run: LibraryTitleRunView | null) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const handlers = { onPause: vi.fn(), onResume: vi.fn(), onStop: vi.fn() };
  await act(async () => root.render(<LibraryTitleRunPanel run={run} {...handlers} />));
  const button = (label: string) => [...host.querySelectorAll("button")].find(item => item.textContent === label);
  return { host, handlers, button };
}

const running: LibraryTitleRunView = { status: "running", total: 37, titled: 12, skipped: 0, waiting: false, simulated: false };

it("shows progress with pause and stop while running", async () => {
  const panel = await show(running);
  expect(panel.host.querySelector('[role="status"]')?.textContent).toBe("全库拟题 · 已拟 12 / 37");
  expect(panel.button("继续")).toBeUndefined();
  await act(async () => panel.button("暂停")!.click());
  await act(async () => panel.button("停止")!.click());
  expect(panel.handlers.onPause).toHaveBeenCalledOnce();
  expect(panel.handlers.onStop).toHaveBeenCalledOnce();
});

it("offers continue when paused and shows why", async () => {
  const panel = await show({ ...running, status: "paused", skipped: 2, simulated: true, message: "连续两篇拟题失败：连接被拒绝。" });
  expect(panel.host.querySelector('[role="status"]')?.textContent).toBe("模拟拟题 · 已拟 12 / 37 · 跳过 2 · 已暂停");
  expect(panel.host.querySelector('[role="alert"]')?.textContent).toContain("连接被拒绝");
  expect(panel.button("暂停")).toBeUndefined();
  await act(async () => panel.button("继续")!.click());
  expect(panel.handlers.onResume).toHaveBeenCalledOnce();
});

it("says when it waits for other AI work, and renders nothing without a run", async () => {
  const panel = await show({ ...running, waiting: true });
  expect(panel.host.textContent).toContain("等待其他 AI 任务");
  await act(async () => root.render(<LibraryTitleRunPanel run={null} onPause={vi.fn()} onResume={vi.fn()} onStop={vi.fn()} />));
  expect(panel.host.childElementCount).toBe(0);
});
