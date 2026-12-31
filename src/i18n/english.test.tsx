// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { DocumentStatistics } from "../components/DocumentStatistics";
import { DOCUMENT_TYPES, documentTypeLabel } from "../utils/documentTypes";
import { shortcutMoveTargets } from "../utils/documentCreation";
import { shownTitle, storedTitle } from "../utils/documentDisplayTitle";
import { countWords } from "../utils/textStatistics";
import { invoke, sourceMessage } from "../services/ipc";
import { readLanguage } from "./language";
import { t, tx } from "./runtime";

const desktop = vi.hoisted(() => {
  window.localStorage.setItem("thoughtrail.language", "en");
  return { invoke: vi.fn() };
});
vi.mock("@tauri-apps/api/core", () => desktop);
beforeEach(() => desktop.invoke.mockReset());

it("starts in the language of the system once, and never changes an existing installation", () => {
  const storage = (values: Record<string, string>) => ({ length: Object.keys(values).length, getItem: (key: string) => values[key] ?? null });
  expect(readLanguage(storage({}), "de-DE")).toBe("en");
  expect(readLanguage(storage({}), "zh-TW")).toBe("zh-Hans");
  expect(readLanguage(storage({ "thoughtrail.theme": "{}" }), "en-US")).toBe("zh-Hans");
  expect(readLanguage(storage({ "thoughtrail.language": "en" }), "zh-CN")).toBe("en");
});

it("fills in values, chooses the plural and keeps nested elements", () => {
  expect(t("{0} 篇", 1)).toBe("1 document");
  expect(t("{0} 篇", "1,200")).toBe("1,200 documents");
  expect(renderToStaticMarkup(<p>{tx("第 {0} 篇，共 {1} 篇", <b>2</b>, 5)}</p>)).toBe("<p><b>2</b> of 5</p>");
  expect(t("没有登记过的文字")).toBe("没有登记过的文字");
});

it("counts words where Chinese counts characters", () => {
  expect(countWords("It’s a well-known tale — 雨停以后, 3.5 km.")).toBe(10);
  const document = { id: "a", title: "无标题 3", folderId: "inbox", kind: "未分类", body: "One two three.", tags: [], status: "inbox", viewState: { anchor: 0, head: 0 } };
  expect(renderToStaticMarkup(<DocumentStatistics document={document as never} />)).toContain("3 words");
});

it("translates labels without changing what the library stores", () => {
  expect(DOCUMENT_TYPES[0]).toBe("未分类");
  expect(documentTypeLabel("未分类")).toBe("Uncategorized");
  expect(shownTitle("无标题 3")).toBe("Untitled 3");
  expect(storedTitle("Untitled 3")).toBe("无标题 3");
  expect(shownTitle("无标题的信")).toBe("无标题的信");
  // The desktop side compares these paths with the library when settings are imported.
  expect(shortcutMoveTargets([{ id: "inbox", name: "收件箱", parentId: null }], [])).toEqual([
    { folderId: "inbox", operation: "library", path: ["未整理"], label: "Library / Unsorted" }]);
});

it("translates problems from the desktop side and leaves the writer's text alone", async () => {
  desktop.invoke.mockResolvedValueOnce({ title: "文档不存在", body: "文档不存在", error: null, items: [{ message: "文档不存在", name: "文档不存在" }], warnings: ["无法读取文档：disk"] });
  expect(await invoke("read")).toEqual({ title: "文档不存在", body: "文档不存在", error: null,
    items: [{ message: "The document doesn’t exist", name: "文档不存在" }], warnings: ["Couldn’t read the document: disk"] });

  desktop.invoke.mockRejectedValueOnce("数据库迁移 38 失败：无法读取文档：database is locked");
  await expect(invoke("open")).rejects.toBe("Database upgrade 38 failed: Couldn’t read the document: database is locked");

  // A folder that is called what the interface calls something else keeps its name.
  desktop.invoke.mockRejectedValueOnce("库内普通文件夹路径不存在：文档/标题（未找到 标题）");
  await expect(invoke("launch")).rejects.toBe("The folder path isn’t in the library: “文档/标题” (“标题” not found)");

  desktop.invoke.mockRejectedValueOnce("AI 任务已取消，可以重新生成");
  const problem = await invoke("generate").catch(error => new Error(String(error)));
  expect(String(problem)).toBe("Error: AI task canceled. You can generate again");
  expect(sourceMessage(problem)).toContain("已取消");

  // A problem raised here is kept in Chinese too, and read back in English.
  const raised = "AI 任务已经结束，无需取消。";
  expect(sourceMessage(new Error(t(raised)))).toBe(raised);
  desktop.invoke.mockResolvedValueOnce({ error: raised });
  expect(await invoke("list")).toEqual({ error: "The AI task has already ended." });
});
