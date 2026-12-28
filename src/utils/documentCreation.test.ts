import { expect, it } from "vitest";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { documentFolderPath, resolveCreationFolder } from "./documentCreation";

const folders = [{ id: "inbox", name: "未整理", parentId: null }, { id: "a", name: "写作", parentId: null },
  { id: "b", name: "随笔", parentId: "a" }] as ThoughtFolder[];
const documents = new Map([["active", { id: "active", folderId: "b" } as ThoughtDocument]]);
it("uses the current document's real folder, falling back to 未整理 without a valid document", () => {
  expect(resolveCreationFolder(folders, documents, "active")).toBe("b");
  expect(resolveCreationFolder(folders, documents, null)).toBe("inbox");
  expect(resolveCreationFolder(folders, documents, "missing")).toBe("inbox");
  expect(resolveCreationFolder(folders.slice(0, 2), documents, "active")).toBe("inbox");
});
it("uses the parent of 已解决 only for implicit creation with that preference enabled", () => {
  const done = { ...folders[2], name: "已解决" };
  expect(resolveCreationFolder([folders[0], folders[1], done], documents, "active", true)).toBe("a");
  expect(resolveCreationFolder([folders[0], folders[1], done], documents, "active")).toBe("b");
  expect(resolveCreationFolder([{ ...done, parentId: null }], documents, "active", true)).toBe("inbox");
});
it("formats the real ordinary ancestry without changing lifecycle state", () => {
  expect(documentFolderPath("思想库", "b", folders)).toBe("思想库／写作／随笔");
  expect(documentFolderPath("思想库", "inbox", folders)).toBe("思想库／未整理");
});
