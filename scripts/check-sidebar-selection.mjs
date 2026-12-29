import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("sidebar-motion", process.env.THOUGHTRAIL_REACT_DEV ? "development" : "production");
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 1000 }, reducedMotion: "reduce" });
  const fresh = await browser.newPage({ viewport: { width: 1200, height: 820 } });
  const errors = [];
  fresh.on("pageerror", error => errors.push(error.message));
  await fresh.goto(`http://127.0.0.1:${server.address().port}/?fresh`);
  await fresh.locator(".sidebar__fixed-header").waitFor({ timeout: 5000 });
  assert.deepEqual(errors, [], "first launch without saved expansion must render");
  await fresh.close();
  await page.goto(`http://127.0.0.1:${server.address().port}/?collapsed`);
  await page.locator(".cm-content").waitFor();
  await page.evaluate(() => window.sidebarMotionProbe.session.update(state => ({ ...state, folders: ["folder", "child"] })));
  const row = page.locator('.sidebar-tree [data-reorder-id="d220"]');
  await row.waitFor();
  const measure = () => row.evaluate(el => {
    const main = el.querySelector(".document-row__main");
    return { row: el.getBoundingClientRect().left, main: main.getBoundingClientRect().left,
      rowBackground: getComputedStyle(el).backgroundColor, mainBackground: getComputedStyle(main).backgroundColor };
  });
  const before = await measure();
  await page.evaluate(() => window.sidebarMotionProbe.select(["d220", "d210", "d220"]));
  await page.waitForFunction(() => document.querySelector('.sidebar-tree [data-reorder-id="d220"]').classList.contains("is-selected"));
  const after = await measure();
  console.log(JSON.stringify({ before, after }));
  assert.equal(after.main, before.main, "selecting keeps each document's level");
  assert.ok(after.main - after.row >= 28, "nested document keeps ancestor indentation");
  assert.equal(after.rowBackground, "rgba(0, 0, 0, 0)", "multiselect must not paint ancestor indentation");
  assert.notEqual(after.mainBackground, "rgba(0, 0, 0, 0)", "selected document remains visibly selected");
  assert.equal(await page.locator('.sidebar-tree [data-reorder-id="folder"] .folder-row__count').textContent(), "30", "parent counts descendants");
  console.log("PASS: multi-selection paint and recursive ordinary count");
} finally { await browser?.close(); server.close(); }
