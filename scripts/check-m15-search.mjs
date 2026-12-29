import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("m15-search");
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join("; "));
  if (req.url === "/fixture.js") { res.setHeader("Content-Type", "text/javascript"); res.end(js); }
  else if (req.url === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
const results = [], errors = []; let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 740 } });
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`); await page.waitForFunction(() => window.searchProbe);
  const frames = () => page.evaluate(async () => { for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame); });
  page.on("dialog", dialog => dialog.accept());
  for (const mode of ["single", "quick", "flow"]) {
    await page.evaluate(mode => window.searchProbe.reset(mode), mode); await frames();
    await page.evaluate(() => { const view = window.searchProbe.view(); view.dispatch({ selection: { anchor: 14, head: 7 } }); view.focus(); window.searchProbe.open(); }); await frames();
    if (mode === "flow") await page.getByRole("combobox", { name: "查找范围" }).selectOption({ label: "仅选区" });
    else await page.getByRole("checkbox", { name: "仅选区", exact: true }).check();
    const find = mode === "flow" ? page.getByRole("searchbox", { name: "搜索当前一图流" }) : page.locator(".single-search-content input[name=search]");
    const replace = mode === "flow" ? page.getByRole("textbox", { name: "替换为" }) : page.locator(".single-search-content input[name=replace]");
    await find.fill("cat"); await replace.fill("dogs");
    assert.equal(await find.getAttribute("autocomplete"), "off"); assert.equal(await replace.getAttribute("autocomplete"), "off");
    const panel = page.locator(".floating-search-panel");
    await panel.getByRole("button", { name: "下一个", exact: true }).click();
    await panel.getByRole("button", { name: "全部替换", exact: true }).click(); await frames();
    const body = await page.evaluate(() => window.searchProbe.docs()[0].body);
    assert.equal(body, "cat xx dogs dogs yy cat");
    await find.fill("dogs"); await replace.fill("X");
    await panel.getByRole("button", { name: "全部替换", exact: true }).click(); await frames();
    assert.equal(await page.evaluate(() => window.searchProbe.docs()[0].body), "cat xx X X yy cat");
    await page.evaluate(() => window.searchProbe.external()); await frames();
    assert.ok((await panel.textContent()).includes(mode === "flow" ? "在正文里选中一段" : "选区已失效"));
    await find.fill("cat");
    const button = panel.getByRole("button", { name: "全部替换", exact: true });
    if (await button.isEnabled()) await button.click();
    assert.equal(await page.evaluate(() => window.searchProbe.docs()[0].body), "external cat cat");
    await page.getByRole("button", { name: "关闭搜索", exact: true }).click(); await frames();
    results.push({ mode, replaceWithinSelection: true, mappedAfterReplace: true, invalidatedSafely: true, autocomplete: "off" });
  }
  await page.evaluate(() => window.searchProbe.snippet()); await frames();
  const snippet = await page.locator(".sidebar-search-results .document-row__search-hit").first().evaluate(element => {
    const mark = element.querySelector("mark").getBoundingClientRect(), bounds = element.getBoundingClientRect();
    return { mark: { left: mark.left, right: mark.right }, visible: { left: bounds.left, right: bounds.right }, text: element.textContent };
  });
  assert.ok(snippet.mark.left >= snippet.visible.left && snippet.mark.right <= snippet.visible.right); results.push({ snippet });
  for (const mode of ["single", "flow"]) {
    for (const wholeLibrary of [false, true]) {
      await page.evaluate(([mode, whole]) => window.searchProbe.occurrences(mode, whole), [mode, wholeLibrary]);
      await frames();
      const list = page.locator(wholeLibrary ? ".sidebar-search-results" : ".sidebar-tree");
      const row = list.locator(".document-row").filter({ hasText: "搜索样本0" });
      if (!wholeLibrary && !(await row.count())) await page.getByRole("button", { name: "展开查看" }).click();
      const count = row.getByRole("button", { name: /^(展开|收起) 4 处命中$/ });
      await count.waitFor();
      if (await count.getAttribute("aria-expanded") === "false") await count.click();
      await row.getByRole("button", { name: /^第 3 处 · 正文/ }).click();
      await page.waitForFunction(() => {
        const selection = window.searchProbe.view()?.state.selection.main;
        return selection?.from === 11 && selection.to === 14;
      });
      const range = await page.evaluate(() => {
        const { doc, selection } = window.searchProbe.view().state;
        return { from: selection.main.from, to: selection.main.to, text: doc.sliceString(selection.main.from, selection.main.to) };
      });
      assert.deepEqual(range, { from: 11, to: 14, text: "cat" });
      results.push({ sidebarScope: wholeLibrary ? "whole" : "tree", mode, thirdOccurrence: range });
    }
  }
  await page.evaluate(() => window.searchProbe.windowsText());
  const windowsRow = page.locator(".sidebar-search-results .document-row").first();
  await windowsRow.getByRole("button", { name: "展开 4 处命中" }).click();
  assert.equal(await windowsRow.locator(".document-row__hit-count").getAttribute("title"), "标题 1 · 正文 3");
  await windowsRow.getByRole("button", { name: /^第 4 处 · 正文/ }).click();
  await page.waitForFunction(() => {
    const { doc, selection } = window.searchProbe.view().state;
    return selection.main.from === doc.toString().lastIndexOf("针") && doc.sliceString(selection.main.from, selection.main.to) === "针";
  });
  results.push({ windowsLineEndings: true, fieldCounts: "标题 1 · 正文 3", thirdBodySelection: "针" });
  for (const mode of ["single", "flow"]) {
    await page.evaluate(mode => window.searchProbe.titleSample(mode), mode);
    const heading = page.locator(".workspace [title='修改标题']").first();
    await heading.waitFor();
    assert.equal(await heading.textContent(), "窗外的雨");
    await heading.click();
    const input = page.locator(".workspace .inline-title-editor input").first();
    assert.equal(await input.inputValue(), "窗外的雨");
    await input.press("Enter"); await frames();
    assert.equal(await page.evaluate(() => window.searchProbe.docs()[0].title), "无标题 29");
    await heading.click(); await page.waitForFunction(() => document.activeElement?.matches(".inline-title-editor input"));
    await input.fill("取消的标题"); await input.press("Escape"); await frames();
    assert.equal(await page.evaluate(() => window.searchProbe.docs()[0].title), "无标题 29");
    await page.evaluate(() => window.searchProbe.showDraftTitles(false)); await frames();
    assert.equal(await heading.textContent(), "无标题 29");
    await page.evaluate(() => window.searchProbe.showDraftTitles(true)); await frames();
    await heading.click(); await page.waitForFunction(() => document.activeElement?.matches(".inline-title-editor input"));
    await input.fill("窗外的第一场雨"); await input.press("Enter"); await frames();
    const saved = await page.evaluate(() => window.searchProbe.docs()[0]);
    assert.equal(saved.title, "窗外的第一场雨"); assert.equal(saved.proposedTitle, null);
    results.push({ mode, proposalPrefilled: true, unchangedAndEscapeKeptFormalTitle: true, savedTitle: saved.title });
  }
  await mkdir("src-tauri/target/m15-evidence", { recursive: true });
  await writeFile("src-tauri/target/m15-evidence/search-browser.json", JSON.stringify({ results, errors }, null, 2));
  assert.equal(errors.length, 0); console.log(JSON.stringify({ results, errors }, null, 2));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
