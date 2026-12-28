import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m13-editor-stability.tsx"], bundle: true, write: false,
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
const evidence = process.env.THOUGHTRAIL_EVIDENCE_NAME || "editor-stability";
const results = [];
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 850 } });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.stabilityProbe);
  if (process.env.THOUGHTRAIL_TEST_SPACING) {
    const spacing = JSON.parse(process.env.THOUGHTRAIL_TEST_SPACING);
    await page.evaluate(({lineHeightScale,letterSpacing}) => {
      document.documentElement.style.setProperty('--editor-line-height-scale', String(lineHeightScale));
      document.documentElement.style.setProperty('--editor-letter-spacing', `${letterSpacing}em`);
    }, spacing);
  }
  const frames = () => page.evaluate(async () => { for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame); });
  for (const mode of ["single", "quick", "flow"]) for (const kind of ["plain", "images", "files", "notes", "mixed"]) {
    await page.evaluate(({ kind, mode }) => window.stabilityProbe.sample(kind, mode), { kind, mode });
    await frames();
    if (kind === "images" || kind === "mixed") await page.waitForFunction(() => document.querySelector(".cm-editor")?.dataset.imagesPending === "false");
    await frames();
    const geometry = await page.evaluate(() => {
      const view = window.stabilityProbe.view(), result = [];
      for (const line of view.contentDOM.querySelectorAll(".cm-line")) {
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          if (node.parentElement.closest("button, .tr-footnote-controls, .tr-image-source-placeholder") || node.textContent.length < 3) continue;
          const range = document.createRange(); range.setStart(node, 1); range.setEnd(node, 2);
          const box = range.getBoundingClientRect();
          if (!box.height || box.top < 0 || box.bottom > innerHeight - 40) continue;
          const expected = view.posAtDOM(node, 1), x = box.left + .1, y = (box.top + box.bottom) / 2;
          const actual = view.posAtCoords({ x, y });
          const coords = view.coordsAtPos(expected);
          result.push({ text: node.textContent.slice(0, 25), expected, actual, delta: actual - expected,
            yDifference: coords ? coords.top - box.top : null });
        }
      }
      return result;
    });
    const wrong = geometry.filter(item => item.actual === null || Math.abs(item.delta) > 1);
    const line = page.locator(".cm-line").filter({ hasText: kind === "plain" ? "纯文行10：" : kind === "images" ? "图片之后1" : kind === "files" ? "文件之后1" : "第二段1" }).first();
    await line.scrollIntoViewIfNeeded(); await frames();
    const lineBounds = await line.boundingBox();
    // Keep the sample away from the sticky footer; browser DOM scrolling alone
    // doesn't account for a sibling overlay when reporting element visibility.
    if (lineBounds.y + lineBounds.height > 720) {
      await page.mouse.move(900, 500); await page.mouse.wheel(0, lineBounds.y - 450); await frames();
    }
    const point = await line.evaluate(line => {
      const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let node;
      while ((node = walker.nextNode())) if (node.textContent.includes("之后1") || node.textContent.includes("纯文行10") || node.textContent.includes("第二段1")) {
        const range = document.createRange(); range.setStart(node, 2); range.setEnd(node, 3); const box = range.getBoundingClientRect();
        return { x: box.left + .1, y: (box.top + box.bottom) / 2, expected: window.stabilityProbe.view().posAtDOM(node, 2) };
      }
      throw new Error("Missing sample text");
    });
    await page.mouse.click(point.x, point.y); await frames();
    const actualClick = await page.evaluate(() => window.stabilityProbe.view().state.selection.main.head);
    const beforeInput = await page.evaluate(() => ({ scroll: window.stabilityProbe.scroll()?.scrollTop, body: window.stabilityProbe.doc().body }));
    await page.keyboard.type("Q"); await frames();
    const afterInput = await page.evaluate(() => ({ scroll: window.stabilityProbe.scroll()?.scrollTop, body: window.stabilityProbe.doc().body }));
    results.push({ kind, mode, geometryWrong: wrong, click: { ...point, actual: actualClick },
      inputScrollDelta: afterInput.scroll - beforeInput.scroll,
      inputAtExpected: afterInput.body === beforeInput.body.slice(0, point.expected) + "Q" + beforeInput.body.slice(point.expected) });
    if (kind === "images" || kind === "files") {
      await page.evaluate(({ kind, mode }) => window.stabilityProbe.sample(kind, mode), { kind, mode });
      await frames();
      await page.waitForFunction(() => document.querySelector(".cm-editor")?.dataset.imagesPending === "false");
      await frames();
      const points = await page.evaluate(kind => {
        const view = window.stabilityProbe.view();
        const point = text => {
          const line = [...view.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent.includes(text));
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let node; while ((node = walker.nextNode())) if (node.textContent.includes(text)) {
            const range = document.createRange(); range.setStart(node, 2); range.setEnd(node, 3); const rect = range.getBoundingClientRect();
            return { x: rect.left + .1, y: (rect.top + rect.bottom) / 2, position: view.posAtDOM(node, 2) };
          }
          throw new Error("No drag sample");
        };
        return { from: point(kind === "images" ? "图片之前0" : "文件之前0"), to: point(kind === "images" ? "图片之后0" : "文件之后0") };
      }, kind);
      await page.mouse.move(points.from.x, points.from.y); await page.mouse.down();
      await page.mouse.move(points.to.x, points.to.y, { steps: 15 }); await frames();
      const held = await page.evaluate(position => {
        const view = window.stabilityProbe.view();
        return { head: view.state.selection.main.head, y: view.coordsAtPos(position)?.top, contentHeight: view.contentHeight };
      }, points.to.position);
      await page.mouse.up(); await frames();
      const released = await page.evaluate(() => window.stabilityProbe.view().state.selection.main.head);
      results.at(-1).drag = { expected: points.to.position, actual: held.head, released, pointY: points.to.y, afterY: held.y };
      // Start a fresh selection, not HTML drag-and-drop of the existing range.
      await page.evaluate(() => window.stabilityProbe.view().dispatch({ selection: { anchor: 0 } })); await frames();
      await page.mouse.move(points.to.x, points.to.y); await page.mouse.down();
      await page.mouse.move(points.from.x, points.from.y, { steps: 15 }); await frames();
      const reverse = await page.evaluate(() => window.stabilityProbe.view().state.selection.main.head);
      await page.mouse.up(); await frames();
      results.at(-1).reverseDrag = { expected: points.from.position, actual: reverse };
    }
  }
  const extra = [];
  for (const mode of ["single", "quick", "flow"]) {
    await page.evaluate(mode => window.stabilityProbe.sample("plain", mode), mode); await frames();
    const paragraph = page.locator(".cm-line").filter({ hasText: "纯文行10：" }).first();
    await paragraph.scrollIntoViewIfNeeded(); await frames();
    // Leave enough visible space for the newly wrapped lines. Larger line spacing
    // can otherwise put the caret against the footer and correctly scroll it into view.
    const paragraphBox = await paragraph.boundingBox();
    if (paragraphBox.y > 250) {
      await page.mouse.move(paragraphBox.x + 20, Math.min(paragraphBox.y, 600));
      await page.mouse.wheel(0, paragraphBox.y - 220); await frames();
    }
    await paragraph.click(); await page.keyboard.press("Home"); await frames();
    const before = await page.evaluate(() => {
      window.savedEditor = window.stabilityProbe.view();
      return { scroll: window.stabilityProbe.scroll().scrollTop, body: window.stabilityProbe.doc().body,
        caret: window.savedEditor.coordsAtPos(window.savedEditor.state.selection.main.head) };
    });
    await page.keyboard.insertText("长段落换行检查，正文应保持在当前可见位置。".repeat(6));
    await page.keyboard.press("Enter"); await frames();
    const typed = await page.evaluate(() => ({ body: window.stabilityProbe.doc().body, scroll: window.stabilityProbe.scroll().scrollTop,
      sameEditor: window.stabilityProbe.view() === window.savedEditor,
      caret: window.savedEditor.coordsAtPos(window.savedEditor.state.selection.main.head) }));
    await page.keyboard.press("Control+z"); await frames();
    const undone = await page.evaluate(() => window.stabilityProbe.doc().body);
    await page.keyboard.press("Control+y"); await frames();
    extra.push({ mode, longInputScrollDelta: typed.scroll - before.scroll, beforeCaret: before.caret, afterCaret: typed.caret, sameEditor: typed.sameEditor,
      history: undone !== typed.body && await page.evaluate(() => window.stabilityProbe.doc().body) === typed.body });

    await page.evaluate(mode => { window.stabilityProbe.delay(); window.stabilityProbe.sample("images", mode); }, mode); await frames();
    const points = await page.evaluate(() => {
      const view = window.stabilityProbe.view();
      return ["图片之前0", "图片之后0"].map(text => {
        const line = [...view.contentDOM.querySelectorAll(".cm-line")].find(line => line.textContent.includes(text));
        const node = line.firstChild, range = document.createRange(); range.setStart(node, 2); range.setEnd(node, 3);
        const rect = range.getBoundingClientRect();
        return { x: rect.left + .1, y: (rect.top + rect.bottom) / 2, position: view.posAtDOM(node, 2) };
      });
    });
    await page.mouse.move(points[0].x, points[0].y); await page.mouse.down();
    await page.mouse.move(points[1].x, points[1].y, { steps: 10 }); await frames();
    await page.evaluate(() => window.stabilityProbe.release()); await frames();
    const during = await page.evaluate(position => {
      const view = window.stabilityProbe.view(); return { y: view.coordsAtPos(position).top, head: view.state.selection.main.head };
    }, points[1].position);
    // Move again at the same pointer location after the asynchronous result arrives.
    await page.mouse.move(points[1].x + 1, points[1].y); await frames();
    const heldHead = await page.evaluate(() => window.stabilityProbe.view().state.selection.main.head);
    await page.mouse.up(); await frames();
    await page.waitForFunction(() => document.querySelector(".cm-editor")?.dataset.imagesPending === "false");
    extra.at(-1).lateImage = { expected: points[1].position, heldHead, during, pointerY: points[1].y };
  }
  await mkdir("src-tauri/target/m13-evidence", { recursive: true });
  await writeFile(`src-tauri/target/m13-evidence/${evidence}.json`, JSON.stringify({ results, extra, errors }, null, 2));
  console.log(JSON.stringify({ extra }, null, 2));
  console.log(JSON.stringify(results.map(({ geometryWrong, ...row }) => ({ ...row, geometryWrong: geometryWrong.length })), null, 2));
  assert.deepEqual(errors, []);
  if (!process.env.THOUGHTRAIL_PROBE_ONLY) {
    assert.ok(results.every(row => !row.geometryWrong.length && row.click.expected === row.click.actual && row.inputAtExpected), "DOM text, pointer and actual edit positions must agree");
    assert.ok(results.every(row => Math.abs(row.inputScrollDelta || 0) < 3), "Typing a character in visible text must not change viewport");
    assert.ok(results.every(row => !row.drag || row.drag.expected === row.drag.actual && row.drag.expected === row.drag.released && row.reverseDrag.actual === row.reverseDrag.expected), "Cross-resource pointer selection must keep its document endpoint in both directions");
    assert.ok(extra.every(row => row.sameEditor && row.history && Math.abs(row.longInputScrollDelta) < 8), "Long wrapped input retains its viewport, editor and history within sub-line measurement rounding");
    assert.ok(extra.every(row => row.lateImage.heldHead === row.lateImage.expected), "Late image loading must not move the text under a held pointer");
  }
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
