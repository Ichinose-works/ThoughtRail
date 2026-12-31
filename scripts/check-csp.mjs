import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { build } from "esbuild";
import { createServer, preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const config = JSON.parse(await readFile("src-tauri/tauri.conf.json", "utf8"));
const header = policy => Object.entries(policy).map(([key, value]) => `${key} ${value}`).join("; ");
execFileSync(process.execPath, [require.resolve("typescript/bin/tsc"), "--noEmit", "--strict", "--skipLibCheck",
  "--jsx", "react-jsx", "--moduleResolution", "bundler", "--module", "esnext", "--target", "es2022",
  "--lib", "ES2022,DOM,DOM.Iterable", "--esModuleInterop", "scripts/fixtures/csp.tsx"], { stdio: "inherit" });
const fixture = await build({ entryPoints: ["scripts/fixtures/csp.tsx"], bundle: true, write: false,
  format: "esm", jsx: "automatic", define: { "process.env.NODE_ENV": '"production"' } });
const fixtureCode = fixture.outputFiles[0].text;
const css = await readWorkspaceStyles();
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
function fixturePlugin(mode) {
  const install = server => { server.middlewares.use(async (request, response, next) => {
    const path = request.url?.split("?")[0];
    if (!["/__csp-fixture.html", "/__csp.js", "/__csp.css"].includes(path)) return next();
    try {
      const policy = config.app.security[mode === "production" ? "csp" : "devCsp"];
      // Match Tauri's appended production script hash without weakening the policy.
      const applied = mode === "production" ? { ...policy, "script-src": `${policy["script-src"]} 'sha256-${createHash("sha256").update(fixtureCode).digest("base64")}'` } : policy;
      response.setHeader("Content-Security-Policy", header(applied));
      if (path === "/__csp.js") { response.setHeader("Content-Type", "text/javascript"); return response.end(fixtureCode); }
      if (path === "/__csp.css") { response.setHeader("Content-Type", "text/css"); return response.end(css); }
      let html = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/__csp.css"></head><body><div id="root"></div><script type="module" src="'
        + (mode === "production" ? "/__csp.js" : "/scripts/fixtures/csp.tsx") + '"></script></body></html>';
      if (mode === "development") html = await server.transformIndexHtml(path, html);
      response.setHeader("Content-Type", "text/html; charset=utf-8"); response.end(html);
    } catch (error) { next(error); }
  }); };
  // Real loopback responses preserve the browser's address-space classification
  // for HMR. No browser security flags or local-network permission overrides.
  return { name: "csp-test-fixture", configureServer: install, configurePreviewServer: install };
}
let browser, development, production;
try {
  // Own local test servers only; never attach to an existing app or user browser.
  development = await createServer({ plugins: [fixturePlugin("development")] });
  await development.listen();
  production = await preview({ plugins: [fixturePlugin("production")], preview: { port: 4173, strictPort: true } });
  browser = await chromium.launch({ headless: true, channel: process.env.THOUGHTRAIL_BROWSER_CHANNEL || "msedge" });
  for (const mode of ["production", "development"]) {
    const origin = mode === "production" ? "http://127.0.0.1:4173" : "http://127.0.0.1:1420";
    const policy = config.app.security[mode === "production" ? "csp" : "devCsp"];
    const context = await browser.newContext({ locale: "zh-CN", viewport: { width: 1410, height: 896 } });
    const unexpectedRequests = [], errors = [], ipcCommands = [], diagnostics = [];
    await context.addInitScript(() => {
      window.cspViolations = [];
      document.addEventListener("securitypolicyviolation", e => {
        window.cspViolations.push({ directive: e.effectiveDirective, blocked: e.blockedURI });
      });
    });
    await context.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin === "http://ipc.localhost") {
        ipcCommands.push(url.pathname);
        return route.fulfill({ contentType: "application/octet-stream", body: png,
          headers: { "Access-Control-Allow-Origin": origin } });
      }
      if (url.origin !== origin) {
        unexpectedRequests.push(url.href);
        return route.abort(); // No actual cloud, Ollama or other external traffic.
      }
      return route.continue();
    });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => diagnostics.push(message.text()));
    // Load the real Vite entry (built dist in production), not only a component fixture.
    const response = await page.goto(origin);
    assert.equal(response.headers()["content-security-policy"], header(policy), `${mode} server must enforce configured CSP`);
    await page.locator(".cm-editor").first().waitFor();
    await page.getByRole("button", { name: "一图流", exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll(".cm-editor").length > 1);
    assert.equal(await page.locator(".cm-editor").first().evaluate(el => getComputedStyle(el).position), "relative");
    assert.deepEqual(await page.evaluate(() => window.cspViolations), [], `${mode} real application resources`);
    assert.deepEqual(errors, []);

    await page.goto(`${origin}/__csp-fixture.html`);
    await page.locator(".tr-image-preview img").waitFor();
    await page.waitForFunction(() => document.querySelector(".tr-image-preview img")?.naturalWidth === 1);
    assert((await page.locator(".tr-image-preview img").getAttribute("src")).startsWith("blob:"));
    assert(ipcCommands.includes("/read_image_asset"), "reuse real image service and raw IPC-to-Blob path");
    await page.locator(".cm-content").click();
    await page.keyboard.press("Control+End"); await page.keyboard.insertText(" 可编辑");
    assert((await page.locator(".cm-content").innerText()).endsWith("可编辑"));
    await page.keyboard.press("Control+h");
    await page.locator(".floating-search-panel input[name='replace']").waitFor();
    assert(await page.locator(".floating-search-panel").evaluate(el => getComputedStyle(el).position === "fixed"));
    await page.keyboard.press("Escape");
    if (mode === "development") {
      const path = "/scripts/fixtures/csp.tsx";
      const module = await development.moduleGraph.getModuleByUrl(path);
      assert(module, "fixture module loaded by Vite");
      development.moduleGraph.invalidateModule(module);
      development.ws.send({ type: "update", updates: [{ type: "js-update", path, acceptedPath: path, timestamp: Date.now() }] });
      await page.waitForFunction(() => window.cspHotUpdates > 0, null, { timeout: 10000 }).catch(async error => {
        throw new Error(JSON.stringify({ errors, diagnostics, violations: await page.evaluate(() => window.cspViolations) }), { cause: error });
      });
    }
    assert.deepEqual(await page.evaluate(() => window.cspViolations), [], `${mode} editor/image/search/HMR must not violate CSP`);
    assert.deepEqual(errors, []);

    await page.getByRole("button", { name: "执行 CSP 负向检查" }).click();
    await page.waitForFunction(() => window.cspProbeResult);
    assert.deepEqual(await page.evaluate(() => window.cspProbeResult), { evalBlocked: true, ipc: png.length });
    await page.evaluate(async () => {
      const inline = document.createElement("script");
      inline.textContent = "window.cspInlineRan = true"; document.head.append(inline);
      const remote = document.createElement("script"); remote.src = "https://csp-denied.invalid/test.js"; document.head.append(remote);
      const img = new Image(); img.src = "https://csp-denied.invalid/test.png"; document.body.append(img);
      const data = new Image(); data.src = "data:image/png;base64,AA=="; document.body.append(data);
      const asset = new Image(); asset.src = "http://asset.localhost/private.png"; document.body.append(asset);
      const frame = document.createElement("iframe"); frame.src = location.origin; document.body.append(frame);
      const base = document.createElement("base"); base.href = "https://csp-denied.invalid/"; document.head.append(base);
      const form = document.createElement("form"); form.action = "https://csp-denied.invalid/submit"; document.body.append(form); form.submit();
      try { new Worker(URL.createObjectURL(new Blob(["self.postMessage(1)"], { type: "text/javascript" }))); } catch { /* expected */ }
      await Promise.all(["https://api.openai.com/v1/models", "http://127.0.0.1:11434/api/tags", `${location.origin}/denied-fetch`]
        .map(url => fetch(url).catch(() => null)));
    });
    await page.waitForFunction(() => ["script-src-elem", "script-src", "img-src", "frame-src", "base-uri", "form-action", "worker-src", "connect-src"]
      .every(d => window.cspViolations.some(v => v.directive === d)));
    const violations = await page.evaluate(() => window.cspViolations);
    assert.equal(await page.evaluate(() => !!window.cspInlineRan), mode === "development", "inline scripts allowed only for local React refresh development");
    for (const blocked of ["https://api.openai.com/v1/models", "http://127.0.0.1:11434/api/tags"]) {
      assert(violations.some(v => v.directive === "connect-src" && v.blocked.startsWith(new URL(blocked).origin)));
    }
    assert.deepEqual(unexpectedRequests, [], "CSP must block before any external request reaches the network");
    console.log(`${mode}: real entry + virtual editors, raw IPC/Blob image, editing/search${mode === "development" ? ", HMR module update" : ""}; ${violations.length} expected CSP denials passed`);
    await context.close();
  }
} finally {
  await browser?.close();
  if (production) await new Promise((resolve, reject) => production.httpServer.close(error => error ? reject(error) : resolve()));
  await development?.close();
}
