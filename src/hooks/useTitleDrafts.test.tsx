// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTitleDrafts } from "./useTitleDrafts";

it("preserves unconfirmed input when closing makes the window inert, while allowing an explicit single-close flush", async () => {
  const save = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"), root = createRoot(host);
  let current!: ReturnType<typeof useTitleDrafts>;
  function Probe() {
    current = useTitleDrafts(save, undefined,
      [{ id: "a", initialTitle: "原标题", value: "未确认标题", inline: true }]);
    return null;
  }
  await act(async () => root.render(<Probe />));
  try {
  act(() => {
    current.pauseAutomaticCommit();
    current.editorProps("a").onBlurSave?.("未确认标题");
  });
  expect(save).not.toHaveBeenCalled();
  expect(current.snapshot()[0].value).toBe("未确认标题");
  await act(async () => { await current.flush(); });
  expect(save).toHaveBeenCalledWith("a", "未确认标题");
  expect(current.snapshot()).toEqual([]);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("discards an unconfirmed selection preview on switching and waits for its explicit save on close", async () => {
  let finish!: () => void;
  const save = vi.fn(async () => new Promise<void>(resolve => { finish = resolve; }));
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let titles!: ReturnType<typeof useTitleDrafts>;
  function Probe() { titles = useTitleDrafts(save); return null; }
  await act(async () => root.render(<Probe />));
  try {
    await act(async () => { titles.startAtCaret("a", "原题", "待确认的选段"); });
    expect(titles.snapshot()).toEqual([]);
    await act(async () => { expect(await titles.flush()).toBe(true); });
    expect(save).not.toHaveBeenCalled();
    act(() => {
      expect(titles.startAtCaret("a", "原题")).toBe(false);
      titles.start("a", "原题");
    });
    expect(titles.drafts.get("a")?.value).toBe("原题");
    await act(async () => { expect(await titles.flush()).toBe(true); });
    expect(save).not.toHaveBeenCalled();
    act(() => { titles.cancel("a"); titles.startAtCaret("b", "原题", "另篇的选段"); });
    let flushed = false;
    await act(async () => {
      void titles.commit("b");
      void titles.flush().then(() => { flushed = true; });
    });
    expect(flushed).toBe(false);
    expect(save.mock.calls).toEqual([["b", "另篇的选段"]]);
    await act(async () => { finish(); });
    expect(flushed).toBe(true);
    expect(titles.drafts.size).toBe(0);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});

it("retains an explicitly confirmed preview after a storage error for retry or safe close", async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error("磁盘暂不可写")).mockResolvedValueOnce(undefined);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  let titles!: ReturnType<typeof useTitleDrafts>;
  function Probe() { titles = useTitleDrafts(save); return null; }
  await act(async () => root.render(<Probe />));
  try {
    act(() => { titles.startAtCaret("a", "原题", "已确认标题"); });
    await act(async () => { expect(await titles.commit("a")).toBe(false); });
    expect(titles.drafts.get("a")?.error).toContain("磁盘");
    expect(titles.snapshot()).toMatchObject([{ id: "a", value: "已确认标题" }]);
    await act(async () => { expect(await titles.flush()).toBe(true); });
    expect(save.mock.calls).toEqual([["a", "已确认标题"], ["a", "已确认标题"]]);
  } finally { await act(async () => root.unmount()); vi.unstubAllGlobals(); }
});
