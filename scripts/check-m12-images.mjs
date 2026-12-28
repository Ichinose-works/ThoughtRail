import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m12-images.tsx"], bundle: true, write: false,
  format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const css = await readWorkspaceStyles();
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  page.setDefaultTimeout(10000);
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.imageProbe);
  await mkdir("src-tauri/target/m12-evidence", { recursive: true });
  await writeFile("src-tauri/target/m12-evidence/图片验收.png", Buffer.from(await page.evaluate(() => window.imageProbe.imageBytes())));
  const imageLoaded = () => page.waitForFunction(() => [...document.querySelectorAll(".tr-image-preview img")].some(img => img.naturalHeight > 0));
  await imageLoaded();
  await page.locator(".tr-image-preview img").evaluateAll(images => images.forEach(img => img.loading = "eager"));
  await page.waitForFunction(() => [...document.querySelectorAll(".tr-image-preview img")].filter(img => img.naturalHeight > 0).length >= 2);
  const marker = page.locator(".cm-line").filter({ hasText: "第 3 张图后的定位文字。" });
  const scrollToMarker = async selector => {
    const scroll = await page.locator(selector).boundingBox(), line = await marker.boundingBox();
    assert.ok(scroll && line, "the image anchor is rendered");
    await page.mouse.move(scroll.x + scroll.width / 2, scroll.y + scroll.height / 2);
    await page.mouse.wheel(0, line.y - scroll.y - scroll.height / 4);
  };
  await scrollToMarker(".single-view");
  await marker.scrollIntoViewIfNeeded();
  console.log("initial", await page.evaluate(() => ({ scroll: document.querySelector(".single-view").scrollTop,
    height: document.querySelector(".single-view").scrollHeight, saved: window.imageProbe.docs()[0].viewState })));
  try { await page.waitForFunction(() => {
    const scroll = document.querySelector(".single-view"), saved = window.imageProbe.docs()[0].viewState;
    return scroll.scrollTop > 0 && Math.abs(saved.scrollTop - scroll.scrollTop) < 2 && !!saved.scrollAnchor;
  }, null, { timeout: 4000 }); }
  catch (error) { console.log("scroll-observation", await page.evaluate(() => ({ saved: window.imageProbe.docs()[0].viewState,
    scroll: document.querySelector(".single-view").scrollTop, imgs: [...document.querySelectorAll(".tr-image-preview img")].map(img => ({width:img.width,height:img.height})) })), errors); throw error; }
  const before = await marker.boundingBox();
  await page.evaluate(() => { window.imageProbe.delay(); window.imageProbe.active("other"); });
  await page.getByRole("heading", { name: "other", exact: true }).waitFor();
  await page.evaluate(() => window.imageProbe.active("images"));
  await page.getByRole("heading", { name: "images", exact: true }).waitFor();
  await page.evaluate(async () => { window.imageProbe.release();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
  await page.waitForFunction(expected => {
    const line = [...document.querySelectorAll(".cm-line")].find(line => line.textContent === "第 3 张图后的定位文字。");
    return line && Math.abs(line.getBoundingClientRect().top - expected) < 8;
  }, before.y, { timeout: 3000 }).catch(async error => {
    console.log("restoration", await page.evaluate(() => ({ saved: window.imageProbe.docs()[0].viewState,
      images: [...document.querySelectorAll(".tr-image-preview")].map(el => ({ from: el.dataset.imageFrom, rect: el.getBoundingClientRect().toJSON() })) })));
    throw error;
  });
  const after = await marker.evaluateAll(elements => elements[0]?.getBoundingClientRect().toJSON() ?? null);
  console.log(JSON.stringify({ before, after, delta: after ? after.y - before.y : "anchor not rendered" }));
  assert.ok(after && Math.abs(after.y - before.y) < 8, "Delayed images restore the same visible text anchor");
  await page.evaluate(() => { window.imageProbe.visible(false); window.imageProbe.assets(false); window.imageProbe.delay(); });
  await page.locator(".cm-content").waitFor({ state: "detached" });
  await page.evaluate(() => window.imageProbe.visible(true));
  await page.locator(".tr-image-preview--missing").first().waitFor();
  // Native startup reads the catalog after the document, independently of decoding the image.
  await page.evaluate(async () => { for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame); });
  await page.evaluate(() => { window.imageProbe.assets(true); window.imageProbe.release(); });
  await page.waitForFunction(expected => {
    const line = [...document.querySelectorAll(".cm-line")].find(line => line.textContent === "第 3 张图后的定位文字。");
    return line && Math.abs(line.getBoundingClientRect().top - expected) < 8;
  }, before.y, { timeout: 4000 }).catch(async error => {
    console.log("catalog-restoration", await page.evaluate(() => ({ saved: window.imageProbe.docs()[0].viewState,
      scroll: document.querySelector(".single-view").scrollTop })));
    throw error;
  });
  console.log("catalog-restored", { before: before.y, after: (await marker.boundingBox()).y });
  await page.evaluate(() => window.imageProbe.mode("flow"));
  await page.locator(".flow-card .cm-content").waitFor();
  await page.waitForFunction(() => document.querySelector(".cm-editor")?.dataset.imagesPending === "false");
  await scrollToMarker(".flow-scroll");
  await marker.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => window.imageProbe.flowAnchor()?.bodyAnchor);
  const flowBefore = await marker.boundingBox();
  await page.evaluate(() => { window.imageProbe.visible(false); window.imageProbe.delay(); });
  await page.locator(".cm-content").waitFor({ state: "detached" });
  await page.evaluate(() => window.imageProbe.visible(true));
  await page.locator(".flow-card .cm-content").waitFor();
  await page.evaluate(() => window.imageProbe.release());
  await page.waitForFunction(expected => {
    const line = [...document.querySelectorAll(".cm-line")].find(line => line.textContent === "第 3 张图后的定位文字。");
    return line && Math.abs(line.getBoundingClientRect().top - expected) < 8;
  }, flowBefore.y, { timeout: 4000 });
  console.log("flow-restored", { before: flowBefore.y, after: (await marker.boundingBox()).y });
  const originalBody = await page.evaluate(() => window.imageProbe.docs()[0].body);
  const imageFrom = [...originalBody.matchAll(/!\[/g)][2].index;
  const figure = page.locator(`.tr-image-preview[data-image-from="${imageFrom}"]`);
  const beforeWidth = (await figure.locator("img").boundingBox()).width;
  const selected = await page.evaluate(() => {
    const view = window.imageProbe.view(), position = view.state.doc.toString().indexOf("第 3 张");
    view.dispatch({ selection: { anchor: position, head: position + 5 } }); view.focus();
    return view.state.sliceDoc(position, position + 5);
  });
  await figure.getByRole("button", { name: "缩小显示尺寸", exact: true }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => window.imageProbe.docs()[0].body.includes('"tr-width='));
  assert.ok((await figure.locator("img").boundingBox()).width < beforeWidth);
  assert.equal((await page.evaluate(() => window.imageProbe.docs()[0].body)).match(/tr-width=/g).length, 1);
  assert.equal(await page.evaluate(() => { const view = window.imageProbe.view(), range = view.state.selection.main; return view.state.sliceDoc(range.from, range.to); }), selected);
  await page.evaluate(() => window.imageProbe.view().focus());
  await page.keyboard.press("Control+z");
  await page.waitForFunction(body => window.imageProbe.docs()[0].body === body, originalBody);
  await page.keyboard.press("Control+y");
  await page.waitForFunction(() => window.imageProbe.docs()[0].body.includes('"tr-width='));
  await figure.getByRole("button", { name: "恢复图片默认尺寸" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(body => window.imageProbe.docs()[0].body === body, originalBody);
  await figure.getByRole("button", { name: "编辑图片 Markdown" }).focus();
  await page.keyboard.press("Enter");
  assert.ok(await page.locator(".cm-content").textContent().then(text => text.includes("thoughtrail-asset://")));
  await page.evaluate(() => { const view = window.imageProbe.view(); view.dispatch({ selection: { anchor: 0 } }); view.focus(); });
  assert.equal(await page.locator(".cm-content").textContent().then(text => text.includes("thoughtrail-asset://")), false);
  await figure.locator("img").dblclick();
  const viewer = page.getByRole("dialog", { name: "查看图片：纵向验收图" });
  await viewer.waitFor();
  const selectionAtOpen = await page.evaluate(() => window.imageProbe.view().state.selection.toJSON());
  await viewer.getByRole("button", { name: "原始尺寸" }).click();
  assert.equal((await viewer.locator("img").boundingBox()).width, 800);
  const stage = await viewer.locator(".image-viewer__stage").boundingBox();
  const imageY = (await viewer.locator("img").boundingBox()).y;
  await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2);
  await page.mouse.down(); await page.mouse.move(stage.x + stage.width / 2, stage.y + stage.height / 2 + 80); await page.mouse.up();
  assert.ok((await viewer.locator("img").boundingBox()).y > imageY);
  await page.setViewportSize({ width: 800, height: 620 });
  await viewer.getByRole("button", { name: "适应窗口" }).click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press("Escape"); await viewer.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => window.imageProbe.docs()[0].body), originalBody);
  assert.deepEqual(await page.evaluate(() => window.imageProbe.view().state.selection.toJSON()), selectionAtOpen);
  console.log("IMAGE_DISPLAY_PASS: occurrence width/history/selection, source visibility, viewer zoom/pan/fit/Escape");
  assert.deepEqual(errors, []);
  const outputDir = process.env.THOUGHTRAIL_IMAGE_OUTPUT || "docs/visual-baselines";
  await mkdir(outputDir, { recursive: true });
  await page.screenshot({ path: outputDir + "/M12_图片滚动恢复.png" });
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
