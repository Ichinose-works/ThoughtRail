import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";

const { js, css } = await buildBrowserFixture("sidebar-motion");
const { chromium } = await desktopPlaywright();
const server = createServer((request, response) => {
  if (request.url === "/app.js") { response.setHeader("Content-Type", "text/javascript"); response.end(js); }
  else if (request.url === "/app.css") { response.setHeader("Content-Type", "text/css"); response.end(css); }
  else {
    response.setHeader("Content-Type", "text/html; charset=utf-8");
    response.end('<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');
  }
});
let browser;
const evidence = {};
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1030, height: 640 }, reducedMotion: "reduce" });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.goto(`http://127.0.0.1:${server.address().port}/?menus&collapsed`);
  await page.locator(".cm-editor").waitFor();
  const item = (name, role = "menuitem") => page.getByRole(role, { name, exact: true });
  const main = page.locator('.sidebar-context-menu:not(.sidebar-context-submenu)');
  const submenu = name => page.getByRole("menu", { name, exact: true });
  const ordinary = page.locator('.sidebar-tree [data-reorder-id="folder"]');
  const child = page.locator('.sidebar-tree [data-reorder-id="child"]');
  const docRow = id => page.locator(`.sidebar-tree [data-reorder-id="${id}"]`);
  const moves = () => page.evaluate(() => window.sidebarMotionProbe.moves.current);
  await page.evaluate(() => window.sidebarMotionProbe.session.update(state => ({
    ...state, folders: ["folder", "child"], documentGroups: ["folder", "child"],
    aggregateRoot: true, aggregateFolders: ["ag-parent", "ag-child"]
  })));
  await ordinary.locator(".folder-row").click({ button: "right" });
  assert.equal(await page.getByRole("menuitemradio").count(), 0);
  assert.ok(await main.evaluate(el => el.scrollHeight <= el.clientHeight));
  await item("排序方式").focus();
  await page.keyboard.press("ArrowRight");
  await submenu("排序方式").waitFor();
  const triggerRect = await item("排序方式").boundingBox(), sortRect = await submenu("排序方式").boundingBox();
  assert.ok(sortRect.x >= triggerRect.x + triggerRect.width, "the submenu opens beside the trigger and keeps the root visible");
  assert.equal(await item("排序方式").getAttribute("aria-expanded"), "true");
  assert.equal(await item("手动顺序", "menuitemradio").getAttribute("aria-checked"), "true");
  await page.keyboard.press("ArrowLeft");
  assert.ok(await item("排序方式").evaluate(el => el === document.activeElement));
  assert.equal(await submenu("排序方式").count(), 0);
  await item("排序方式").click();
  await item("排序方式").click();
  assert.equal(await submenu("排序方式").count(), 0);
  await page.keyboard.press("Enter");
  await item("标题", "menuitemradio").click();
  assert.deepEqual((await moves()).at(-1), { action: "sort", folderId: "folder", mode: "title" });
  evidence.folderSort = "排序在父项右侧展开，点击可收起，方向左键可回到父项，执行后整组关闭";

  const otherRow = docRow("d211").locator("button").first();
  await otherRow.focus();
  await page.keyboard.press("Shift+F10");
  await item("更多").waitFor();
  assert.equal(await item("AI 拟题").count(), 0);
  assert.ok(await main.evaluate(el => el.scrollHeight <= el.clientHeight));
  await item("更多").click();
  await item("AI 拟题").click();
  assert.deepEqual((await moves()).at(-1), { action: "propose", id: "d211", folderId: "folder" });
  evidence.proposal = "非活动篇通过 Shift+F10 调用菜单，单篇拟题目标正确";

  async function blankSurface(selector, x = 16, y = 12) {
    const surface = page.locator(selector);
    await surface.click({ button: "right", position: { x, y } });
    await item("在目录中定位").waitFor();
  }
  await blankSurface(".single-view");
  await item("移动到文件夹").click();
  assert.ok(await item("普通子目录").isVisible());
  await item("更多文件夹…").click();
  const all = submenu("更多文件夹…");
  const search = page.getByRole("searchbox", { name: "搜索目标文件夹" });
  assert.equal(await page.getByRole("menu").count(), 3);
  assert.ok(await all.evaluate(el => el.scrollHeight > el.clientHeight));
  assert.equal(await all.getByRole("menuitem").count(), 15);
  await all.hover();
  await page.mouse.wheel(0, 700);
  await page.waitForFunction(() => document.querySelector('[role="menu"][aria-label="更多文件夹…"]').scrollTop > 0);
  await item("其他目录 12").scrollIntoViewIfNeeded();
  await search.fill("子目录");
  assert.ok(await item("普通父目录／普通子目录").isVisible());
  await search.fill("无此文件夹");
  assert.ok(await page.getByText("没有匹配的目标").isVisible());
  await page.keyboard.press("Escape");
  await item("普通子目录").click();
  assert.deepEqual((await moves()).at(-1), { action: "move", id: "d210", folderId: "child" });
  await page.getByRole("button", { name: "快速记录样本" }).click();
  await blankSurface(".single-view--quick");
  await item("在目录中定位").click();
  assert.deepEqual((await moves()).at(-1), { action: "locate", id: "d210" });
  evidence.editor = "三级菜单并列，完整目录支持滚动和全路径搜索；快速模式空白可定位";

  await mkdir("output/playwright/m29-menus", { recursive: true });
  async function reachable(trigger) {
    const hit = await trigger.evaluate(el => {
      const r = el.getBoundingClientRect(), y = Math.floor((r.top + r.bottom) / 2);
      const points = [];
      for (let x = Math.ceil(r.left + 4); x <= Math.floor(r.right - 4); x += 2) {
        if (document.elementFromPoint(x, y)?.closest("button") === el) points.push(x);
      }
      return points.length && { x: points[Math.floor(points.length / 2)], y, width: points.length * 2 };
    });
    assert.ok(hit && hit.width >= 18, `an exposed clickable part of the trigger is required: ${await trigger.textContent()}`);
    return hit;
  }
  const sidebarWasOpen = await page.evaluate(() => !window.sidebarMotionProbe.snapshot().hidden);
  if (sidebarWasOpen) await page.getByRole("button", { name: "切换侧栏" }).click();
  evidence.edge = [];
  for (const [width, height] of [[960, 480], [580, 290], [340, 270]]) {
    await page.setViewportSize({ width, height });
    const rightEdge = await page.locator(".single-view--quick").boundingBox();
    await page.mouse.click(Math.min(width, rightEdge.x + rightEdge.width) - 16, rightEdge.y + 60, { button: "right" });
    const move = item("移动到文件夹"), moreFolders = item("更多文件夹…"), moreCommands = item("更多");
    await move.click();
    await moreFolders.click();
    await search.waitFor();
    await page.waitForFunction(() => [...document.querySelectorAll('[role="menu"]')].every(el => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).visibility === "visible" && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
    }));
    const levels = await page.getByRole("menu").evaluateAll(menus => menus.map(menu => {
      const r = menu.getBoundingClientRect();
      return { x: r.x, width: r.width, direction: menu.dataset.horizontalPlacement };
    }));
    assert.deepEqual(levels.slice(1).map(level => level.direction), ["left", "left"]);
    const parentMove = await reachable(move), parentMore = await reachable(moreCommands), childMore = await reachable(moreFolders);
    evidence.edge.push({ width, height, levels, parentMove, parentMore, childMore });
    await page.screenshot({ path: `output/playwright/m29-menus/cascade-${width}.png` });
    await page.mouse.click(childMore.x, childMore.y);
    assert.equal(await submenu("更多文件夹…").count(), 0);
    await moreFolders.click();
    await search.waitFor();
    await page.mouse.click(parentMore.x, parentMore.y);
    await submenu("更多").waitFor();
    assert.equal(await submenu("移动到文件夹").count(), 0);
    if (width < 400) {
      const reopen = await reachable(move);
      await page.mouse.click(reopen.x, reopen.y);
      await moreFolders.click();
    } else {
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      assert.equal(await page.getByRole("menu").count(), 0);
    }
  }
  await search.fill("其他目录 12");
  await item("其他目录 12").click();
  assert.deepEqual((await moves()).at(-1), { action: "move", id: "d210", folderId: "more-11" });
  assert.equal(await page.getByRole("menu").count(), 0);
  await page.setViewportSize({ width: 1030, height: 640 });
  if (sidebarWasOpen) await page.getByRole("button", { name: "切换侧栏" }).click();

  await page.getByRole("button", { name: "一图流样本" }).click();
  const card = page.locator('.flow-card[data-reorder-document-id="d211"]');
  await card.scrollIntoViewIfNeeded();
  await card.click({ button: "right", position: { x: 4, y: 4 } });
  await item("在目录中定位").click();
  assert.deepEqual((await moves()).at(-1), { action: "locate", id: "d211" });
  await page.locator(".flow-scroll").click({ button: "right", position: { x: 12, y: 54 } });
  assert.ok(await page.getByRole("menu", { name: "编辑区操作" }).isVisible());
  assert.equal(await item("移动到文件夹").count(), 0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "临时拼接样本" }).click();
  await page.getByRole("separator", { name: "两篇文档的分隔线" }).waitFor();
  const gap = await page.locator('.flow-card[data-reorder-document-id="d210"]').evaluate(el => {
    const scroller = el.closest(".flow-scroll");
    const visible = scroller.getBoundingClientRect();
    scroller.scrollTop += el.getBoundingClientRect().bottom - visible.top - visible.height / 2;
    const rect = el.getBoundingClientRect();
    const x = rect.left + 24, y = rect.bottom + 2;
    return { x, y, target: document.elementFromPoint(x, y)?.className };
  });
  assert.match(gap.target, /flow-(canvas|scroll)/);
  await page.mouse.click(gap.x, gap.y, { button: "right" });
  assert.ok(await page.getByRole("menu", { name: "编辑区操作" }).isVisible());
  assert.equal(await item("在目录中定位").count(), 0);
  assert.equal(await item("移动到文件夹").count(), 0);
  await page.keyboard.press("Escape");
  evidence.flow = "卡片边缘命中该卡片，两侧留白与临时拼接分隔间隙仅出现通用操作";

  async function gapCursor(row) {
    await row.scrollIntoViewIfNeeded();
    const hit = await row.evaluate(el => {
      const r = el.getBoundingClientRect(), main = el.querySelector("button.folder-row").getBoundingClientRect();
      const x = main.left + 6;
      const y = Math.ceil(main.bottom);
      const target = document.elementFromPoint(x, y);
      return { x, y, row: target?.closest("[data-reorder-id]")?.dataset.reorderId, expected: el.dataset.reorderId,
        insideButton: !!target?.closest(".folder-row"), cursor: target && getComputedStyle(target).cursor };
    });
    await page.mouse.move(hit.x, hit.y);
    assert.equal(hit.insideButton, false);
    assert.equal(hit.row, hit.expected, JSON.stringify(hit));
    assert.ok(["auto", "default"].includes(hit.cursor), JSON.stringify(hit));
    return hit;
  }
  await page.getByRole("tab", { name: "总集", exact: true }).click();
  evidence.aggregateGap = (await gapCursor(page.locator('.sidebar-aggregate-tree [data-reorder-id="ag-parent"]'))).cursor;
  await page.getByRole("tab", { name: "目录", exact: true }).click();
  await page.waitForTimeout(200);
  await page.locator(".sidebar__scroll-body").evaluate(el => { el.scrollTop = 0; });
  await child.waitFor();
  await page.waitForTimeout(200);
  await child.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const ordinaryGap = await gapCursor(child);
  evidence.ordinaryGap = ordinaryGap.cursor;
  const start = await page.locator('.sidebar-tree .document-row[data-reorder-disabled="false"]').evaluateAll((rows, gap) => {
    return rows.map(el => {
      const r = el.querySelector(".document-row__main").getBoundingClientRect();
      return { x: r.left + 12, y: r.top + r.height / 2, id: el.dataset.reorderId };
    }).filter(({x,y,id}) => y >= 0 && y < innerHeight &&
      document.elementFromPoint(x,y)?.closest("[data-reorder-id]")?.dataset.reorderId === id)
      .sort((a,b) => Math.abs(a.y-gap.y) - Math.abs(b.y-gap.y))[0];
  }, ordinaryGap);
  assert.ok(start, "an actual draggable document must be visible beside the measured gap");
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(ordinaryGap.x, ordinaryGap.y, { steps: 6 });
  await page.waitForFunction(() => document.body.classList.contains("is-tree-reordering"));
  assert.equal(await page.evaluate(({x,y}) => getComputedStyle(document.elementFromPoint(x,y)).cursor, ordinaryGap), "grabbing");
  await page.mouse.up();
  const drop = (await moves()).at(-1);
  assert.equal(drop.item?.id, start.id, JSON.stringify({ drop, start, ordinaryGap }));
  assert.equal(drop.target.id, "child");
  assert.equal(drop.target.placement, "after");
  evidence.drag = "实际拖入同一间隙仍显示抓取中，释放到原插入位置";
  assert.deepEqual(errors, []);
  await writeFile("output/playwright/m29-menus/results.json", JSON.stringify({ ...evidence, errors }, null, 2));
  console.log("PASS", JSON.stringify(evidence));
} finally {
  await browser?.close();
  server.close();
}
