// Read just the author's relevant preferences using Chromium's own storage reader.
// The live profile is never opened by a second browser. Only its local-storage files
// are snapshotted, temporarily; cookies, credentials, and vault databases stay outside.
import { desktopPlaywright } from "./desktop-playwright.mjs";
import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const local = process.env.LOCALAPPDATA;
const source = path.join(local, "com.thoughtrail.desktop", "EBWebView", "Default", "Local Storage", "leveldb");
const dest = fileURLToPath(new URL("../../.local/manual-acceptance/author-preferences.json", import.meta.url));

async function fileStamp() {
  const names = (await readdir(source)).filter(name => /^(CURRENT|MANIFEST-\d+|\d+\.(log|ldb|sst))$/.test(name)).sort();
  if (!names.includes("CURRENT")) throw new Error("当前配置的存储元数据不完整");
  return Promise.all(names.map(async name => {
    const info = await stat(path.join(source, name));
    return [name, info.size, info.mtimeMs];
  }));
}

// This function runs at ThoughtRail's origin in the temporary browser.
function preferences() {
  const read = (...keys) => {
    for (const key of keys) {
      const raw = localStorage.getItem(key);
      if (raw) return JSON.parse(raw);
    }
    return null;
  };
  const select = (value, fields) => Object.fromEntries(fields.filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]]));
  const result = {};
  const ai = read(...[8,7,6].map(v => "thoughtrail.ai.settings.v" + v), ...[5,4,3,2,1].map(v => "thoughtrail.ollama.settings.v" + v));
  if (ai) {
    result.ai = select(ai, ["baseUrl","titleProvider","titleModel","polishProvider","polishModel","organizationProvider","organizationModel","embeddingModel","semanticSearchEnabled","polishStrength"]);
    if (ai.model && !result.ai.titleModel) result.ai.titleModel = ai.model;
    if (result.ai.baseUrl) {
      const address = new URL(result.ai.baseUrl);
      if (!["http:","https:"].includes(address.protocol) || address.username || address.password || address.search || address.hash) delete result.ai.baseUrl;
    }
    for (const key of ["titleControls","polishControls","organizationControls"]) {
      if (ai[key]) result.ai[key] = select(ai[key], ["reasoningEffort","outputVerbosity"]);
    }
  }
  const display = read("thoughtrail.editor-display.v2","thoughtrail.editor-display.v1");
  if (display) result.display = select(display, ["quickIdeaMode","quickIdeaTitleVisible","quickIdeaTopDividerVisible","collapseOnLocate","newWindowSidebarHidden","createOutsideResolved","autoDraftTitles","showDraftTitles","multiTabEnabled","autoDiscardClearedDrafts","temporaryDraftIndicator","sidebarSingleClickOpens","showAiTitleOrigin","alwaysShowDocumentPath","highlightMatchingSelection","autoCompletion","convertMarkdownExtensions","wordCountVisible","flowOverviewMode","fontScale","lineHeightScale","letterSpacing","fontFamily","customFontName","titleFontFamily","titleCustomFontName","titleFontSize","titleDividerVisible","quickToolbarHidden"]);
  const theme = read("thoughtrail.theme.v1");
  if (theme) result.theme = select(theme, ["accentColor","sidebarBackground","editorBackground","bodyColor","selectionBackground"]);
  const shortcuts = read("thoughtrail.shortcuts.v1");
  if (shortcuts) result.shortcuts = Object.fromEntries(Object.entries(shortcuts).filter(([key, value]) => key !== "linePrefixes" && typeof value === "string"));
  return result;
}

async function run() {
  if (!existsSync(source)) { console.log("未找到已保存的正式版偏好，沿用人工验收配置。"); return; }
  const list = await fileStamp();
  const stamp = JSON.stringify(list);
  if (existsSync(dest)) {
    const current = JSON.parse(await readFile(dest,"utf8"));
    if (current.sourceStamp === stamp && current.version === 1) return;
  }
  const {chromium} = await desktopPlaywright();
  const tempRoot = await realpath(os.tmpdir());
  const stage = await mkdtemp(path.join(tempRoot,"thoughtrail-pref-"));
  let browser;
  try {
    const db = path.join(stage, "Default", "Local Storage", "leveldb");
    await mkdir(db,{recursive:true});
    for (const [name] of list) await copyFile(path.join(source,name),path.join(db,name));
    if (JSON.stringify(await fileStamp()) !== stamp) throw new Error("偏好正在写入，稍后重试");
    browser = await chromium.launchPersistentContext(stage, {channel:"msedge",headless:true,serviceWorkers:"block",args:["--disable-background-networking","--disable-sync","--disable-extensions"]});
    await browser.route("**/*", route => route.request().url() === "http://tauri.localhost/" ? route.fulfill({contentType:"text/html",body:"<!doctype html><title>ThoughtRail</title>"}) : route.abort());
    const page = browser.pages()[0] || await browser.newPage();
    await page.goto("http://tauri.localhost/");
    const values = await page.evaluate(preferences);
    await browser.close();
    browser = null;
    if (!Object.keys(values).length) { console.log("正式版尚无可同步的已保存偏好，保留现有验收设置。"); return; }
    await mkdir(path.dirname(dest),{recursive:true});
    const pending = dest + "." + randomUUID() + ".tmp";
    try {
      await writeFile(pending, JSON.stringify({version:1,sourceStamp:stamp,values}),{flag:"wx"});
      await rename(pending,dest);
    } finally { await rm(pending,{force:true}); }
    console.log("人工验收偏好已更新：" + Object.keys(values).join("、"));
  } finally {
    if (browser) await browser.close().catch(() => {});
    const resolved = await realpath(stage);
    if (path.dirname(resolved) === tempRoot && path.basename(resolved).startsWith("thoughtrail-pref-")) {
      await rm(resolved,{recursive:true,force:true,maxRetries:5,retryDelay:150});
    }
  }
}
run().catch(error => { console.error("未更新人工验收偏好。"+error.message); process.exitCode=1; });
