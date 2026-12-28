// @vitest-environment jsdom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OperationNotice, useOperationNotice } from "./OperationNotice";
import { SaveStatusIndicator } from "./SaveStatusIndicator";
import { TrashUndoToast } from "./TrashUndoToast";
let root: Root;
let container: HTMLDivElement;
let publish: ReturnType<typeof useOperationNotice>[1];
beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  function Probe() {
    const [value, set] = useOperationNotice(); publish = set;
    return <><OperationNotice notice={value} /><SaveStatusIndicator status={{ state: "conflict", message: "另一窗口已修改" }} />
      <TrashUndoToast message="移动完成" busy={false} onUndo={() => {}} onDismiss={() => {}} /></>;
  }
  act(() => root.render(<StrictMode><Probe /></StrictMode>));
});
afterEach(() => { act(() => root.unmount()); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });
it("merges repeated successes, expires in 1.9 seconds and leaves conflict and undo access intact", () => {
  act(() => publish("成功"));
  act(() => vi.advanceTimersByTime(1000));
  act(() => publish("成功"));
  expect(container.querySelectorAll(".operation-notice--expires")).toHaveLength(1);
  act(() => vi.advanceTimersByTime(1800)); expect(container.textContent).toContain("成功");
  act(() => vi.advanceTimersByTime(100)); expect(container.textContent).not.toContain("成功");
  expect(container.textContent).toContain("保存异常"); expect(container.textContent).toContain("另一窗口已修改");
  expect(container.textContent).toContain("撤销");
});
it("never lets an old success timer dismiss a later warning, then expires a later success", () => {
  act(() => publish("成功")); act(() => vi.advanceTimersByTime(1700));
  act(() => publish("刷新失败，需处理", true)); act(() => vi.advanceTimersByTime(20_000));
  expect(container.textContent).toContain("刷新失败，需处理");
  expect(container.querySelector(".operation-notice--expires")).toBeNull();
  act(() => publish("恢复正常")); act(() => vi.advanceTimersByTime(1900));
  expect(container.textContent).not.toContain("恢复正常");
});
