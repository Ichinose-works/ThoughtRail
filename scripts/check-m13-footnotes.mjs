import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m13-footnotes.tsx"], bundle: true, write: false, format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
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
  assert.equal(await page.getByRole("button", { name: "返回正文", exact: true }).count(), 0);
  await page.locator('[data-tr-footnote-kind="definition"]').click();
  await page.keyboard.type(" continued body");
  assert.ok((await body()).indexOf("continued body") < (await body()).indexOf("[^1]:"));
  await reset("正文"); await setCaret(2);
  await page.keyboard.type("[^12"); assert.equal(await body(), "正文[^12]\n\n[^12]: ");
  await page.keyboard.type("]"); await frame();
  assert.equal(await body(), "正文[^12]\n\n[^12]: ");
  assert.equal(await page.evaluate(() => window.footnoteProbe.view().state.selection.main.head), 7);
  await page.keyboard.press("Control+z"); await frame(); assert.equal(await body(), "正文");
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
  await reset("正文[^1] [^2]\n\n[^1]: 第一条\n\n[^2]: 第二条");
  await setCaret((await body()).indexOf("第一条") + 3);
  const pasted = "\n多段第一段\n\n- 列表\n  - 子层\n    代码缩进";
  await page.evaluate(text => {
    const data = new DataTransfer(); data.setData("text/plain", text);
    window.footnoteProbe.view().contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, pasted); await frame();
  const afterPaste = await body();
  assert.ok(afterPaste.includes("第一条" + pasted.replaceAll("\n", "\n    ") + "\n\n[^2]: 第二条"), afterPaste);
  const copied = await page.evaluate(() => {
    const view = window.footnoteProbe.view(), text = view.state.doc.toString();
    view.dispatch({ selection: { anchor: text.indexOf("第一条"), head: text.indexOf("\n\n[^2]:") } });
    const data = new DataTransfer();
    view.contentDOM.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
    return data.getData("text/plain");
  });
  assert.equal(copied, "第一条" + pasted);
  assert.equal(await body(), afterPaste);
  await setCaret(afterPaste.indexOf("多段第一段")); await page.keyboard.press("Backspace");
  assert.ok((await body()).includes("[^1]: 第一条多段第一段"), await body());
  await page.keyboard.press("Control+z"); assert.equal(await body(), afterPaste);
  await page.keyboard.press("Control+y"); assert.ok((await body()).includes("第一条多段第一段"));
  // Removing a real definition stays an explicit edit; later body typing must not recreate it.
  await reset("旧引用[^lost]\n\n[^2]: 后一条"); await setCaret(0); await page.keyboard.type("X");
  assert.ok(!(await body()).includes("[^lost]:"));
  const resourceNote = "正文[^1] [^2]\n\n[^1]: 说明\n    ![脚注图片](thoughtrail-asset://00000000-0000-4000-8000-000000000011)\n    [脚注文件.txt](thoughtrail-file://00000000-0000-4000-8000-000000000012)\n    资源之后仍是脚注\n\n[^2]: 第二条";
  await reset(resourceNote);
  await page.locator(".tr-image-preview img").waitFor().catch(async error => {
    console.log(await page.evaluate(() => ({ html: document.querySelector('.cm-editor')?.innerHTML,
      calls: window.resourceCalls, text: document.body.innerText })));
    throw error;
  });
  await page.locator(".tr-file-card").waitFor();
  await page.getByRole("button", { name: "收起脚注 1", exact: true }).click(); await frame();
  assert.equal(await page.locator(".tr-file-card").count(), 0);
  assert.equal(await page.locator(".tr-image-preview").count(), 0);
  assert.ok((await page.locator(".cm-content").innerText()).includes("第二条"));
  assert.equal(await body(), resourceNote);
  await page.getByRole("button", { name: "展开脚注 1", exact: true }).click(); await frame();
  await page.locator(".tr-file-card").waitFor(); await page.locator(".tr-image-preview img").waitFor();
  await page.setViewportSize({ width: 740, height: 510 }); await frame();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await mkdir("src-tauri/target/m13-evidence", { recursive: true });
  await page.screenshot({ path: "src-tauri/target/m13-evidence/脚注编辑验收.png" });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ result: "passed", colors, checks: "single/flow, multiple paragraphs, scoped styling, fold/navigation, actual paired-bracket typing, one undo/redo with body caret, body-before-notes, middle-note multiline clipboard, protected Backspace, explicit missing definitions, folded images/files, short viewport" }));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
