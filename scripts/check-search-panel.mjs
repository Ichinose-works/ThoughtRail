import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck",
  "--jsx", "react-jsx", "--moduleResolution", "bundler", "--module", "esnext", "--target", "es2022",
  "--lib", "ES2022,DOM,DOM.Iterable", "--esModuleInterop", "scripts/fixtures/search-panel.tsx"], { stdio: "inherit" });
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, channel: process.env.THOUGHTRAIL_BROWSER_CHANNEL || "msedge" });
try {
  const bundle = await build({ entryPoints: ["scripts/fixtures/search-panel.tsx"], bundle: true,
    write: false, format: "iife", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
  const css = await readWorkspaceStyles();
  const errors = [];
  const context = await browser.newContext({ viewport: { width: 1410, height: 896 } });
  // Serve only the synthetic fixture so sessionStorage can be tested on a normal same-origin page.
  await context.route("**/*", route => route.request().url() === "http://thoughtrail.test/" ? route.fulfill({
    contentType: "text/html", body: '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>'
  }) : route.abort());
  async function setup(page) {
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://thoughtrail.test/");
    await page.addStyleTag({ content: css }); await page.addScriptTag({ content: bundle.outputFiles[0].text });
    await page.locator(".cm-editor").waitFor();
  }
  const page = await context.newPage(); await setup(page);
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const panel = page.locator(".floating-search-panel");
  const box = () => panel.boundingBox();
  const bodyText = () => page.evaluate(() => window.searchFixture.documents[0].body);
  async function open(key = "Control+f") { await page.keyboard.press(key); await panel.waitFor(); await settle(); }
  async function fillSearch(text) {
    await page.locator("input[name='search']").fill(text);
    await page.locator("input[name='search']").press("ArrowRight"); // CodeMirror commits on keyup/change.
  }
  const bodyBefore = await page.locator(".cm-content").boundingBox();
  await open();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "search");
  assert.deepEqual(await page.locator(".cm-content").boundingBox(), bodyBefore, "opening must not move the body");
  assert.equal(await page.locator(".markdown-editor .cm-panels").count(), 0);
  assert.equal(await panel.locator("input[name='replace']").isVisible(), false);
  await fillSearch("needle");
  await panel.getByRole("button", { name: "下一个", exact: true }).click();
  assert.equal(await page.evaluate(() => window.searchFixture.selection()), "needle");
  await open("Control+h");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("name")), "replace");
  await panel.locator("input[name='replace']").fill("changed");
  await panel.locator("input[name='replace']").press("ArrowRight");
  await panel.getByRole("button", { name: "全部替换", exact: true }).click();
  assert.equal(await bodyText(), "changed 中文 changed 日本語 0\n正文末尾");
  await page.locator(".cm-content").click(); await page.keyboard.press("Control+z");
  assert.equal(await bodyText(), "needle 中文 needle 日本語 0\n正文末尾");
  assert(await panel.isVisible(), "editing and undo must not dismiss search");
  await page.keyboard.press("Control+End"); await page.keyboard.insertText(" 可继续编辑");
  assert((await bodyText()).endsWith(" 可继续编辑")); await page.keyboard.press("Control+z");

  const handle = page.getByRole("button", { name: "移动搜索面板", exact: true });
  const drag = await handle.boundingBox();
  await page.mouse.move(drag.x + drag.width / 2, drag.y + 12); await page.mouse.down();
  await page.mouse.move(350, 410, { steps: 8 }); await page.mouse.up(); await settle();
  const moved = await box(); assert(moved.x < 400 && moved.y > 300);
  await page.getByRole("button", { name: "关闭搜索", exact: true }).click(); await open();
  assert.equal((await box()).x, moved.x); assert.equal((await box()).y, moved.y);
  const stored = await page.evaluate(() => sessionStorage.getItem("thoughtrail.search-panel-position.v1"));
  assert.deepEqual(Object.keys(JSON.parse(stored)).sort(), ["left", "top", "version"]);
  const other = await context.newPage(); await setup(other); await other.keyboard.press("Control+f");
  await other.locator(".floating-search-panel").waitFor();
  const otherBefore = await other.locator(".floating-search-panel").boundingBox();
  await handle.focus(); await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await other.locator(".floating-search-panel").boundingBox(), otherBefore, "existing windows stay independent");
  await other.close();

  let layoutCases = 0;
  for (const mode of ["单篇模式", "一图流模式"]) {
    if (await panel.count()) await page.getByRole("button", { name: "关闭搜索", exact: true }).click();
    await page.setViewportSize({ width: 1410, height: 896 });
    await page.getByRole("button", { name: mode, exact: true }).click();
    await open("Control+h");
    for (const theme of [0, 1, 2]) for (const [width, height] of [[1410, 896], [970, 640], [480, 500], [360, 300]]) {
      await page.evaluate(theme => window.searchFixture.theme(theme), theme);
      await page.setViewportSize({ width, height }); await settle();
      const rect = await box();
      assert(rect.x >= 7 && rect.y >= 7 && rect.x + rect.width <= width - 7 && rect.y + rect.height <= height - 7,
        `${mode} / ${width}×${height}: ${JSON.stringify(rect)}`);
      assert(await panel.evaluate(el => [...el.querySelectorAll("*"), el].every(item => {
        const s = getComputedStyle(item); return !/(auto|scroll)/.test(s.overflowX) || item.scrollWidth <= item.clientWidth + 1;
      })), "no horizontal scroll");
      for (const item of await panel.locator("button:visible:enabled,input:visible:enabled").all()) {
        await item.scrollIntoViewIfNeeded();
        assert(await item.evaluate(el => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x+r.width/2,r.y+r.height/2); return hit===el || el.contains(hit); }), "reachable control");
      }
      layoutCases++;
    }
  }
  await page.setViewportSize({ width: 1410, height: 896 }); await settle();
  await handle.focus();
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+ArrowRight");
  assert.equal(await page.locator(".floating-search-panel").count(), 1);
  assert.equal(await page.locator(".flow-scroll .floating-search-panel").count(), 0);
  await page.locator(".flow-scroll").evaluate(el => { el.scrollTop = 3000; }); await settle();
  assert(await panel.isVisible());
  await page.getByRole("button", { name: "打开测试弹窗", exact: true }).click();
  await page.keyboard.press("Escape"); assert(await panel.count(), "modal Escape must not close the underlying panel");
  await page.getByRole("button", { name: "关闭测试弹窗", exact: true }).click();
  await open("Control+h");
  // With nothing to find yet, the find field comes first; the replacement field once there is a query.
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "搜索当前一图流");
  await page.getByRole("searchbox", { name: "搜索当前一图流" }).fill("needle");
  // Enter keeps stepping: focus stays in the panel, so no keystroke lands on the match in the body.
  const bodies = () => page.evaluate(() => JSON.stringify(window.searchFixture.documents.map(doc => doc.body)));
  const untouched = await bodies();
  const hits = page.locator(".flow-card .cm-searchMatch-selected");
  for (const [key, position] of [["Enter", 1], ["Enter", 2], ["Enter", 1], ["Shift+Enter", 2]]) {
    await page.keyboard.press(key); await settle(); await page.waitForTimeout(250);
    assert((await page.locator(".flow-search-panel__count").textContent()).startsWith(`${position} / `));
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "搜索当前一图流");
    assert.deepEqual(await hits.allTextContents(), ["needle"]);
  }
  // Number and mark come and go together: moving the caret drops both, the next step brings both back.
  const total = page.locator(".flow-search-panel__count");
  const line = page.locator(".flow-card .cm-line").first();
  await line.click({ position: { x: (await line.boundingBox()).width - 6, y: 6 } }); await settle();
  assert((await total.textContent()).match(/^\d+ 处/)); assert.equal(await hits.count(), 0);
  await page.getByRole("searchbox", { name: "搜索当前一图流" }).press("Enter"); await settle(); await page.waitForTimeout(250);
  assert((await total.textContent()).startsWith("1 / ")); assert.equal(await hits.count(), 1);
  assert.equal(await bodies(), untouched);
  // A jump cut short by scrolling never arrives: number, mark and the next step stay where they were.
  await page.evaluate(async () => {
    const field = document.querySelector("input[aria-label='搜索当前一图流']");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise(requestAnimationFrame);
    document.querySelector(".flow-scroll").dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
  });
  await settle(); await page.waitForTimeout(250);
  assert((await total.textContent()).startsWith("1 / ")); assert.equal(await hits.count(), 1);
  await page.getByRole("searchbox", { name: "搜索当前一图流" }).press("Enter"); await settle(); await page.waitForTimeout(250);
  assert((await total.textContent()).startsWith("2 / ")); assert.equal(await hits.count(), 1);
  // Changing the query while a jump is under way calls it off: the selection may not move afterwards.
  const selected = () => page.locator(".flow-card .cm-selectionLayer").evaluateAll(layers => layers.flatMap(layer =>
    [...layer.children].map(mark => [mark.style.left, mark.style.top, mark.style.width].map(value => Math.round(parseFloat(value))).join())).join("|"));
  const before = await selected();
  await page.evaluate(async () => {
    const field = document.querySelector("input[aria-label='搜索当前一图流']");
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise(requestAnimationFrame);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, "needl");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle(); await page.waitForTimeout(300);
  assert((await total.textContent()).match(/^\d+ 处/)); assert.equal(await selected(), before);
  // The mark belongs to the current search only.
  await page.getByRole("searchbox", { name: "搜索当前一图流" }).fill("need"); await settle();
  assert.equal(await hits.count(), 0);
  await page.getByRole("searchbox", { name: "搜索当前一图流" }).fill("needle");
  assert.equal(await bodies(), untouched, "stepping through matches must not edit the text");
  await open("Control+h");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "替换为");
  await page.getByRole("textbox", { name: "替换为", exact: true }).fill("$&");
  page.once("dialog", dialog => dialog.dismiss());
  await panel.getByRole("button", { name: "全部替换", exact: true }).click();
  assert.equal(await page.evaluate(() => window.searchFixture.plans.length), 0);
  page.once("dialog", dialog => dialog.accept());
  await panel.getByRole("button", { name: "全部替换", exact: true }).click();
  assert(await page.locator(".flow-stage").evaluate(el => el.inert));
  assert.equal(await page.evaluate(() => window.searchFixture.plans.at(-1).length), 1);
  await page.evaluate(() => window.searchFixture.fail());
  assert((await panel.textContent()).includes("整批未写入")); assert((await bodyText()).includes("needle"));
  await page.getByRole("combobox", { name: "查找范围" }).selectOption({ label: "全部 30 篇" });
  page.once("dialog", dialog => dialog.accept());
  await panel.getByRole("button", { name: "全部替换", exact: true }).click();
  assert.equal(await page.evaluate(() => window.searchFixture.plans.at(-1).length), 30);
  await page.evaluate(() => window.searchFixture.finish());
  assert((await bodyText()).startsWith("$& 中文 $&"));
  assert((await page.evaluate(() => window.searchFixture.documents[39].body)).startsWith("needle"));
  await page.locator(".flow-scroll").click({ position: { x: 20, y: 20 } });
  await page.keyboard.press("Escape"); assert.equal(await panel.count(), 0);
  assert.deepEqual(errors, []);
  console.log(`Search panel: ${layoutCases} mode/theme/viewport layouts; real CodeMirror find/replace/undo/edit, drag/reopen, window isolation, flow scopes/confirmation/failure/busy and modal/Escape checks passed.`);
} finally { await browser.close(); }
