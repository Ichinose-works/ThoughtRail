import assert from "node:assert/strict";
import { readFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
const { chromium } = await desktopPlaywright();
const { js, css } = await buildBrowserFixture("sidebar-motion");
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
  const context = await browser.newContext({ viewport: { width: 1200, height: 820 }, reducedMotion: "no-preference" });
  const page = await context.newPage();
  const errors = []; page.on("pageerror", error => { errors.push(error.message); console.error(error.stack); });
  const url = `http://127.0.0.1:${server.address().port}`;
  const snapshot = () => page.evaluate(() => window.sidebarMotionProbe.snapshot());
  const flowAnchor = () => page.evaluate(() => {
    const scroll = document.querySelector('.flow-scroll');
    if (!scroll) return null;
    const top = scroll.getBoundingClientRect().top;
    const card = [...scroll.querySelectorAll('.flow-card')].find(el => el.getBoundingClientRect().bottom > top);
    return card ? { id: card.getAttribute('data-reorder-document-id'), offset: card.getBoundingClientRect().top - top } : null;
  });
  const settled = () => page.waitForTimeout(350);
  const motion = (selector, target, reverse = false) => page.evaluate(async ({ selector, target, reverse }) => {
    const samples = [];
    const element = document.querySelector(selector);
    const measure = () => {
      const rect = element.getBoundingClientRect();
      samples.push({ height: rect.height, left: rect.left, rows: document.querySelectorAll(".sidebar-tree__virtual-row").length,
        overflow: document.documentElement.scrollWidth > innerWidth,
        animations: document.getAnimations().filter(item => item.animationName !== "toolbar-edge").length });
    };
    measure(); document.querySelector(target).click();
    const start = performance.now(); let reversed = false;
    while (performance.now() - start < 320) {
      await new Promise(requestAnimationFrame); measure();
      if (reverse && !reversed && performance.now() - start > 45) { document.querySelector(target).click(); reversed = true; }
    }
    return samples;
  }, { selector, target, reverse });
  const checkTransition = (values, label, dimension = "height") => {
    const a = values[0][dimension], b = values.at(-1)[dimension];
    assert.ok(Math.abs(a - b) > 2, `${label}: different endpoints ${a} / ${b}`);
    assert.ok(values.some(sample => sample[dimension] > Math.min(a, b) + 1 && sample[dimension] < Math.max(a, b) - 1), `${label}: measured intermediate size ${JSON.stringify(values)}`);
    assert.ok(values.every(sample => !sample.overflow), `${label}: no horizontal overflow`);
  };
  await page.goto(`${url}/?collapsed`); await page.locator(".cm-content").waitFor();
  assert.equal(await page.evaluate(() => document.getAnimations().filter(item => item.animationName !== "toolbar-edge").length), 0, "initial recovered layout is immediate");
  const inbox = '.sidebar-tree [data-reorder-id="inbox"] button';
  checkTransition(await motion(".sidebar-tree", inbox), "ordinary open");
  checkTransition(await motion(".sidebar-tree", inbox), "ordinary close");
  const reversed = await motion(".sidebar-tree", inbox, true);
  assert.ok(Math.abs(reversed[0].height - reversed.at(-1).height) < 1, "interrupted open returns to last collapsed state");
  await page.locator(inbox).click(); await settled();
  const reopen = await motion(".sidebar-tree", inbox, true);
  assert.ok(Math.abs(reopen[0].height - reopen.at(-1).height) < 1, `interrupted close returns to last expanded state ${JSON.stringify(reopen)}`);
  const long = await motion(".sidebar-tree", '.sidebar-tree__expand-documents');
  checkTransition(long, "long list open");
  assert.ok(Math.max(...long.map(sample => sample.rows)) < 100, "long list remains virtualized throughout");
  await page.locator(inbox).click(); await settled();
  assert.equal(await page.locator('.sidebar-tree__virtual-row--document').count(), 0, `no invisible departing documents ${JSON.stringify(await page.evaluate(() => ({ expansion: window.sidebarMotionProbe.snapshot().expansion, tree: document.querySelector('.sidebar-tree').getBoundingClientRect().height, rows: [...document.querySelectorAll('.sidebar-tree__virtual-row')].slice(0, 3).map(el => ({ text: el.textContent, inert: el.inert, height: el.getBoundingClientRect().height })) })))}`);
  checkTransition(await motion(".sidebar-tree", '[data-reorder-id="folder"] button'), "ordinary parent");
  checkTransition(await motion(".sidebar-tree", '[data-reorder-id="child"] button'), "ordinary child");
  // One list at a time: open each before watching it move.
  const list = async name => { await page.getByRole("tab", { name, exact: true }).click(); await settled(); };
  await list("最近");
  checkTransition(await motion(".sidebar-recent", '.sidebar-recent > button'), "recent");
  await list("总集");
  checkTransition(await motion(".sidebar-aggregate-tree", '.sidebar-tree__folder--aggregate-root > button'), "aggregate root");
  checkTransition(await motion(".sidebar-aggregate-tree", '.sidebar-tree__folder--aggregate-root > button'), "aggregate root again");
  checkTransition(await motion(".sidebar-aggregate-tree", '[data-reorder-id="ag-parent"] button'), "aggregate parent");
  checkTransition(await motion(".sidebar-aggregate-tree", '[data-reorder-id="ag-child"] button'), "aggregate child");
  await list("标签");
  checkTransition(await motion(".tag-filter-entry", '.tag-filter-entry > button'), "tag");
  await list("目录");
  for (const [selector, menu] of [
    ['.sidebar-recent', '折叠最近修改列表'], ['.sidebar-library', '折叠所有文件夹'],
    ['.sidebar-aggregate-tree', '折叠总集及全部子文件夹'], ['.tag-filter-list', '折叠所有标签']
  ]) {
    const before = await snapshot();
    await page.locator(selector).evaluate(el => el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 40, clientY: 180 })));
    await page.getByRole('menuitem', { name: menu, exact: true }).click(); await settled();
    const after = await snapshot();
    assert.equal(after.active, before.active); assert.equal(after.folder, before.folder); assert.equal(after.mode, before.mode);
  }
  // Reopen through the existing session, then exercise global collapse during entry.
  await page.evaluate(() => window.sidebarMotionProbe.session.update(state => ({ ...state, recent: true, aggregateRoot: true, folders: ['inbox'], tags: ['tag:%E6%A0%87%E7%AD%BE0'] })));
  await page.locator('.sidebar__fixed-header').click({ button: "right", position: { x: 4, y: 4 } });
  await page.getByRole("menuitem", { name: "折叠侧栏全部列表" }).click(); await settled();
  assert.ok((await snapshot()).expansion.folders.length === 0);
  assert.equal(await page.locator('.sidebar .folder-row[aria-expanded="true"]').count(), 0);
  assert.equal(await page.locator('.sidebar-collapse:not([hidden]) [data-reorder-kind="document"]').count(), 0);
  console.log("PASS: initial recovery, all list regions, reversal, long virtualization and global collapse");

  const second = await context.newPage(); await second.goto(`${url}/?collapsed`); await second.locator(".cm-content").waitFor();
  await page.locator(inbox).click(); await settled();
  assert.deepEqual(await second.evaluate(() => window.sidebarMotionProbe.snapshot().expansion.folders), []);
  await second.close();
  for (const mode of ["single", "quick", "flow"]) {
    await page.evaluate(mode => window.sidebarMotionProbe.setMode(mode), mode); await settled();
    if (mode === "flow") {
      await page.locator('.flow-scroll').evaluate(el => { el.scrollTop = 6500; }); await settled();
    }
    // Select an actually visible flow card; overscan editors may be above the viewport.
    await page.evaluate(() => {
      const contents = [...document.querySelectorAll('.cm-content')];
      const element = contents.find(el => { const r = el.getBoundingClientRect(); return r.top >= 80 && r.top < innerHeight - 80; }) ?? contents[0];
      element.focus();
    });
    const insertion = `${mode}动效续写`;
    await page.keyboard.press("Control+Home"); await page.keyboard.insertText(insertion);
    await page.keyboard.press("Shift+ArrowLeft");
    const before = await snapshot(), focused = before.editors.find(item => item.focused);
    const anchorBefore = await flowAnchor();
    assert.ok(focused, `${mode}: editor focused before toggle`);
    const scrollBefore = await page.locator('.sidebar__scroll-body').evaluate(el => { el.scrollTop = 100; return el.scrollTop; });
    checkTransition(await motion(".workspace", '[aria-label="切换侧栏"]'), `${mode} sidebar hide`, "left");
    const after = await snapshot(), current = after.editors.find(item => item.focused);
    assert.deepEqual(current, focused, `${mode}: same editor, input, focus and selection`);
    assert.equal(after.active, before.active, `${mode}: active document retained`);
    if (anchorBefore) {
      const anchorAfter = await flowAnchor();
      assert.equal(anchorAfter.id, anchorBefore.id, "flow anchor document retained");
      assert.ok(Math.abs(anchorAfter.offset - anchorBefore.offset) <= 2, `flow anchor retained within 2px: ${JSON.stringify([anchorBefore, anchorAfter])}`);
    }
    assert.equal(await page.locator('.sidebar__scroll-body').evaluate(el => el.scrollTop), scrollBefore, "sidebar scroll retained while hidden");
    checkTransition(await motion(".workspace", '[aria-label="切换侧栏"]'), `${mode} sidebar show`, "left");
    assert.deepEqual((await snapshot()).editors.find(item => item.focused), focused);
    if (anchorBefore) {
      const anchorAfter = await flowAnchor();
      assert.equal(anchorAfter.id, anchorBefore.id);
      assert.ok(Math.abs(anchorAfter.offset - anchorBefore.offset) <= 2);
    }
    await page.keyboard.press("Control+z");
    assert.ok(!(await snapshot()).editors.find(item => item.focused).body.startsWith(insertion), `${mode}: undo survived layout transition`);
    await page.keyboard.press("Control+y");
    assert.equal((await snapshot()).editors.find(item => item.focused).body, focused.body);
  }
  console.log("PASS: single, quick and virtual flow preserve editor identity/focus/selection/undo and sidebar scroll");
  await page.evaluate(() => window.sidebarMotionProbe.editTitle(window.sidebarMotionProbe.snapshot().active)); await settled();
  const title = page.locator('.inline-title-editor input'); await title.fill("未提交的标题动效验收");
  const titleNode = await title.elementHandle();
  await motion(".workspace", '[aria-label="切换侧栏"]');
  assert.equal(await title.inputValue(), "未提交的标题动效验收");
  assert.equal(await titleNode.evaluate(el => el === document.activeElement && el.isConnected), true);
  await motion(".workspace", '[aria-label="切换侧栏"]');
  await page.keyboard.press("Escape");
  const handle = await page.getByRole("separator", { name: "调整侧栏宽度" }).boundingBox();
  await page.mouse.move(handle.x + 3, 200); await page.mouse.down(); await page.mouse.move(handle.x + 83, 200);
  assert.equal(await page.locator('.app-shell').evaluate(el => getComputedStyle(el).transitionDuration), "0s", "resize follows pointer directly");
  assert.ok(Math.abs((await page.locator('.workspace').boundingBox()).x - ((await snapshot()).width)) < 1);
  await page.mouse.up();
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await motion(".workspace", '[aria-label="切换侧栏"]');
  assert.ok(reduced.slice(1).every(sample => sample.left === reduced.at(-1).left), "reduced sidebar motion is immediate");
  await page.evaluate(() => window.sidebarMotionProbe.toggle()); await settled();
  const reducedList = await motion(".sidebar-tree", inbox);
  assert.ok(reducedList.slice(1).every(sample => Math.abs(sample.height - reducedList.at(-1).height) < 1), "reduced list motion is immediate");
  await page.goto(`${url}/?collapsed&hidden`); await page.locator('.cm-content').waitFor();
  assert.equal((await page.locator('.workspace').boundingBox()).x, 0);
  assert.equal(await page.evaluate(() => document.getAnimations().filter(item => item.animationName !== "toolbar-edge").length), 0);
  assert.deepEqual(errors, []);
  await page.evaluate(() => window.sidebarMotionProbe.toggle()); await settled();
  await mkdir("docs/visual-baselines", { recursive: true });
  await page.screenshot({ path: "docs/visual-baselines/侧栏动效_独立浏览器验收.png" });
  console.log("PASS: independent windows, title draft, direct resizing, reduced motion and initially hidden layout");
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
