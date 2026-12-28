import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { build } from "esbuild";
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const bundle = await build({ entryPoints: ["scripts/fixtures/m12-editor-display.tsx"], bundle: true, write: false,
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
  const page = await browser.newPage({ viewport: { width: 1200, height: 950 } });
  const errors = []; page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`); await page.locator(".cm-content").waitFor();
  const original = await page.evaluate(() => window.fontProbe.body());
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable"); await cdp.send("CSS.enable");
  const reports = [];
  const measureTypography = async () => page.locator(".cm-line").evaluateAll(lines => lines.map(line => {
    const style = getComputedStyle(line), strong = line.querySelector(".tr-strong");
    return { text: line.textContent, size: parseFloat(style.fontSize), weight: style.fontWeight,
      synthesis: style.fontSynthesis, strongWeight: strong && getComputedStyle(strong).fontWeight,
      strongSynthesis: strong && getComputedStyle(strong).fontSynthesis };
  }));
  await mkdir("docs/visual-baselines", { recursive: true });
  // Use --simhei on Windows with SimHei installed to exercise a Chinese face without a bold variant.
  const cases = ["", "Consolas"];
  if (process.argv.includes("--simhei")) cases.push("SimHei");
  for (const font of cases) {
    const label = font === "SimHei" ? "黑体" : font ? "自定义样例" : "系统";
    await page.evaluate(name => window.fontProbe.choose(name), font);
    await page.waitForFunction(name => getComputedStyle(document.querySelector(".cm-content")).fontFamily.includes(name || "Segoe UI"), font);
    await page.evaluate(() => document.fonts.ready);
    const metrics = await page.locator(".cm-line").evaluateAll(lines => lines.map(line => {
      const computed = getComputedStyle(line), strong = line.querySelector(".tr-strong");
      return { text: line.textContent, font: computed.fontFamily, size: computed.fontSize, weight: computed.fontWeight,
        synthesis: computed.fontSynthesis, strongWeight: strong && getComputedStyle(strong).fontWeight,
        strongSynthesis: strong && getComputedStyle(strong).fontSynthesis };
    }));
    const singleTypography = await measureTypography();
    assert.equal(singleTypography[0].weight, "400", "Ordinary text keeps its configured weight");
    assert.equal(singleTypography[5].weight, "400", "Literal symbols are not Markdown bold");
    assert.equal(singleTypography[5].synthesis, "none");
    assert.equal(singleTypography[1].strongWeight, "700");
    assert.equal(singleTypography[1].strongSynthesis, "weight");
    assert.ok(singleTypography[2].size >= singleTypography[0].size * 1.14);
    assert.ok(singleTypography[4].size > singleTypography[3].size && singleTypography[3].size > singleTypography[2].size);
    const { root } = await cdp.send("DOM.getDocument");
    const fonts = [];
    for (const selector of [".cm-line", ".tr-strong"]) {
      const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
      fonts.push({ selector, ...await cdp.send("CSS.getPlatformFontsForNode", { nodeId }) });
    }
    const bold = page.locator(".cm-line").nth(1);
    const boldHash = createHash("sha256").update(await bold.screenshot()).digest("hex");
    // Compare the rendered Chinese run with synthesis off. Exclude Latin fallback and Markdown.
    const clip = await bold.locator(".tr-strong").first().evaluate(el => {
      const range = document.createRange();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let text;
      while ((text = walker.nextNode()) && !text.data.includes("中文书写")) {}
      if (!text) throw new Error("Missing Chinese sample");
      const start = text.data.indexOf("中文书写");
      range.setStart(text, start);
      range.setEnd(text, start + 4);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x, y, width, height };
    });
    const before = await page.screenshot({ clip });
    await bold.evaluate(line => line.querySelectorAll("*").forEach(el => el.style.fontSynthesis = "none"));
    const after = await page.screenshot({ clip });
    const synthesisChangesPixels = !before.equals(after);
    await bold.evaluate(line => line.querySelectorAll("*").forEach(el => el.style.removeProperty("font-synthesis")));
    if (font === "SimHei") {
      for (const run of fonts) {
        assert.ok(run.fonts.some(f => f.postScriptName === "SimHei" && f.glyphCount >= 4),
          "Both samples must render with SimHei. Check the installed Chinese fonts.");
      }
      assert.ok(synthesisChangesPixels, "Synthesized bold should change the Chinese glyphs");
    }
    reports.push({ font: font || "系统", metrics, fonts, synthesisChangesPixels, boldHash });
    await page.screenshot({ path: `docs/visual-baselines/M12_字体对照_${label}.png` });
    await page.evaluate(() => window.fontProbe.mode("flow"));
    await page.locator(".flow-card .cm-content").waitFor();
    assert.equal(await page.evaluate(() => window.fontProbe.body()), original);
    const relativeTypography = values => values.map(value => ({ ...value,
      size: Math.round(value.size / values[0].size * 1000) / 1000 }));
    assert.deepEqual(relativeTypography(await measureTypography()), relativeTypography(singleTypography),
      "Flow preserves its compact density while sharing weights and heading proportions");
    await page.evaluate(() => window.fontProbe.mode("settings"));
    const preview = page.getByRole("region", { name: "正文显示预览" });
    await preview.waitFor();
    const previewStyle = await preview.evaluate(element => {
      const normal = getComputedStyle(element.querySelector("p")), bold = getComputedStyle(element.querySelector("strong"));
      const heading = getComputedStyle(element.querySelector(".editor-preview-heading"));
      return { normalSize: parseFloat(normal.fontSize), boldWeight: bold.fontWeight,
        boldSynthesis: bold.fontSynthesis, headingSize: parseFloat(heading.fontSize), headingWeight: heading.fontWeight };
    });
    assert.equal(previewStyle.normalSize, singleTypography[0].size);
    assert.equal(previewStyle.boldWeight, singleTypography[1].strongWeight);
    assert.equal(previewStyle.boldSynthesis, "weight");
    assert.equal(previewStyle.headingSize, singleTypography[3].size);
    assert.equal(previewStyle.headingWeight, singleTypography[3].weight);
    await preview.screenshot({ path: `docs/visual-baselines/M12_字体预览_${label}.png` });
    await page.evaluate(() => window.fontProbe.mode("single")); await page.locator(".single-document .cm-content").waitFor();
  }
  assert.deepEqual(errors, []);
  await mkdir("src-tauri/target/m12-evidence", { recursive: true });
  await writeFile("src-tauri/target/m12-evidence/fonts.json", JSON.stringify(reports, null, 2));
  console.log(JSON.stringify(reports));
} finally { await browser?.close(); await new Promise(resolve => server.close(resolve)); }
