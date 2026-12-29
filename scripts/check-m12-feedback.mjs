import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("m12-feedback");
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const server = createServer((req, res) => {
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join("; "));
  if (req.url === "/fixture.js") { res.setHeader("Content-Type", "text/javascript"); res.end(js); }
  else if (req.url === "/fixture.css") { res.setHeader("Content-Type", "text/css"); res.end(css); }
  else { res.setHeader("Content-Type", "text/html; charset=utf-8"); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1050, height: 850 } });
  const errors = []; page.on("pageerror", e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.locator(".sidebar-library .document-row__date").first().waitFor();
  const colours = () => page.locator(".sidebar-tree .folder-entry").evaluateAll(rows => Object.fromEntries(rows.map(row => [row.dataset.reorderId, getComputedStyle(row.querySelector(".folder-row__rail")).backgroundColor])));
  const before = await colours();
  await page.evaluate(() => window.feedbackProbe.add());
  await page.getByRole("button", { name: /资料目录 7/ }).waitFor();
  const after = await colours();
  for (const [id, color] of Object.entries(before)) assert.equal(after[id], color);
  assert.equal((await page.locator(".sidebar-library .document-row__date").allTextContents()).includes("25 分钟"), true);
  for (const index of [0, 1, 2]) {
    await page.evaluate(index => window.feedbackProbe.theme(index), index);
    for (const [tab, list] of [["最近", ".sidebar-recent"], ["目录", ".sidebar-library"]]) {
    await page.getByRole("tab", { name: tab, exact: true }).click();
    const rows = page.locator(`${list} .document-row__main`);
    for (let item = 0; item < await rows.count(); item++) {
      // The time appears on the row under the pointer and must not cover the name.
      await rows.nth(item).hover();
      assert.ok(await rows.nth(item).evaluate(row => {
        const date = row.querySelector(".document-row__date"); const title = row.querySelector(".document-row__title");
        return getComputedStyle(date).opacity === "1" && getComputedStyle(date).visibility === "visible" && date.getBoundingClientRect().left >= title.getBoundingClientRect().right - 1 && row.scrollWidth <= row.clientWidth + 1;
      }));
    }
    }
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  // Let the last theme change paint first: a late first frame would eat into the 150ms fade.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  await page.evaluate(() => window.feedbackProbe.publish("操作成功"));
  await page.getByText("操作成功", { exact: true }).waitFor();
  await page.waitForFunction(() => { const el = document.querySelector(".operation-notice--expires"); return el && Number(getComputedStyle(el).opacity) < .98 && Number(getComputedStyle(el).opacity) > 0; });
  await page.getByText("操作成功", { exact: true }).waitFor({ state: "detached", timeout: 3000 });
  assert.equal(await page.getByText("独立样本冲突，需明确处理", { exact: false }).count(), 1);
  assert.equal(await page.getByRole("button", { name: "撤销", exact: true }).count(), 1);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => window.feedbackProbe.publish("减少动效成功提示"));
  assert.equal(await page.locator(".operation-notice--expires").evaluate(el => getComputedStyle(el).animationName), "none");
  await page.evaluate(() => window.feedbackProbe.publish("样本异常保持可见", true));
  await page.waitForTimeout(2100);
  assert.equal(await page.getByText("样本异常保持可见").count(), 1);
  await mkdir("docs/visual-baselines", { recursive: true });
  await page.screenshot({ path: "docs/visual-baselines/M12_提示时间与文件夹颜色.png" });
  assert.deepEqual(errors, []);
  console.log("FEEDBACK_PASS: themes/row layout, stable colours, fade/reduced motion, persistent conflict/undo");
} finally { await browser?.close(); server.close(); }
