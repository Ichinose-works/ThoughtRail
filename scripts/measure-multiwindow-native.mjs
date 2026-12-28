// Multi-window cost probe. Run through scripts/measure-multiwindow-native.ps1, which
// prepares a QA copy and starts the verified isolated build with CDP on port 9326.
// Reports idle IPC per window, native event-loop round trips, and new/close timings at 1, 4 and 8 windows.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
const [label, expectedVault, output, counting = 'count'] = process.argv.slice(2);
assert.ok(label && expectedVault && output, 'Use scripts/measure-multiwindow-native.ps1');
const helper = fileURLToPath(new URL('./native-windows.ps1', import.meta.url));
const ps = args => execFileSync('pwsh', ['-NoProfile', '-File', helper, ...args], { encoding: 'utf8' }).trim();
const normal = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();

let browser;
for (let attempt = 0; attempt < 60 && !browser; attempt++) {
  browser = await chromium.connectOverCDP('http://127.0.0.1:9326').catch(() => null);
  if (!browser) await delay(500);
}
assert.ok(browser, 'CDP not reachable');
const pages = () => browser.contexts().flatMap(c => c.pages()).filter(p => p.url().startsWith('http://tauri.localhost'));
const call = (page, command, args = {}) => page.evaluate(({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args });
async function waitFor(predicate, timeout = 30000, step = 50) {
  const start = Date.now();
  while (Date.now() - start < timeout) { const value = await predicate(); if (value) return value; await delay(step); }
  throw new Error('timeout');
}
const editorReady = page => page.evaluate(() => Boolean(document.querySelector('.cm-content'))).catch(() => false);
const main = await waitFor(() => pages().find(p => p.url() === 'http://tauri.localhost/'));
await waitFor(() => editorReady(main), 60000);
const runtime = (await call(main, 'diagnostics_index')).currentSession;
assert.equal(runtime.appIdentifier, 'com.thoughtrail.development');
const context = await call(main, 'get_window_library_context');
assert.equal(normal(context.libraryPath), normal(expectedVault), 'The running window uses another library');
console.log(`[${label}] process ${runtime.processId}, library ${context.libraryPath}`);

// Counting uses the CDP network domain, which adds its own overhead; compare counted runs with counted runs.
const counters = new Map();
function instrument(page) {
  if (counters.has(page)) return;
  const counts = {};
  counters.set(page, counts);
  if (counting !== 'count') return;
  page.on('request', request => {
    const url = request.url();
    if (!url.startsWith('http://ipc.localhost/')) return;
    const command = decodeURIComponent(new URL(url).pathname.slice(1));
    counts[command] = (counts[command] ?? 0) + 1;
  });
}
const resetCounts = page => { const c = counters.get(page); for (const k of Object.keys(c)) delete c[k]; };
const quantile = (values, q) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

async function nativeLoopLatency(samples = 40) {
  // Window getters run on the native event loop, where every window's work queues.
  const times = await main.evaluate(async samples => {
    const out = [];
    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      await window.__TAURI_INTERNALS__.invoke('plugin:window|is_maximized', { label: 'main' });
      out.push(performance.now() - start);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return out;
  }, samples);
  return { median: quantile(times, 0.5), p95: quantile(times, 0.95), max: Math.max(...times) };
}

const handles = () => new Set(ps(['-ProcessId', String(runtime.processId)]).split(',').filter(Boolean));
async function openWindow() {
  const before = new Set(pages()), hwndBefore = handles();
  const start = Date.now();
  await main.evaluate(() => window.__TAURI_INTERNALS__.invoke('open_workspace_window', { input: {
    windowId: crypto.randomUUID(), initialDocumentId: null, newDocument: true, width: 900, height: 700, x: null, y: null } }));
  const invoked = Date.now() - start;
  const page = await waitFor(() => pages().find(p => !before.has(p)));
  await waitFor(() => editorReady(page), 60000);
  const ready = Date.now() - start;
  instrument(page);
  const hwnd = await waitFor(() => [...handles()].find(h => !hwndBefore.has(h)), 10000, 100);
  return { page, invoked, ready, hwnd };
}
async function closeWindow({ page, hwnd }) {
  const closed = new Promise(resolve => page.once('close', resolve));
  const start = Number(ps(['-Close', hwnd])); // a real WM_CLOSE, as from the title bar
  await Promise.race([closed, delay(60000).then(() => { throw new Error('close timeout'); })]);
  return Date.now() - start;
}

const result = { label, processId: runtime.processId, counting, startedAt: new Date().toISOString(), steps: [] };
instrument(main);
const extra = [];
for (const target of [1, 4, 8]) {
  while (1 + extra.length < target) extra.push(await openWindow());
  await delay(4000);
  const all = [main, ...extra.map(w => w.page)];
  all.forEach(resetCounts);
  const idleSeconds = 10;
  await delay(idleSeconds * 1000);
  const counts = all.map(page => ({ ...counters.get(page) }));
  const perWindow = counts.map(c => Object.values(c).reduce((a, b) => a + b, 0) / idleSeconds);
  const byCommand = {};
  for (const c of counts) for (const [k, v] of Object.entries(c)) byCommand[k] = (byCommand[k] ?? 0) + v;
  const latency = await nativeLoopLatency();
  const opened = await openWindow();
  const closeMs = await closeWindow(opened);
  const step = { windows: target, idleIpcPerSecondTotal: perWindow.reduce((a, b) => a + b, 0), idleIpcPerSecondPerWindow: perWindow,
    idleCommands: Object.fromEntries(Object.entries(byCommand).sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, v / idleSeconds])),
    nativeLoopRoundTripMs: latency, newWindow: { invokeMs: opened.invoked, editorReadyMs: opened.ready }, closeWindowMs: closeMs };
  result.steps.push(step);
  console.log(`[${label}] ${target} windows: idle IPC ${counting === 'count' ? step.idleIpcPerSecondTotal.toFixed(1) + '/s' : 'not counted'}, ` +
    `native loop median ${latency.median.toFixed(1)} ms p95 ${latency.p95.toFixed(1)} ms, new window ${opened.ready} ms, close ${closeMs} ms`);
}
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, JSON.stringify(result, null, 2) + '\n');
await call(main, 'close_all_windows').catch(() => {});
await browser.close().catch(() => {});
