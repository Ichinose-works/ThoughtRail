// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adoptableProposals, ProposedTitleReviewDialog, unchangedSinceShown } from "./ProposedTitleReviewDialog";
import type { ThoughtDocument, ThoughtFolder } from "../types";

const doc = (id: string, updatedAt: number, extra: Partial<ThoughtDocument> = {}) => ({
  id, title: `无标题 ${id}`, body: `${id} 的正文`, folderId: "inbox", status: "active", titleOrigin: "temporary",
  titleLocked: false, proposedTitle: `拟题 ${id}`, updatedAt, createdAt: 1, ...extra
}) as ThoughtDocument;
const folders = [{ id: "inbox", name: "未整理" }] as ThoughtFolder[];

let root: Root, host: HTMLDivElement;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it("lists only adoptable proposals, newest first", () => {
  const listed = adoptableProposals([
    doc("a", 1), doc("b", 3), doc("named", 4, { titleOrigin: "manual" }), doc("locked", 5, { titleLocked: true }),
    doc("trashed", 6, { status: "trashed" }), doc("hidden", 7, { draftVisible: false }), doc("none", 8, { proposedTitle: null })
  ]);
  expect(listed.map(item => item.id)).toEqual(["b", "a"]);
});

it("adopts one row or the checked rows and reports skipped ones", async () => {
  const onAdopt = vi.fn().mockResolvedValueOnce({ adopted: 1, skipped: 0 }).mockResolvedValueOnce({ adopted: 1, skipped: 1 });
  const onShow = vi.fn();
  await act(async () => root.render(<ProposedTitleReviewDialog documents={[doc("a", 1), doc("b", 2)]} folders={folders}
    showDraftTitles={false} onShowDraftTitles={onShow} onAdopt={onAdopt} onClose={() => {}} />));
  const button = (name: string) => [...host.querySelectorAll("button")].find(item => (item.getAttribute("aria-label") ?? item.textContent) === name)!;
  expect([...host.querySelectorAll(".proposed-title-review__text strong")].map(item => item.textContent)).toEqual(["拟题 b", "拟题 a"]);
  expect(button("采纳所选").disabled).toBe(true);
  await act(async () => button("采纳《拟题 a》").click());
  expect(onAdopt).toHaveBeenLastCalledWith([expect.objectContaining({ id: "a" })]);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("已采纳 1 个标题，关闭列表后按 Ctrl+Alt+Z 可撤销这一批");
  await act(async () => host.querySelector<HTMLInputElement>(".proposed-title-review__all input")!.click());
  await act(async () => button("采纳所选（2）").click());
  expect(onAdopt.mock.lastCall![0].map((item: ThoughtDocument) => item.id)).toEqual(["b", "a"]);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("已采纳 1 个标题，关闭列表后按 Ctrl+Alt+Z 可撤销这一批；1 篇的正文或标题已变化，未采纳");
  await act(async () => host.querySelector<HTMLInputElement>(".proposed-title-review__display input")!.click());
  expect(onShow).toHaveBeenCalledWith(true);
});

it("adopts only documents whose body, name and proposal are as the list showed them", () => {
  const shown = [doc("same", 1), doc("body", 2), doc("renamed", 3), doc("reproposed", 4), doc("gone", 5)];
  const stored = new Map([
    doc("same", 7), doc("body", 8, { body: "另写的正文" }), doc("renamed", 9, { title: "新名字" }),
    doc("reproposed", 10, { proposedTitle: "另一个拟题" })
  ].map(item => [item.id, item]));
  expect(unchangedSinceShown(shown, stored)).toEqual([{ documentId: "same", expectedUpdatedAt: 7 }]);
});

it("compares against each row as first shown, even when the same proposal is written again", async () => {
  const onAdopt = vi.fn().mockResolvedValue({ adopted: 0, skipped: 2 });
  const render = (documents: ThoughtDocument[]) => act(async () => root.render(<ProposedTitleReviewDialog documents={documents}
    folders={folders} showDraftTitles={false} onShowDraftTitles={() => {}} onAdopt={onAdopt} onClose={() => {}} />));
  await render([doc("a", 1), doc("b", 2)]);
  await act(async () => host.querySelector<HTMLInputElement>(".proposed-title-review__all input")!.click());
  // Both bodies change after the list opened; one gets the same proposal again.
  await render([doc("a", 5, { body: "改过的正文 a" }), doc("b", 6, { body: "改过的正文 b" })]);
  const adoptChecked = host.querySelector<HTMLButtonElement>(".proposed-title-review__actions .primary-dialog-action")!;
  await act(async () => adoptChecked.click());
  expect(onAdopt.mock.lastCall![0].map((item: ThoughtDocument) => [item.id, item.body, item.updatedAt]))
    .toEqual([["b", "b 的正文", 2], ["a", "a 的正文", 1]]);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("2 篇的正文或标题已变化，未采纳");
  // The rows still listed now show their current state, and another try compares against that.
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="采纳《拟题 a》"]')!.click());
  expect(onAdopt.mock.lastCall![0]).toEqual([expect.objectContaining({ id: "a", body: "改过的正文 a", updatedAt: 5 })]);
});

it("drops checks of rows that leave the list", async () => {
  const render = (documents: ThoughtDocument[]) => act(async () => root.render(<ProposedTitleReviewDialog documents={documents}
    folders={folders} showDraftTitles onShowDraftTitles={() => {}} onAdopt={vi.fn()} onClose={() => {}} />));
  await render([doc("a", 1), doc("b", 2)]);
  await act(async () => host.querySelector<HTMLInputElement>(".proposed-title-review__all input")!.click());
  await render([doc("a", 1), doc("b", 2, { titleOrigin: "ai", title: "拟题 b" })]);
  expect(host.querySelector(".proposed-title-review__actions .primary-dialog-action")?.textContent).toBe("采纳所选（1）");
  await render([]);
  expect(host.textContent).toContain("没有待采纳的拟定标题");
});
