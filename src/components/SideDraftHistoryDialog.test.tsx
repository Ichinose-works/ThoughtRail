// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SideDraftHistoryDialog } from "./SideDraftHistoryDialog";
import { readSideDraftHistory, restoreSideDraftRevision, type SideDraftHistory } from "../services/sideDraftHistory";

vi.mock("../services/sideDraftHistory", () => ({ readSideDraftHistory: vi.fn(), restoreSideDraftRevision: vi.fn(async () => {}) }));
const read = (revision: number, selectedBody: string) => ({ current: { revision: 9, name: "侧稿", body: "现在的字" }, selectedBody,
  items: [2, 1].map(value => ({ revision: value, name: "侧稿", createdAt: value * 1000, reason: "baseline", excerpt: `第 ${value} 版` })), selected: revision }) as unknown as SideDraftHistory;

it("restores only the version whose text is on the page", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div")), root = createRoot(host);
  let arrive!: (history: SideDraftHistory) => void;
  vi.mocked(readSideDraftHistory).mockImplementation(async (_scope, _id, revision) => revision === 1 ? new Promise(resolve => { arrive = resolve; }) : read(2, "新一些的字"));
  await act(async () => root.render(<SideDraftHistoryDialog scope={{ libraryId: "l", documentId: "d" }} sideId="s" flushOwner={async () => true} onClose={vi.fn()} onRestored={vi.fn()} />));
  const button = () => [...host.querySelectorAll("button")].find(item => item.textContent === "恢复这一版")!;
  expect([host.querySelector(".history-page")!.textContent, button().disabled]).toEqual([expect.stringContaining("新一些"), false]);
  await act(async () => host.querySelector<HTMLElement>("#history-1")!.click());
  expect(button().disabled).toBe(true);
  await act(async () => button().click()); expect(restoreSideDraftRevision).not.toHaveBeenCalled();
  await act(async () => arrive(read(1, "最早的字")));
  expect(host.querySelector(".history-page")!.textContent).toContain("最早");
  await act(async () => button().click()); expect(vi.mocked(restoreSideDraftRevision).mock.lastCall!.slice(1)).toEqual(["s", 1, 9]);
  await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals();
});
