import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const { chromium } = createRequire(import.meta.url)(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m13-footnotes.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const css = await readWorkspaceStyles(), config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([k,v]) => `${k} ${v}`).join("; "));
  if(req.url === "/fixture.js") { res.setHeader("Content-Type","text/javascript"); res.end(bundle.outputFiles[0].text); }
  else if(req.url === "/fixture.css") { res.setHeader("Content-Type","text/css"); res.end(css); }
  else { res.setHeader("Content-Type","text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1120, height: 800 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.footnoteProbe?.view());
  const image = "![示例](thoughtrail-asset://00000000-0000-4000-8000-000000000011)";
  const file = "[文件样本.txt](thoughtrail-file://11111111-1111-4111-8111-111111111111)";
  const body = `开头\n${image}\n\n资源之间的正文\n${file}\n后面的正文[^a]\n\n[^a]: 说明\n    ${file}`;
  await page.evaluate(body => window.footnoteProbe.reset(body), body);
  await page.locator(".tr-image-preview img").waitFor();
  const frame = () => page.evaluate(async () => { await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); });
  const caret = async at => { await page.evaluate(at => { const v = window.footnoteProbe.view(); v.dispatch({ selection: {anchor: at} }); v.focus(); }, at); await frame(); };
  await caret(0);
  assert.equal(await page.locator(".cm-line").filter({hasText:"thoughtrail-"}).count(), 0);
  assert.equal(await page.locator(".tr-image-source-placeholder").count(), 0);
  const before = await page.locator(".cm-content").boundingBox();
  await page.mouse.move(20,20);
  assert.equal(await page.locator(".tr-image-preview figcaption").evaluate(el => getComputedStyle(el).opacity), "0");
  const imageBox = await page.locator(".tr-image-preview img").boundingBox();
  await page.mouse.move(imageBox.x + 2, imageBox.y + imageBox.height - 2);
  assert.equal(await page.locator(".tr-image-preview figcaption").evaluate(el => getComputedStyle(el).opacity), "1");
  assert.equal((await page.locator(".cm-content").boundingBox()).height, before.height);
  await page.getByRole("button", {name:"编辑图片 Markdown", exact:true}).click(); await frame();
  assert.ok(await page.locator(".cm-line").filter({hasText:"thoughtrail-asset"}).count());
  await caret(0);
  await page.locator(".tr-file-card strong").first().dblclick(); await frame();
  const calls = await page.evaluate(() => window.resourceCalls.filter(c => c.command === "open_file_snapshot"));
  assert.equal(calls.length, 1); assert.equal(calls[0].input.input.snapshot, false);
  await page.getByRole("button", {name:"文件选项：文件样本.txt", exact:true}).first().click();
  await page.getByText("原件与快照内容一致", {exact:true}).waitFor();
  await page.getByRole("button", {name:"编辑引用源码", exact:true}).click(); await frame();
  assert.equal(await page.evaluate(() => window.footnoteProbe.view().state.selection.main.head), body.indexOf(file));
  await caret(0);
  await page.getByRole("button", {name:"收起脚注 a", exact:true}).click(); await frame();
  assert.equal(await page.locator(".tr-file-card").count(), 1);
  await page.getByRole("button", {name:"展开脚注 a", exact:true}).click(); await frame();
  assert.equal(await page.locator(".tr-file-card").count(), 2);
  assert.equal(await page.evaluate(() => window.footnoteProbe.body()), body);
  await page.setViewportSize({width:980,height:640}); await frame();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir("src-tauri/target/m13-evidence", {recursive:true});
  await page.screenshot({path:"src-tauri/target/m13-evidence/资源控件验收.png"});
  assert.deepEqual(errors, []);
  console.log("PASS: real browser double click, hover layout, dedicated source replacement, explicit source, footnote fold, immutable body, compact viewport");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
