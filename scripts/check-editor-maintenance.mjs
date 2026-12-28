import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const built = await build({ entryPoints: ["scripts/fixtures/editor-maintenance.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const css = await readWorkspaceStyles();
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join("; "));
  if (req.url === "/fixture.js") { res.setHeader("Content-Type", "text/javascript"); res.end(built.outputFiles[0].text); }
  else if (req.url === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator(".cm-content").waitFor();
  const snapshots = () => page.evaluate(() => window.maintenanceProbe.snapshot());
  const setText = async text => { await page.evaluate(text => window.maintenanceProbe.setText(text), text); await page.waitForFunction(text => window.maintenanceProbe.snapshot().some(item => item.body === text), text); };
  for (const text of ["```注释\n续行```\n普通正文", "```注释``` 普通正文", "```一```间隔```二```\n正文", "```未闭合\n文字", "“正文” 与「文字」", "`123测试`\n`测试文本`"]) {
    await setText(text);
    const styles = await page.locator(".cm-content").evaluate(el => {
      const font = node => { const style = getComputedStyle(node); return [style.fontFamily, style.fontSize, style.fontWeight, style.fontStyle]; };
      return { body: font(el), spans: [...el.querySelectorAll("span")].filter(span => span.textContent).map(font) };
    });
    for (const style of styles.spans) assert.deepEqual(style, styles.body, `Unexpected font for ${text}`);
    assert.equal(await page.locator(".tr-fullwidth-quote, .inline-title-quote").count(), 0);
  }
  await setText("末尾");
  const main = await page.locator(".single-view").boundingBox();
  const editor = await page.locator(".markdown-editor").boundingBox();
  await page.mouse.click(main.x + 8, editor.y + editor.height + 35);
  assert.equal((await snapshots())[0].focused, true);
  assert.equal((await snapshots())[0].head, 2);
  await page.keyboard.insertText("续写");
  assert.equal((await snapshots())[0].body, "末尾续写");
  await page.getByRole("button", { name: "新建样本" }).click();
  await page.waitForFunction(() => window.maintenanceProbe.snapshot()[0]?.focused);
  await page.keyboard.insertText("首字");
  assert.equal((await snapshots())[0].body, "首字");
  await page.getByRole("textbox", { name: "非正文输入" }).focus();
  await page.getByRole("button", { name: "模拟元数据刷新" }).click();
  assert.equal((await snapshots())[0].focused, false);
  await page.locator(".cm-content").click();
  await page.keyboard.press("Control+b");
  assert.equal((await snapshots())[0].body, "**首字**");
  await page.keyboard.press("Control+b");
  assert.equal((await snapshots())[0].body, "首字");
  await page.keyboard.press("Control+Shift+x");
  assert.equal((await snapshots())[0].body, "~~首字~~");
  await page.keyboard.press("Control+a");
  const selectionBeforeStatistics = (await snapshots())[0];
  await page.locator(".document-statistics-trigger").click();
  const statistics = page.locator(".document-statistics-popover");
  const dragHandle = page.getByRole("button", { name: "移动详细统计面板" });
  await statistics.waitFor({ state: "visible" });
  const beforeDrag = await statistics.boundingBox();
  const handle = await dragHandle.boundingBox();
  await page.mouse.move(handle.x + 30, handle.y + 15);
  await page.mouse.down();
  await page.mouse.move(handle.x - 100, handle.y - 60, { steps: 5 });
  await page.mouse.up();
  const afterDrag = await statistics.boundingBox();
  assert.ok(afterDrag.x !== beforeDrag.x || afterDrag.y !== beforeDrag.y);
  assert.equal((await snapshots())[0].body, selectionBeforeStatistics.body);
  assert.equal((await snapshots())[0].head, selectionBeforeStatistics.head);
  await page.getByRole("button", { name: "关闭详细统计", exact: true }).click();
  await page.locator(".document-statistics-trigger").click();
  assert.equal((await statistics.boundingBox()).x, afterDrag.x);
  await page.setViewportSize({ width: 800, height: 540 });
  await page.waitForFunction(() => { const rect = document.querySelector(".document-statistics-popover").getBoundingClientRect(); return rect.right <= innerWidth && rect.bottom <= innerHeight; });
  await page.getByRole("button", { name: "关闭详细统计", exact: true }).click();
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.getByRole("button", { name: "快速模式" }).click();
  assert.ok(await page.getByRole("button", { name: "新建样本" }).isVisible(), "quick toolbar must not hide all configured controls through legacy CSS");
  await page.getByRole("button", { name: "快速模式" }).click();
  await page.locator(".cm-content").focus();
  await page.keyboard.press("Control+z");
  assert.equal((await snapshots())[0].body, "首字");
  await page.keyboard.press("Control+y");
  assert.equal((await snapshots())[0].body, "~~首字~~");
  await page.getByRole("button", { name: "切换视图" }).click();
  const card = page.locator('[data-reorder-document-id="b"]');
  await card.scrollIntoViewIfNeeded();
  const cardBox = await card.boundingBox();
  await page.mouse.click(cardBox.x + 8, cardBox.y + cardBox.height - 8);
  assert.equal((await snapshots()).find(item => item.focused)?.id, "b");
  await page.keyboard.insertText("卡片末尾");
  assert.equal((await snapshots()).find(item => item.id === "b").body, "第二篇卡片末尾");
  await page.goto(`http://127.0.0.1:${server.address().port}/?review`);
  await page.locator(".polish-diff-preview").waitFor();
  for (const height of [820, 540]) {
    await page.setViewportSize({ width: 1000, height });
    const layout = await page.evaluate(() => {
      const navigation = document.querySelector(".polish-hunk-controls");
      const preview = document.querySelector(".polish-diff-preview");
      return { count: navigation.children.length, navHeight: navigation.getBoundingClientRect().height,
        scrollHeight: navigation.scrollHeight, previewHeight: preview.getBoundingClientRect().height,
        fontSize: getComputedStyle(preview).fontSize };
    });
    assert.ok(layout.count >= 50);
    assert.ok(layout.navHeight <= Math.min(112, height * .16) + 1);
    assert.ok(layout.scrollHeight > layout.navHeight);
    assert.ok(layout.previewHeight >= 150);
    assert.equal(layout.fontSize, "14px");
  }
  await mkdir("docs/visual-baselines", { recursive: true });
  await page.screenshot({ path: "docs/visual-baselines/润色审核_大量修改_矮窗口.png" });
  assert.deepEqual(errors, []);
  console.log("EDITOR_MAINTENANCE_BROWSER_PASS: comment/fonts, blank focus, one-shot reveal, formatting/history, statistics drag/clamp/selection, flow ownership, bounded review navigation");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
