// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FolderCreationSettings } from "./FolderCreationSettings";
import { getFolderCreationDefaults, setFolderCreationDefaults } from "../services/folderCreation";

vi.mock("../services/folderCreation", () => ({ getFolderCreationDefaults: vi.fn(), setFolderCreationDefaults: vi.fn() }));
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.mocked(getFolderCreationDefaults).mockResolvedValue({ ordinaryDocumentSort: "manual", aggregateDocumentSort: "created" });
  container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.resetAllMocks(); vi.unstubAllGlobals(); });
async function change(index: number, value: string) {
  await act(async () => { const select = container.querySelectorAll("select")[index]; select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
it("loads the library defaults and only patches the edited field, adopting the authoritative receipt", async () => {
  await act(async () => root.render(<FolderCreationSettings />));
  expect([...container.querySelectorAll("select")].map(s => s.value)).toEqual(["manual", "created"]);
  vi.mocked(setFolderCreationDefaults).mockResolvedValue({ ordinaryDocumentSort: "title", aggregateDocumentSort: "updated" });
  await change(0, "title");
  expect(setFolderCreationDefaults).toHaveBeenCalledWith({ ordinaryDocumentSort: "title" });
  expect([...container.querySelectorAll("select")].map(s => s.value)).toEqual(["title", "updated"]);
});
it("retains the saved choice on write failure and exposes read failures", async () => {
  await act(async () => root.render(<FolderCreationSettings />));
  vi.mocked(setFolderCreationDefaults).mockRejectedValue(new Error("数据库不可写"));
  await change(1, "manual");
  expect(container.querySelectorAll("select")[1].value).toBe("created");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("数据库不可写");
  await act(async () => root.render(null));
  vi.mocked(getFolderCreationDefaults).mockRejectedValue(new Error("无法读取此库"));
  await act(async () => root.render(<FolderCreationSettings />));
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("无法读取此库");
  expect(container.querySelector("select")).toBeNull();
});
