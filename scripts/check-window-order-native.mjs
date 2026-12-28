// Window restore regression on the isolated developer build. Run through scripts/check-window-order-native.ps1,
// which verifies the build, prepares a QA copy and swaps in an empty developer restore journal.
// Opens three windows, gives them focus in a set order, closes all windows at once, restarts without
// arguments and checks they come back stacked by last use; then once more with one window minimized,
// which must come back minimized at the bottom. Whether the last used window also takes the foreground
// is left to a manual launch: Windows keeps an app started by a background process out of the foreground.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";

const [executable, vault, journalPath, evidencePath] = process.argv.slice(2);
assert.ok(executable && vault && journalPath && evidencePath, "Use scripts/check-window-order-native.ps1");
const { chromium } = await desktopPlaywright();
const helper = fileURLToPath(new URL("./native-windows.ps1", import.meta.url));
const native = args => execFileSync("pwsh", ["-NoProfile", "-File", helper, ...args], { encoding: "utf8" }).trim();
const stack = pid => JSON.parse(native(["-ProcessId", String(pid), "-Stack"]) || "[]");
const name = row => row.title.split(" · ")[0];
const brief = rows => rows.map(row => `${name(row)}${row.minimized ? "（最小化）" : ""}${row.foreground ? "（前台）" : row.active ? "（激活）" : ""}`);
const normal = value => path.resolve(value.replace(/^\\\\\?\\/, "")).toLowerCase();
const journal = () => JSON.parse(readFileSync(journalPath, "utf8"));
const evidence = [];
const note = (step, data) => { evidence.push({ step, at: new Date().toISOString(), ...data }); console.log(step, JSON.stringify(data)); };

async function waitFor(predicate, timeout = 30000, step = 100) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const value = await predicate(); if (value) return value; await delay(step); }
  throw new Error("timeout");
}
function launch(args) {
  const child = spawn(executable, args, { stdio: "ignore", detached: true, windowsHide: true,
    env: { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-address=127.0.0.1 --remote-debugging-port=9326" } });
  child.unref();
  return child.pid;
}
const connect = () => waitFor(() => chromium.connectOverCDP("http://127.0.0.1:9326").catch(() => null), 60000, 500);
const pages = browser => browser.contexts().flatMap(c => c.pages()).filter(p => p.url().startsWith("http://tauri.localhost"));
const call = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
const editorReady = page => page.evaluate(() => Boolean(document.querySelector(".cm-content"))).catch(() => false);
async function exited(pid, timeout = 40000) {
  await waitFor(() => { try { process.kill(pid, 0); return false; } catch { return true; } }, timeout, 250);
}
// Every restored window must belong to the QA copy, never to another library of the developer build.
async function checkLibrary(browser) {
  for (const page of pages(browser)) {
    const context = await call(page, "get_window_library_context");
    assert.equal(normal(context.libraryPath), normal(vault), "a window uses another library");
  }
}
// Posts WM_CLOSE to every window back to back, as the taskbar's "Close all windows" does.
async function closeAll(step, pid, browser) {
  const rows = stack(pid);
  await browser.close().catch(() => undefined);
  const posted = Number(native(["-ProcessId", String(pid), "-Close", rows.map(row => row.hwnd).join(",")]));
  await waitFor(() => stack(pid).length === 0, 10000, 50).catch(() => assert.fail(`${step}: windows still open 10 s after closing all`));
  const closedMs = Date.now() - posted;
  await exited(pid);
  note(step, { closed: brief(rows), closedMs });
}
async function restart(step) {
  const started = Date.now();
  const pid = launch([]);
  const shown = await waitFor(() => { const rows = stack(pid); return rows.length === 3 ? rows : null; }, 30000, 50);
  const shownMs = Date.now() - started;
  await delay(2500); // a window restored minimized minimizes once its content has painted
  const browser = await connect();
  await checkLibrary(browser);
  const settled = stack(pid);
  note(step, { shownMs, firstSeen: brief(shown), settled: brief(settled) });
  return { pid, browser, settled };
}
async function switchTo(pid, title) {
  native(["-Switch", String(stack(pid).find(row => name(row) === title).hwnd)]);
  await delay(900);
}

// Phase A: an explicit launch of the QA copy, then two more windows on documents with distinct titles.
let pid = launch(["--library-path", vault, "--mode=single", "--sidebar=show"]);
let browser = await connect();
const main = await waitFor(() => pages(browser).find(p => p.url() === "http://tauri.localhost/"), 60000);
await waitFor(() => editorReady(main), 60000);
const runtime = (await call(main, "diagnostics_index")).currentSession;
assert.equal(runtime.appIdentifier, "com.thoughtrail.development");
assert.equal(runtime.processId, pid, "the launch was handed to another running instance");
await checkLibrary(browser);
await delay(1000);
const titles = [name(await waitFor(() => stack(pid)[0]))];
const candidates = (await call(main, "list_documents"))
  .filter(doc => doc.title?.trim() && doc.draftVisible !== false)
  .filter((doc, index, all) => all.findIndex(other => other.title === doc.title) === index);
for (const [index, x] of [260, 420].entries()) {
  const doc = candidates.find(candidate => !titles.includes(candidate.title));
  assert.ok(doc, "the QA copy needs three documents with distinct titles");
  const before = new Set(pages(browser)), handles = new Set(stack(pid).map(row => row.hwnd));
  await call(main, "open_workspace_window", { input: { windowId: crypto.randomUUID(), initialDocumentId: doc.id, newDocument: false,
    width: 900, height: 640, x, y: 120 + index * 80 } });
  const page = await waitFor(() => pages(browser).find(p => !before.has(p)));
  await waitFor(() => editorReady(page));
  await delay(800);
  titles.push(name(await waitFor(() => stack(pid).find(row => !handles.has(row.hwnd)))));
}
assert.equal(new Set(titles).size, 3, `three distinct window titles: ${titles.join(", ")}`);
// Focus order differs from creation order: the last created first, then the explicit one, then the middle.
const [first, middle, last] = titles;
for (const title of [last, first, middle]) await switchTo(pid, title);
await delay(3500); // the focus order reaches the journal after a short debounce
const focusBefore = journal().focus;
note("A 三扇窗口切过焦点", { order: brief(stack(pid)), focusBefore });
await closeAll("A 关闭所有窗口", pid, browser);
const afterA = journal();
assert.equal(Object.keys(afterA.windows).length, 3, "all three windows recorded for restore");
assert.deepEqual(afterA.focus, focusBefore, "closing all windows kept the focus order");

// Phase B: an ordinary launch restores them by last use, the last used on top.
let settled;
({ pid, browser, settled } = await restart("B 普通启动后的叠放（上→下）"));
assert.deepEqual(settled.map(name), [middle, first, last], "stacked by last use");

// Phase C: minimize the middle window and use the bottom one last; the minimized one comes back
// minimized at the bottom and the rest keep their order.
native(["-Minimize", String(settled.find(row => name(row) === first).hwnd)]);
await delay(900);
await switchTo(pid, last);
await delay(3500);
const focusC = journal().focus;
note("C 最小化一扇、再用最底下那扇", { order: brief(stack(pid)), focus: focusC });
await closeAll("C 关闭所有窗口", pid, browser);
assert.deepEqual(journal().focus, focusC, "closing all windows kept the focus order");
({ pid, browser, settled } = await restart("C 普通启动后的叠放（上→下）"));
assert.deepEqual(settled.map(name), [last, middle, first], "stacked by last use with the minimized one lowest");
assert.deepEqual(settled.map(row => row.minimized), [false, false, true], "only the minimized window came back minimized");
await closeAll("C 收尾关闭", pid, browser);
writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
console.log("通过：重启后窗口按上次使用先后叠放，最小化的回到最底下并保持最小化，关闭所有窗口不打乱焦点次序。");
