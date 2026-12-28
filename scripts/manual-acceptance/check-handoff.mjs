// Read back what the author actually sees. Exiting disconnects the inspector;
// the native window, caret and test data belong to the author from here on.
import assert from "node:assert/strict";
import { readFile, writeFile, realpath } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { desktopPlaywright } from "./desktop-playwright.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const fixture = path.join(root, ".local/manual-acceptance");
const readJson = async file => JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
const normal = value => path.resolve(value.replace(/^\\\\\?\\/, "")).toLowerCase();

async function checkBatchControls(page, sample) {
  const choices = await page.evaluate(key => JSON.parse(localStorage.getItem(key) || "{}"),
    "thoughtrail.acceptance.switches." + sample.vaultId + "." + sample.batch);
  const settings = page.getByRole("dialog", { name: "设置", exact: true });
  const visit = async (category, read) => {
    await page.locator("button.settings-action").click({timeout: 2000});
    try {
      await settings.getByRole("button", {name: category}).click({timeout: 2000});
      return await read();
    } finally {
      await settings.getByRole("button", {name: "关闭设置", exact: true}).click({timeout: 2000});
    }
  };
  if (["M30", "M31", "M32", "M33", "M34", "M35", "M36", "M37"].includes(sample.batch)) {
    return visit(/^其他偏好/, async () => {
      const multiTabEnabled = await settings.locator('[aria-labelledby="window-preferences-title"] button').getAttribute("aria-pressed") === "true";
      const sidebarSingleClickOpens = await settings.getByRole("button", {name:"单击侧栏文档立即打开"}).getAttribute("aria-pressed") === "true";
      assert.equal(multiTabEnabled, choices.multiTabEnabled ?? true);
      assert.equal(sidebarSingleClickOpens, choices.sidebarSingleClickOpens ?? true);
      const controls = {multiTabEnabled, sidebarSingleClickOpens};
      const presets = {
        M32: [["showDraftTitles","用拟定标题显示文档名"], ["temporaryDraftIndicator","显示临时文档提示"]],
        M35: [["showDraftTitles","用拟定标题显示文档名"]],
        // M36 starts with proposed titles hidden, so the run's result offers to show them.
        M36: [["showDraftTitles","用拟定标题显示文档名",false]]
      }[sample.batch] ?? [];
      for (const [key, name, preset = true] of presets) {
        controls[key] = await settings.getByRole("button", {name, exact:true}).getAttribute("aria-pressed") === "true";
        assert.equal(controls[key], choices[key] ?? preset, name + "与本批选择不符");
      }
      return controls;
    });
  }
  const showDraftTitles = await visit(/^其他偏好/, async () => {
    const toggle = settings.getByRole("button", {name: "用拟定标题显示文档名", exact: true});
    await toggle.waitFor({timeout: 2000});
    return await toggle.getAttribute("aria-pressed") === "true";
  });
  const toolbar = await visit(/^编辑与显示/, async () => {
    const items = settings.getByRole("group", {name: "快速记录工具栏项目"});
    return {
      historyHidden: !await items.getByRole("checkbox", {name: "历史", exact: true}).isChecked({timeout: 2000}),
      navigationHidden: !await items.getByRole("checkbox", {name: "返回与前进", exact: true}).isChecked({timeout: 2000})
    };
  });
  assert.equal(showDraftTitles, choices.showDraftTitles ?? true, "拟题显示与本库选择不符");
  assert.equal(toolbar.historyHidden, choices["hide.history"] ?? true, "历史的快速工具栏状态与本库选择不符");
  assert.equal(toolbar.navigationHidden, choices["hide.navigation"] ?? true, "导航的快速工具栏状态与本库选择不符");
  return {showDraftTitles, ...toolbar};
}

async function check() {
  const { chromium } = await desktopPlaywright();
  const build = await readJson(path.join(root, "src-tauri/target/dev-build.json"));
  assert.equal(build.identifier, "com.thoughtrail.development");
  const vault = path.join(fixture, "ThoughtRail 人工验收.idea-vault");
  const manifest = await readJson(path.join(vault,"manifest.json"));

  const expectedPath = normal(await realpath(vault));
  const deadline = Date.now() + 60000;
  let browser, last = "尚无开发窗口";
  while (Date.now() < deadline) {
    if (!browser) browser = await chromium.connectOverCDP("http://127.0.0.1:9326",{timeout:650}).catch(() => null);
    const pages = browser?.contexts().flatMap(context => context.pages()) || [];
    for (const page of pages) {
      if (!page.url().startsWith("http://tauri.localhost/")) continue;
      try {
        const actual = await page.evaluate(async () => {
          const call = (command,args) => window.__TAURI_INTERNALS__.invoke(command,args);
          const scope = await call("get_window_library_context");
          const {currentSession} = await call("diagnostics_index");
          const sample = await call("manual_acceptance_status");
          const entry = [...document.scripts].map(s => s.src.split("/").at(-1)).find(name => /^index-.+\.js$/.test(name));
          const label = window.__TAURI_INTERNALS__.metadata.currentWindow.label;
          const minimized = await call("plugin:window|is_minimized", {label});
          return {scope, identifier:currentSession.appIdentifier, pid:currentSession.processId, sample, entry,
            visible: document.visibilityState === "visible" && !minimized};
        });
        assert.equal(actual.identifier, build.identifier);
        assert.equal(actual.scope.libraryId, manifest.vaultId);
        assert.equal(normal(actual.scope.libraryPath), expectedPath);
        assert.equal(actual.sample.vaultId, manifest.vaultId);
        assert.equal(actual.sample.authorLibrary, true);
        assert.equal(actual.sample.pendingUpgrade, false);
        assert.equal(actual.entry, build.frontendEntry);
        if (!actual.visible) { last = "开发版窗口尚未显示，或仍处于最小化"; continue; }
        const title = actual.sample.batch + " 本轮验收";
        const corner = page.locator(".app-shell > .manual-acceptance-corner");
        const acceptance = corner.getByRole("button", {name:"开发验收", exact:true});
        const editor = page.locator(`[data-editor-document-id="${actual.sample.homeId}"] .cm-content`);
        if (!await page.getByRole("heading",{name:title,level:1,exact:true}).isVisible() ||
            !await editor.isVisible() ||
            !await acceptance.isVisible()) {
          last = "已打开正确的库，尚未看到本批标题、对应的正文编辑器与验收入口"; continue;
        }
        if (await acceptance.getAttribute("aria-expanded") === "true") await acceptance.click();
        const acceptanceEntry = await acceptance.evaluate(button => {
          const shell = button.closest(".app-shell");
          const root = shell.getBoundingClientRect();
          const corner = button.parentElement.getBoundingClientRect();
          const workspace = shell.querySelector(":scope > .workspace").getBoundingClientRect();
          const at = document.elementFromPoint(corner.x + corner.width / 2, corner.y + corner.height / 2);
          return {width:corner.width, height:corner.height, right:root.right-corner.right, top:corner.top-root.top,
            fullHeight:Math.abs(workspace.height-root.height) < 1, clickable:button.contains(at)};
        });
        assert(acceptanceEntry.width <= 36 && acceptanceEntry.height <= 36 && acceptanceEntry.right <= 136 &&
          acceptanceEntry.top >= 0 && acceptanceEntry.top < 180 && acceptanceEntry.fullHeight && acceptanceEntry.clickable,
          "右上验收入口应可直接点击，编辑区应使用整个窗口高度");
        await acceptance.hover({timeout:2000});
        assert(await corner.locator(".manual-acceptance-label").isVisible(), "移入验收图标应显示名称");
        await acceptance.click({timeout:2000});
        const commands = corner.getByRole("group", {name:"开发验收操作"});
        try {
          const primary = commands.getByRole("button");
          assert.equal(await primary.count(), 1, "开发验收应只有一个常显命令");
          assert.equal(await primary.innerText(), "恢复所有样本");
          await commands.locator("summary").click({timeout:2000});
          assert(await commands.getByRole("button", {name:"模拟一次拟题", exact:true}).isVisible());
        } finally {
          await acceptance.click({timeout:2000});
        }
        const snapshot = await readJson(path.join(fixture,"author-preferences.json")).catch(() => null);
        const preferences = await page.evaluate(values => {
          const keys = {ai:"thoughtrail.ai.settings.v8", display:"thoughtrail.editor-display.v2", theme:"thoughtrail.theme.v1", shortcuts:"thoughtrail.shortcuts.v1"};
          return Object.fromEntries(Object.entries(values || {}).map(([group,expected]) => {
            const stored = JSON.parse(localStorage.getItem(keys[group]) || "{}");
            return [group,Object.entries(expected).every(([key,val]) => JSON.stringify(stored[key]) === JSON.stringify(val))];
          }));
        },snapshot?.values);
        const knownBatch = ["M29", "M30", "M31", "M32", "M33", "M34", "M35", "M36", "M37"].includes(actual.sample.batch);
        const batchControls = knownBatch ? await checkBatchControls(page, actual.sample) : {};
        const template = knownBatch ? (await readFile(new URL(`./${actual.sample.batch.toLowerCase()}.md`, import.meta.url), "utf8")).replaceAll("\r\n", "\n") : null;
        const homeMatchesTemplate = template !== null ? await page.evaluate(async ({id, template}) => {
          const saved = await window.__TAURI_INTERNALS__.invoke("get_active_document", {input: {id}});
          return saved.body === template;
        }, {id: actual.sample.homeId, template}) : null;
        assert(await editor.isVisible(), "检查设置后验收正文未回到前台");
        const windowLabel = await page.evaluate(async bindingGeneration => {
          const app = window.__TAURI_INTERNALS__;
          const {currentWindowId} = await app.invoke("workspace_overview");
          if (!currentWindowId) throw new Error("正等待本轮验收窗口完成注册");
          await app.invoke("workspace_action", {
            input: {action: "activate", windowId: currentWindowId}, bindingGeneration
          });
          return app.metadata.currentWindow.label;
        }, actual.scope.bindingGeneration);
        const result = {checkedAt:new Date().toISOString(),title,homeId:actual.sample.homeId,homeMatchesTemplate,windowLabel,pid:actual.pid,identifier:actual.identifier,vaultId:manifest.vaultId,sha256:build.sha256,frontendEntry:actual.entry,visible:actual.visible,batchControls,preferences,acceptanceCorner:true,acceptanceEntry};
        await writeFile(path.join(fixture,"handoff.json"),JSON.stringify(result,null,2)+"\n");
        console.log("已在日常开发版核见 "+title+" 与验收菜单。");
        if (homeMatchesTemplate === false) console.log("已保存的本批验收页与当前源码样本有差异，保留原文供核对。");
        return;
      } catch (error) { last=error.message; }
    }
    await delay(200);
  }
  throw new Error("未核实日常验收窗口："+last);
}
check().then(() => process.exit(0), error => { console.error(error.message); process.exit(1); });
