import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { buildBrowserFixture } from "./fixtures/build-browser-fixture.mjs";

// Use an installed Playwright/Chromium or Edge. No browser download and no production dependency.
// THOUGHTRAIL_PLAYWRIGHT_MODULE can point to a shared runtime's playwright package.
const require = createRequire(import.meta.url);
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck",
  "--jsx", "react-jsx", "--moduleResolution", "bundler", "--module", "esnext", "--target", "es2022",
  "--lib", "ES2022,DOM,DOM.Iterable", "--types", "vite/client", "--esModuleInterop",
  "scripts/fixtures/settings-layout.tsx"], { stdio: "inherit" });
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const browser = await chromium.launch({ headless: true, channel: process.env.THOUGHTRAIL_BROWSER_CHANNEL || "msedge" });
try {
  const { js, css } = await buildBrowserFixture("settings-layout", "production", "iife");
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => route.abort());
  await page.setContent('<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div></body></html>');
  await page.addStyleTag({ content: css });
  await page.addScriptTag({ content: js });
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  let cases = 0;
  for (const [width, height] of [[1410, 896], [1100, 740], [1040, 700], [960, 640], [760, 560], [480, 500], [360, 500], [960, 360]]) {
    await page.setViewportSize({ width, height });
    for (const theme of [0, 1, 2]) for (const section of [null, "editor", "shortcuts", "ai", "library", "backup", "other"]) {
      await page.evaluate(({ section, theme }) => window.renderSettings(section, theme), { section, theme });
      await settle();
      await page.locator("details").evaluateAll(items => items.forEach(item => item.open = true));
      if (section === "library") await page.getByRole("button", { name: "改名", exact: true }).click();
      await settle();
      const label = `${width}×${height} / theme ${theme} / ${section ?? "home"}`;
      const measurements = await page.evaluate(() => {
        const dialog = document.querySelector(".app-settings-dialog");
        const rect = dialog.getBoundingClientRect();
        const problems = [];
        for (const el of [document.documentElement, dialog, ...dialog.querySelectorAll("*")]) {
          const box = el.getBoundingClientRect();
          if (!box.width || !box.height) continue;
          const style = getComputedStyle(el);
          if (/(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1)
            problems.push(`horizontal overflow ${el.className}: ${el.scrollWidth}/${el.clientWidth}`);
          if (el.matches("button,input,textarea,select,summary") &&
            (box.left < rect.left + 1 || box.right > rect.right - 1))
            problems.push(`clipped control ${el.tagName} ${el.getAttribute("aria-label") ?? el.textContent?.slice(0, 30)}`);
        }
        const masterVisible = Boolean(document.querySelector(".settings-master-pane").getBoundingClientRect().width);
        const detailVisible = Boolean(document.querySelector(".settings-detail-pane").getBoundingClientRect().width);
        return { problems, width: rect.width, height: rect.height, left: rect.left, top: rect.top, masterVisible, detailVisible };
      });
      assert.deepEqual(measurements.problems, [], label);
      assert(measurements.left >= 11 && measurements.top >= 11, label);
      assert(measurements.width <= width - 24 && measurements.height <= height - 24, label);
      if (width === 1410) {
        assert.equal(measurements.width, 1060, label);
        assert.equal(measurements.height, 780, label);
      }
      assert.equal(measurements.masterVisible, width > 860 || section === null, label);
      assert.equal(measurements.detailVisible, width > 860 || section !== null, label);
      // Every enabled control can be scrolled into view and actually hit, including the last backup row.
      if (section) for (const control of await page.locator(".settings-detail-pane button:enabled, .settings-detail-pane input:enabled, .settings-detail-pane textarea:enabled, .settings-detail-pane select:enabled, .settings-detail-pane summary").all()) {
        // The back button is only there while a narrow window shows one pane at a time.
        if (await control.getAttribute("aria-label") === "返回设置首页" && width > 860) continue;
        await control.scrollIntoViewIfNeeded();
        assert(await control.evaluate(el => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return hit === el || el.contains(hit);
        }), `${label}: unreachable ${await control.textContent()}`);
      }
      // The list and the content share the dialog on a wide window, so only a narrow one needs a way back.
      assert.equal(await page.getByRole("button", { name: "返回设置首页", exact: true }).count(), section && width <= 860 ? 1 : 0, label);
      if (section && width <= 860) {
        await page.getByRole("button", { name: "返回设置首页", exact: true }).click();
        assert(await page.locator(".settings-master-pane").isVisible(), `${label}: return navigation`);
      }
      cases += 1;
    }
  }
  // Resize the same mounted AI page: responsive changes must not reset instructions or expanded controls.
  await page.setViewportSize({ width: 1410, height: 896 });
  await page.evaluate(() => window.renderSettings("ai"));
  await settle();
  await page.locator(".ai-generation-controls summary").first().click();
  const instruction = page.locator(".ai-task-details").filter({ hasText: "生成标题的指令" });
  await instruction.locator("summary").click();
  await instruction.locator("textarea").fill("F5 未提交输入保持");
  await page.setViewportSize({ width: 480, height: 500 });
  await settle();
  assert.equal(await instruction.locator("textarea").inputValue(), "F5 未提交输入保持");
  assert(await page.locator(".ai-generation-controls").first().evaluate(el => el.open));
  assert.deepEqual(errors, []);
  console.log(`Settings layout: ${cases} viewport/theme/section cases passed; control reachability, navigation and live resize passed.`);
} finally {
  await browser.close();
}
