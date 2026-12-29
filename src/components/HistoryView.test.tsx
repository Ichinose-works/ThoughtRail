// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { RevisionEntry } from "../types";
import { DocumentHistory } from "./HistoryView";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let host: HTMLElement, root: Root;
beforeEach(() => { host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

const at = new Date(2026, 5, 3, 21, 40).getTime();
const revision = (id: string, body: string, createdAt: number, extra: Partial<RevisionEntry> = {}): RevisionEntry => ({
  id, documentId: "doc", createdAt, reason: "periodic", title: "当前标题", body, kind: "资料", folderId: "here",
  occurrences: [{ id, createdAt, reason: "periodic", title: "当前标题", kind: "资料", folderId: "here" }], ...extra
});
const base = {
  title: "当前标题", body: "当前正文", kind: "资料", seriesName: null, tags: ["夜班"], folderId: "here",
  revisions: [revision("body", "历史正文", at), revision("moved", "当前正文", at - 60_000, { title: "旧标题", kind: "续作", folderId: "elsewhere" })],
  titleRevisions: [{ id: "title", documentId: "doc", createdAt: at - 30_000, reason: "before_manual_title", title: "更早的标题" }],
  organizationRevisions: [{ id: "labels", documentId: "doc", createdAt: at - 90_000_000, reason: "before_ai_organization", documentType: "未分类" as const,
    typeLocked: false, seriesName: "午夜列车", seriesLocked: false, tags: [{ name: "列车", source: "manual" as const, locked: true }] }],
  loading: false, error: null
};
const options = () => [...host.querySelectorAll<HTMLElement>('[role="option"]')];
const text = (selector: string) => host.querySelector(selector)?.textContent;
const button = (name: string) => [...host.querySelectorAll("button")].find(item => item.textContent === name || item.ariaLabel === name);

it("puts text, titles and labels on one timeline and shows exactly what each would change", async () => {
  const calls = { onClose: vi.fn(), onRestored: vi.fn(), onRestore: vi.fn(async () => true), onRestoreTitle: vi.fn(async () => true), onRestoreOrganization: vi.fn(async () => true) };
  await act(async () => root.render(<DocumentHistory {...base} {...calls} />));
  expect(options().map(item => item.textContent)).toEqual(["21:404 字", "21:39《更早的标题》改名前", "21:394 字", "20:40#列车AI 整理前"]);
  expect([...host.querySelectorAll(".history-view__list h3")].map(item => item.textContent)).toEqual(["6月3日", "6月2日"]);

  expect(text(".history-page__text del")).toBe("当前");
  expect(text(".history-page__text ins")).toBe("历史");
  expect(text(".history-view__counts")).toBe("删去 2 字找回 2 字");

  await act(async () => options()[2].click());
  expect(text(".history-page h1")).toBe("当前标题 旧标题");
  expect(text(".history-page__changes")).toBe("类型恢复为「续作」；文件夹恢复到当时的位置");

  await act(async () => options()[3].click());
  expect(text(".history-page__labels")).toBe("资料  #夜班午夜列车  #列车");
  await act(async () => button("恢复标签")!.click());
  expect(calls.onRestoreOrganization).toHaveBeenCalledExactlyOnceWith("labels");
  expect(calls.onRestored).toHaveBeenCalledWith(expect.stringMatching(/^已恢复标签到 6月2日/));
  expect(calls.onClose).toHaveBeenCalledOnce();
  expect(calls.onRestore).not.toHaveBeenCalled();
});

it("can still restore labels that read the same, since what is locked may differ", async () => {
  const calls = { onClose: vi.fn(), onRestore: vi.fn(async () => true), onRestoreTitle: vi.fn(async () => true), onRestoreOrganization: vi.fn(async () => true) };
  await act(async () => root.render(<DocumentHistory {...base} {...calls} kind="未分类" seriesName="午夜列车" tags={["列车"]} revisions={[]} titleRevisions={[]} />));
  expect(text(".history-page__labels")).toBe("午夜列车  #列车");
  await act(async () => button("恢复标签")!.click());
  expect(calls.onRestoreOrganization).toHaveBeenCalledExactlyOnceWith("labels");
});

it("passes the text it compared against, stays open on failure, and offers nothing for an identical version", async () => {
  const calls = { onClose: vi.fn(), onRestore: vi.fn(async () => false), onRestoreTitle: vi.fn(async () => true), onRestoreOrganization: vi.fn(async () => true) };
  await act(async () => root.render(<DocumentHistory {...base} {...calls} revisions={[base.revisions[0], revision("same", "当前正文", at - 120_000)]} titleRevisions={[]} organizationRevisions={[]} />));
  await act(async () => button("恢复这一版")!.click());
  expect(calls.onRestore).toHaveBeenCalledExactlyOnceWith("body", "当前正文");
  expect(calls.onClose).not.toHaveBeenCalled();
  await act(async () => { host.querySelector('[role="listbox"]')!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })); });
  expect(options()[1].getAttribute("aria-selected")).toBe("true");
  expect(button("恢复这一版")).toBeUndefined();
  expect(text(".history-view__same")).toBe("与当前相同");
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(calls.onClose).toHaveBeenCalledOnce();
});
