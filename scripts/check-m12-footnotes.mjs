import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m12-footnotes.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const css = await readWorkspaceStyles(), config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join("; "));
  if (req.url === "/fixture.js") { res.setHeader("Content-Type", "text/javascript"); res.end(bundle.outputFiles[0].text); }
  else if (req.url === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1120, height: 800 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  page.setDefaultTimeout(6000);
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.footnoteProbe?.view());
  const body = () => page.evaluate(() => window.footnoteProbe.body());
  const frame = () => page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
  const setCaret = async position => { await page.evaluate(position => { const view = window.footnoteProbe.view(); view.dispatch({ selection: { anchor: position } }); view.focus(); }, position); await frame(); };
  const reset = async value => { await page.evaluate(value => window.footnoteProbe.reset(value), value); await frame(); };
  const initial = await body();
  await page.getByRole("button", { name: "收起脚注 1", exact: true }).waitFor();
  const expanded = await page.locator(".cm-content").boundingBox();
  const colors = await page.locator(".cm-line").evaluateAll(lines => lines.filter(line => /这里是正文|第一段脚注|第二段/.test(line.textContent)).map(line => {
    const leaf = [...line.querySelectorAll("span")].find(span => span.textContent.includes("这是同一条")) || line;
    const s = getComputedStyle(leaf); return { text: leaf.textContent, color: s.color, font: s.fontFamily, underline: s.textDecorationLine };
  }));
  assert.ok(colors.length >= 3); assert.ok(colors.every(item => item.color === colors[0].color && item.underline === "none" && item.font === colors[0].font), JSON.stringify(colors));
  await page.getByRole("button", { name: "收起脚注 1", exact: true }).click();
  await page.getByRole("button", { name: "展开脚注 1", exact: true }).waitFor();
  await frame();
  assert.ok((await page.locator(".cm-content").boundingBox()).height < expanded.height - 40);
  assert.equal(await body(), initial);
  await page.locator('[data-tr-footnote-kind="reference"]').click();
  await page.getByRole("button", { name: "收起脚注 1", exact: true }).waitFor();
  assert.equal(await body(), initial);
  await page.getByRole("button", { name: "返回正文", exact: true }).click();
  await page.keyboard.type(" continued body");
  assert.ok((await body()).indexOf("continued body") < (await body()).indexOf("[^1]:"));
  await reset("正文"); await setCaret(2);
  await page.keyboard.type("[^12"); assert.equal(await body(), "正文[^12]");
  await page.keyboard.type("]"); await frame();
  assert.equal(await body(), "正文[^12]\n\n[^12]: ");
  assert.equal(await page.evaluate(() => window.footnoteProbe.view().state.selection.main.head), 7);
  await page.keyboard.press("Control+z"); assert.equal(await body(), "正文");
  await page.keyboard.press("Control+y"); await frame();
  assert.equal(await body(), "正文[^12]\n\n[^12]: ");
  assert.equal(await page.evaluate(() => window.footnoteProbe.view().state.selection.main.head), 7);
  await setCaret((await body()).length); await page.keyboard.type("first");
  await page.keyboard.press("Enter"); await page.keyboard.type("line two");
  await page.keyboard.press("Enter"); await page.keyboard.press("Enter"); await page.keyboard.type("paragraph two");
  assert.ok((await body()).endsWith("first\n    line two\n    \n    paragraph two"));
  const completed = await body();
  await page.evaluate(() => window.footnoteProbe.mode("flow"));
  await page.locator(".flow-card .cm-content").waitFor(); await frame();
  assert.equal(await body(), completed);
  await page.getByRole("button", { name: "收起脚注 12", exact: true }).click();
  await page.getByRole("button", { name: "展开脚注 12", exact: true }).waitFor();
  await page.getByRole("button", { name: "展开脚注 12", exact: true }).click();
  await setCaret(completed.indexOf("first") + 5); await page.keyboard.press("Enter"); await page.keyboard.type("flow edit");
  assert.ok((await body()).includes("first\n    flow edit\n    line two"));
  await page.setViewportSize({ width: 740, height: 510 }); await frame();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir("docs/visual-baselines", { recursive: true });
  await page.screenshot({ path: "docs/visual-baselines/M12_多段脚注.png" });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: "passed", colors, checks: "single/flow, multiple paragraphs, scoped styling, fold/navigation, actual paired-bracket typing, one undo/redo with body caret, body-before-notes, short viewport" }));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
