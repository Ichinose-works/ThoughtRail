// The Windows launcher builds the dedicated executable and supplies a new run directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, existsSync, openSync } from 'node:fs';
import { mkdir, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
if (process.argv[2] === '--check-module') process.exit(0);

const [run, localData, roamingData, mode] = process.argv.slice(2);
// Suites with a profile of their own can run beside the others.
const [suffix, name, directory] = { privacy: ['.privacy', '跨窗封存合成库', 'm29-private-native'],
  passages: ['.passages', '收段落合成库', 'passages-native'] }[mode] ?? ['', '搜索与改名合成库', 'reusable-tests'];
const identifier = 'com.thoughtrail.development.reusabletests' + suffix;
const root = fileURLToPath(new URL(`../.local/${directory}/`, import.meta.url));
const runs = path.join(root, 'runs');
const runIdPattern = /^\d{8}-\d{6}-[0-9a-f]{8}$/;
const normalize = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
assert.ok(run && localData && roamingData && ['manual', 'check', 'privacy', 'passages'].includes(mode), 'Use scripts/test-reusable-native.ps1');
assert.equal(normalize(path.dirname(run)), normalize(runs));
assert.match(path.basename(run), runIdPattern);
assert.equal(normalize(await realpath(run)), normalize(run), 'The evidence path is redirected');

const vault = path.join(run, name + '.idea-vault');
const journal = path.join(localData, identifier, 'window-session-v1.json');
const catalog = path.join(roamingData, identifier, 'libraries.json');
const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
const save = (file, value) => writeFile(path.join(run, file), JSON.stringify(value, null, 2) + '\n');
const build = await readJson(path.join(run, 'build.json'));
assert.equal(build.identifier, identifier);
assert.equal(normalize(build.executable), normalize(path.join(root, 'cargo-output/debug/thoughtrail.exe')));
assert.equal(normalize(await realpath(build.executable)), normalize(build.executable));
const hash = createHash('sha256');
for await (const chunk of createReadStream(build.executable)) hash.update(chunk);
assert.equal(hash.digest('hex'), build.sha256, 'The test executable does not match the build receipt');

const opening = '北侧雨棚调研';
const ending = '回声阈值为四十七分贝';
const localTerm = '四米灯带';
const absent = '此合成样本从未收录的字符串';
const folderName = '街区试点';
const long = {
  title: '夜间实测原稿',
  body: [
    opening + '，记录夜间测量的起点。',
    ...Array.from({ length: 110 }, (_, i) => `现场记录 ${i + 1}：合成数据用于检查阅读位置和搜索定位。`),
    ending + '。复测安排：周四傍晚。',
  ].join('\n'),
};
const purchase = { title: '试点采购清单', body: '联系维修组。雨棚先采购四米灯带；供应商要周五才能出报价。' };
const proposal = { title: '雨棚提案', body: '建议先用可拆支架验证排水，等测量完成再整理提案。' };
const fixture = { synthetic: true, identifier, vault };
const evidence = { build, runs: [], checks: {}, pageErrors: [] };
let active;
const invoke = (page, command, args = {}) => page.evaluate(
  ({ command, args }) => window.__TAURI_INTERNALS__.invoke(command, args), { command, args },
);

async function verifyPriorFixture(value) {
  const candidate = normalize(value);
  assert.equal(path.basename(candidate), (name + '.idea-vault').toLowerCase(), 'Unrecognized library in the test profile');
  const parent = path.dirname(candidate);
  assert.equal(normalize(path.dirname(parent)), normalize(runs), 'The test profile refers to a path outside the synthetic runs');
  assert.match(path.basename(parent), runIdPattern);
  if (existsSync(candidate)) {
    assert.equal(normalize(await realpath(candidate)), candidate, 'A recorded synthetic library is redirected');
    const previous = await readJson(path.join(parent, 'fixture.json'));
    assert.equal(previous.synthetic, true);
    assert.equal(previous.identifier, identifier);
    assert.equal(normalize(previous.vault), candidate);
  }
}

async function prepareProfile() {
  if (existsSync(catalog)) {
    assert.equal(normalize(await realpath(catalog)), normalize(catalog));
    const stored = await readJson(catalog);
    assert.equal(stored.catalogVersion, 1);
    for (const item of stored.libraries) await verifyPriorFixture(item.path);
  }
  if (existsSync(journal)) {
    assert.equal(normalize(await realpath(journal)), normalize(journal));
    const stored = await readJson(journal);
    assert.equal(stored.version, 1);
    for (const item of Object.values(stored.windows)) await verifyPriorFixture(item.libraryPath);
    await save('prior-test-window-session.json', stored);
    await unlink(journal);
  }
}

async function localhostPort() {
  const listener = createServer();
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  return port;
}

async function start(label, args) {
  const port = await localhostPort();
  const stdout = openSync(path.join(run, label + '.stdout.log'), 'wx');
  const stderr = openSync(path.join(run, label + '.stderr.log'), 'wx');
  try {
    const child = spawn(build.executable, args, {
      windowsHide: true,
      detached: mode === 'manual',
      stdio: ['ignore', stdout, stderr],
      env: {
        ...process.env,
        WEBVIEW2_USER_DATA_FOLDER: path.join(run, 'webview'),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
      },
    });
    active = { process: child, exited: new Promise(resolve => {
      child.once('error', error => resolve({ error }));
      child.once('exit', (code, signal) => resolve({ code, signal }));
    }) };
  } finally {
    closeSync(stdout);
    closeSync(stderr);
  }
  const endpoint = 'http://127.0.0.1:' + port;
  let browser;
  for (let attempt = 0; attempt < 40 && !browser; attempt++) {
    assert.ok(active.process.pid && active.process.exitCode === null, 'The test process exited during startup');
    try {
      browser = await chromium.connectOverCDP(endpoint, { timeout: 500 });
    } catch (error) {
      if (attempt === 39) throw error;
      await delay(250);
    }
  }
  let pages = [];
  for (let attempt = 0; attempt < 50; attempt++) {
    pages = browser.contexts().flatMap(context => context.pages());
    if (pages.some(page => page.url() === 'http://tauri.localhost/')) break;
    await delay(100);
  }
  if (mode !== 'privacy' || label !== 'reopen') assert.equal(pages.length, 1, 'Expected a single synthetic Tauri window');
  const page = pages.find(p => p.url() === 'http://tauri.localhost/');
  assert.equal(page.url(), 'http://tauri.localhost/');
  page.setDefaultTimeout(9000);
  page.on('pageerror', error => evidence.pageErrors.push(error.message));
  const { currentSession } = await invoke(page, 'diagnostics_index');
  assert.equal(currentSession.appIdentifier, identifier);
  assert.equal(currentSession.processId, active.process.pid);
  assert.equal(currentSession.build, 'development');
  evidence.runs.push({ label, port, session: currentSession });
  active.page = page;
  return page;
}

async function bind(page) {
  const manifest = await readJson(path.join(vault, 'manifest.json'));
  const record = evidence.runs.at(-1);
  record.library = await invoke(page, 'get_window_library_context');
  assert.equal(record.library.libraryId, manifest.vaultId);
  assert.equal(record.library.libraryName, name);
  assert.equal(normalize(record.library.libraryPath), normalize(vault));
  active.verified = true;
}

async function createFixture(page) {
  const startup = await invoke(page, 'get_library_startup_state');
  assert.equal(startup.source, 'explicitPath');
  assert.equal(normalize(startup.requestedPath), normalize(vault));
  assert.equal(startup.status, 'missing');
  await mkdir(vault);
  await invoke(page, 'create_library_in_window', { input: { path: vault, name } });
  await bind(page);
  const folder = await invoke(page, 'create_folder', { input: { name: folderName } });
  const scrollFolder = await invoke(page, 'create_folder', { input: { name: '侧栏滚动辅助样本' } });
  // Empty children ensure clearing a query must restore a real, nonzero tree scroll.
  for (let i = 1; i <= 38; i++) {
    const name = '合成空目录 ' + String(i).padStart(2, '0');
    await invoke(page, 'create_folder', { input: { name, parentId: scrollFolder.id } });
  }
  for (const [sample, folderId] of [[long, folder.id], [purchase, 'inbox'], [proposal, 'inbox']]) {
    const document = await invoke(page, 'create_document', { input: { body: sample.body, folderId } });
    sample.id = document.id;
    sample.folderId = folderId;
    await invoke(page, 'apply_manual_title', { input: { documentId: document.id, title: sample.title } });
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  return { folder, scrollFolder };
}

async function closeApp() {
  assert.ok(active?.verified, 'Only the verified test window can use the app close command');
  const { page, exited } = active;
  // The normal overall-close command flushes drafts, reading positions and the restoration journal.
  await invoke(page, 'close_all_windows').catch(error => {
    if (!page.isClosed()) throw error;
  });
  const state = await Promise.race([exited, delay(15000, null, { ref: false })]);
  assert.equal(state?.code, 0, 'The verified synthetic process did not close normally');
  active = undefined;
}

async function readBack(page, folder, expectedNames = {}) {
  const documents = await invoke(page, 'list_documents');
  assert.deepEqual(documents.map(document => document.id).sort(), [long.id, purchase.id, proposal.id].sort());
  for (const sample of [long, purchase, proposal]) {
    const stored = documents.find(document => document.id === sample.id);
    assert.equal(stored.title, expectedNames[sample.id] ?? sample.title);
    assert.equal(stored.folderId, sample.folderId);
    assert.equal(stored.body, sample.body);
  }
  const storedFolder = (await invoke(page, 'list_folders')).find(item => item.id === folder.id);
  assert.equal(storedFolder.name, expectedNames[folder.id] ?? folder.name);
}


function ui(page) {
  const button = name => page.getByRole('button', { name, exact: true });
  const tree = page.getByRole('region', { name: '想法库文件树' });
  const search = page.getByRole('textbox', { name: '搜索文档', exact: true });
  const field = page.getByRole('combobox', { name: '搜索字段' });
  const whole = page.getByRole('combobox', { name: '搜索范围' });
  const scope = page.locator('.sidebar-search-scope');
  const results = page.getByRole('region', { name: '全库搜索结果' });
  const folder = id => tree.locator(`[data-reorder-id="${id}"] .folder-row`).first();
  const row = sample => tree.locator(`[data-reorder-id="${sample.id}"] .document-row__main`);
  const result = sample => results.getByRole('button', { name: new RegExp(`^${sample.title} `) });
  const heading = sample => page.getByRole('heading', { name: sample.title, level: 1, exact: true });
  const body = sample => page.getByRole('textbox', { name: sample.title + ' 正文', exact: true });
  const enterFolder = async id => {
    const target = folder(id);
    if ((await target.getAttribute('aria-expanded')) === 'false') await target.click();
    assert.equal(await target.getAttribute('aria-expanded'), 'true');
  };
  const open = async (sample) => {
    await enterFolder(sample.folderId);
    await row(sample).click();
    await heading(sample).waitFor();
  };
  const searchBody = async () => {
    if (!(await search.isVisible())) await page.keyboard.press('Control+Shift+F');
    await field.selectOption('body');
  };
  return { button, tree, search, field, whole, scope, results, folder, row, result, heading, body, enterFolder, open, searchBody };
}

const singleView = 'main.single-view';
const screenshot = (page, name) => page.screenshot({ path: path.join(run, name + '.png') });
const settled = page => page.evaluate(() => new Promise(resolve => {
  requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}));
async function hitInViewport(page, term, sample, root = singleView) {
  const point = await page.waitForFunction(({ term, title, root }) => {
    const view = document.querySelector(root);
    const line = Array.from(view?.querySelectorAll('.cm-line') ?? []).find(el => el.textContent.includes(term));
    if (!line || getSelection()?.toString() !== term || document.activeElement?.getAttribute('aria-label') !== title + ' 正文') return false;
    const bounds = view.getBoundingClientRect();
    const bottom = Math.min(bounds.bottom, view.querySelector('.statusbar')?.getBoundingClientRect().top ?? bounds.bottom);
    const rect = line.getBoundingClientRect();
    if (rect.top < bounds.top || rect.bottom > bottom) return false;
    return { selection: getSelection().toString(), focus: document.activeElement.getAttribute('aria-label'),
      top: rect.top, bottom: rect.bottom, viewTop: bounds.top, viewBottom: bottom, scrollTop: view.scrollTop };
  }, { term, title: sample.title, root });
  return point.jsonValue();
}

async function readingPosition(page, position) {
  await page.waitForFunction(({ root, position }) => Math.abs(document.querySelector(root)?.scrollTop - position) < 12,
    { root: singleView, position });
  await settled(page);
  const actual = await page.locator(singleView).evaluate(el => el.scrollTop);
  assert.ok(Math.abs(actual - position) < 12, `Expected reading position ${position}, got ${actual}`);
  return actual;
}

async function leaveLongAtReadingPosition(page, controls) {
  await controls.open(long);
  await controls.body(long).press('Control+Home');
  await readingPosition(page, 0);
  const view = page.locator(singleView);
  const box = await view.boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6);
  await page.mouse.wheel(0, 445);
  await page.waitForFunction(root => document.querySelector(root)?.scrollTop > 350, singleView);
  await settled(page);
  return view.evaluate(el => el.scrollTop);
}

async function searchLong(page, controls) {
  const { body, button, heading, open, result, search, searchBody, whole } = controls;
  await open(long);
  await body(long).press('Control+Home');
  await readingPosition(page, 0);
  const view = page.locator(singleView);
  const max = await view.evaluate(el => el.scrollHeight - el.clientHeight);
  assert.ok(max > 900, 'The opening and ending cannot already fit in one viewport');
  await open(proposal);
  await searchBody();
  await whole.selectOption('library');
  await search.fill(ending);
  await result(long).click();
  const last = await hitInViewport(page, ending, long);
  await screenshot(page, 'long-ending-hit');
  await body(long).press('End');
  const marker = ' 合成续写检查。';
  const tail = view.locator('.cm-line').filter({ hasText: ending });
  await page.keyboard.insertText(marker);
  assert.match(await tail.innerText(), /合成续写检查。$/);
  await body(long).press('Control+z');
  assert.doesNotMatch(await tail.innerText(), /合成续写检查。/);
  await body(long).press('Control+End');
  await readingPosition(page, max);
  await search.fill('');
  await whole.selectOption('here');
  await search.press('Escape');
  await open(proposal);
  await searchBody();
  await whole.selectOption('library');
  await search.fill(opening);
  await result(long).click();
  const first = await hitInViewport(page, opening, long);
  await screenshot(page, 'long-opening-hit');
  await search.fill('');
  await whole.selectOption('here');
  await search.press('Escape');

  const before = await leaveLongAtReadingPosition(page, controls);
  await open(proposal);
  await open(long);
  const ordinary = await readingPosition(page, before);
  await open(proposal);
  await button('返回上一文档').click();
  await heading(long).waitFor();
  const back = await readingPosition(page, before);
  return { first, last, readingPosition: { before, ordinary, back }, editAndUndo: true };
}

async function searchScopes(page, controls, fixtureFolder) {
  const { button, enterFolder, folder, open, result, results, row, scope, search, searchBody, whole } = controls;
  // 「当前范围」 is the open document's folder.
  await open(purchase);
  await searchBody();
  await scope.getByText('未整理', { exact: true }).waitFor({ state: 'attached' });
  await whole.selectOption('here');
  await search.fill(localTerm);
  await row(purchase).getByText(localTerm, { exact: true }).waitFor();
  await row(proposal).waitFor({ state: 'hidden' });
  await results.waitFor({ state: 'hidden' });
  assert.equal(await row(purchase).locator('xpath=..').getAttribute('data-reorder-parent-id'), 'inbox');
  await screenshot(page, 'local-result-in-tree');
  await row(purchase).click();
  await hitInViewport(page, localTerm, purchase);
  await search.fill(ending);
  await page.getByText('此范围内没有匹配文档', { exact: true }).waitFor();
  await button('搜全库').click();
  assert.equal(await search.inputValue(), ending);
  assert.equal(await whole.inputValue(), 'library');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  assert.ok((await scope.textContent()).includes('全库 · ' + name));
  await result(long).getByText(ending, { exact: true }).waitFor();
  await screenshot(page, 'whole-library-result');
  await search.fill(absent);
  await page.getByText('整个想法库中没有匹配文档', { exact: true }).waitFor();
  await search.fill('');
  await open(long);
  await whole.selectOption('here');
  await enterFolder(fixtureFolder.id);
  await folder(fixtureFolder.id).click();
  assert.equal(await folder(fixtureFolder.id).getAttribute('aria-expanded'), 'false');
  await search.fill(ending);
  await button('展开查看').waitFor();
  await row(long).waitFor({ state: 'hidden' });
  await button('展开查看').click();
  await row(long).getByText(ending, { exact: true }).waitFor();
  assert.equal(await folder(fixtureFolder.id).getAttribute('aria-expanded'), 'true');
  assert.equal(await row(long).locator('xpath=..').getAttribute('data-reorder-parent-id'), fixtureFolder.id);
  await results.waitFor({ state: 'hidden' });
  await search.fill('');
  await row(proposal).waitFor();
  assert.equal(await folder(fixtureFolder.id).getAttribute('aria-expanded'), 'true');

  await search.press('Escape');
  return { localWithinFolder: true, collapsedFolderRevealed: true, fullLibraryScope: true, clearedTree: true };
}

async function checkSearchScroll(page, controls, scrollFolder) {
  const { enterFolder, folder, result, search, searchBody, whole } = controls;
  await enterFolder(scrollFolder.id);
  await searchBody();
  const sidebar = page.getByTestId('sidebar-scroll-body');
  await page.waitForFunction(() => {
    const tree = document.querySelector('.sidebar__scroll-body');
    return tree.scrollHeight - tree.clientHeight > 100;
  });
  const offset = () => sidebar.evaluate(el => el.scrollTop);
  const box = await sidebar.boundingBox();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
  await page.mouse.wheel(0, 100);
  await page.waitForFunction(() => document.querySelector('.sidebar__scroll-body')?.scrollTop > 60);
  await settled(page);
  const before = await offset();
  await screenshot(page, 'sidebar-scroll-before-search');
  await whole.selectOption('library');
  const afterCheckingWhole = await offset();
  await search.fill(ending);
  await result(long).waitFor();
  const inWhole = await offset();
  await search.fill('');
  await result(long).waitFor({ state: 'hidden' });
  await folder(scrollFolder.id).waitFor();
  await settled(page);
  let stabilized = true;
  try {
    await page.waitForFunction(before => Math.abs(document.querySelector('.sidebar__scroll-body')?.scrollTop - before) < 4,
      before, { timeout: 2500 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
    stabilized = false;
  }
  const afterClear = await offset();
  const expanded = await folder(scrollFolder.id).getAttribute('aria-expanded');
  evidence.checks.sidebarScroll = { before, afterCheckingWhole, inWhole, afterClear, expanded };
  assert.equal(inWhole, 0);
  assert.equal(expanded, 'true');
  assert.ok(stabilized, 'G-01 clearing full-library search should restore the tree scroll: ' +
    JSON.stringify(evidence.checks.sidebarScroll));
}

async function searchFlow(page, controls) {
  const { button, field, open, result, row, search, searchBody, whole } = controls;
  await open(purchase);
  await searchBody();
  await whole.selectOption('here');
  await search.fill(localTerm);
  await row(purchase).getByText(localTerm, { exact: true }).waitFor();
  await row(purchase).click();
  await hitInViewport(page, localTerm, purchase);
  await search.fill('');
  await page.locator('.document-flow').click();
  const flow = page.getByRole('main', { name: '一图流编辑', exact: true });
  await flow.waitFor();
  await search.fill(ending);
  await page.getByText('此范围内没有匹配文档', { exact: true }).waitFor();
  assert.equal(await flow.locator('.flow-card').count(), 0);
  await whole.selectOption('here');
  await screenshot(page, 'flow-local-zero');
  await page.evaluate(() => {
    const monitor = { frames: 0, loadingFrames: 0, blankFrames: 0, done: false };
    window.reusableFlowMonitor = monitor;
    const visible = el => Boolean(el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
    const frame = () => {
      monitor.frames++;
      const workspace = document.querySelector('.app-shell .workspace');
      const flow = workspace?.querySelector('main[aria-label="一图流编辑"]');
      const status = workspace?.querySelector(':scope > [role="status"]');
      const loading = visible(status) && status.textContent === '正在打开编辑区域…';
      if (loading) monitor.loadingFrames++;
      if (!visible(document.querySelector('.app-shell .sidebar')) || !visible(workspace?.querySelector('.workspace-toolbar')) ||
          (!visible(flow) && !loading)) monitor.blankFrames++;
      if (!monitor.done) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await button('搜全库').click();
  await result(long).waitFor();
  await flow.locator('.flow-card').waitFor();
  await settled(page);
  const { frames, loadingFrames, blankFrames } = await page.evaluate(() => {
    window.reusableFlowMonitor.done = true;
    return window.reusableFlowMonitor;
  });
  assert.ok(frames > 0);
  evidence.checks.flowTransition = { frames, loadingFrames, blankFrames };
  assert.equal(blankFrames, 0, 'The app must show the editor or its normal loading state while widening the search');
  assert.equal(await flow.locator('.flow-card').count(), 1);
  assert.equal(await search.inputValue(), ending);
  assert.equal(await field.inputValue(), 'body');
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  await result(long).click();
  const position = await hitInViewport(page, ending, long, '.flow-scroll');
  await screenshot(page, 'flow-whole-library-hit');

  await search.fill(localTerm);
  await result(purchase).waitFor();
  await flow.locator('.flow-card').waitFor();
  // Go straight back to the search box while the new result may still be navigating.
  await result(purchase).click({ noWaitAfter: true });
  await search.click({ noWaitAfter: true });
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText(absent);
  await page.getByText('整个想法库中没有匹配文档', { exact: true }).waitFor();
  await settled(page);
  assert.equal(await search.inputValue(), absent);
  assert.equal(await search.evaluate(el => el === document.activeElement), true);
  await search.fill(ending);
  await flow.locator('.flow-card').waitFor();
  await result(long).waitFor();
  await page.getByRole('switch', { name: '一图流', exact: true }).click();
  await search.fill('');
  await whole.selectOption('here');
  await search.press('Escape');
  return { position, subsequentInputStayedInSearch: true };
}

async function renameSidebar(page, controls, fixtureFolder) {
  const { enterFolder, folder, row } = controls;
  await enterFolder('inbox');
  const input = page.locator('.sidebar-name-editor input');
  const expectedNames = {};
  const cases = [
    { row: folder(fixtureFolder.id), id: fixtureFolder.id, name: fixtureFolder.name, action: '重命名', photo: 'dark-folder-rename' },
    { row: row(purchase), id: purchase.id, name: purchase.title, action: '重命名', photo: 'dark-document-rename' },
  ];
  const checks = [];
  for (const item of cases) {
    const begin = async currentName => {
      await item.row.click({ button: 'right' });
      await page.getByRole('menuitem', { name: item.action, exact: true }).click();
      await input.waitFor();
      assert.equal(await input.inputValue(), currentName);
      // The field takes the focus one frame after it appears, and must keep it.
      await settled(page);
      assert.equal(await input.evaluate(el => el === document.activeElement), true);
    };
    await begin(item.name);
    await input.press('End');
    const colors = await input.evaluate(el => {
      const luminance = rgb => {
        const channels = (rgb.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
        if (channels.length !== 3) return NaN;
        return channels.reduce((sum, channel, index) => {
          const s = channel / 255;
          return sum + [0.2126, 0.7152, 0.0722][index] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
        }, 0);
      };
      const { color, backgroundColor, caretColor } = getComputedStyle(el);
      const background = luminance(backgroundColor);
      const foreground = luminance(color);
      return { color, backgroundColor, caretColor, ratio: (foreground + 0.05) / (background + 0.05) };
    });
    assert.ok(colors.ratio >= 4.5, JSON.stringify(colors));
    assert.equal(colors.caretColor, colors.color);
    await screenshot(page, item.photo);
    const saved = item.name + '（已保存）';
    await input.fill(saved);
    await input.press('Enter');
    await item.row.getByText(saved, { exact: true }).waitFor();
    expectedNames[item.id] = saved;
    await readBack(page, fixtureFolder, expectedNames);

    await begin(saved);
    await input.fill(item.name + '（应取消）');
    await input.press('Escape');
    await item.row.getByText(saved, { exact: true }).waitFor();
    await readBack(page, fixtureFolder, expectedNames);
    checks.push({ action: item.action, colors, saved, canceled: true });
  }
  return { checks, expectedNames };
}

/** Passages of a manuscript set aside in its side draft, over the real library and a restart. */
async function setPassagesAside(page) {
  const [opening, aside, after, last] = ['开场写到渡口。', '夜班船的旧事先放一放。', '雨停以后他们上岸。', '结尾再说。'];
  const sample = { title: '收段落练习', body: [opening, aside, after, last].join('\n\n') };
  const { id } = await invoke(page, 'create_document', { input: { body: sample.body, folderId: 'inbox' } });
  await invoke(page, 'apply_manual_title', { input: { documentId: id, title: sample.title } });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const stored = async target => (await invoke(target, 'list_documents')).find(document => document.id === id);
  const until = async (target, check) => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const document = await stored(target);
      if (check(document)) return document;
      await delay(100);
    }
    assert.fail(JSON.stringify(await stored(target)));
  };
  const at = target => {
    const text = target.getByRole('textbox', { name: sample.title + ' 正文', exact: true });
    return { text, side: target.locator('.side-draft-content .cm-content'),
      // Lines the writer can see, without the marks between them.
      lines: () => text.evaluate(el => [...el.querySelectorAll('.cm-line')].map(line => line.textContent)),
      pick: async words => { await text.locator('.cm-line', { hasText: words }).click({ clickCount: 3 }); } };
  };
  const open = async target => {
    await target.getByRole('region', { name: '想法库文件树' }).locator(`[data-reorder-id="${id}"] .document-row__main`).click();
    await at(target).text.waitFor();
    if (!(await target.locator('.side-draft-panel').isVisible())) await target.keyboard.press('Control+Shift+\\');
    await target.locator('.side-draft-panel').waitFor();
  };
  await open(page);
  let { text, side, lines, pick } = at(page);
  const checks = {};
  await pick(aside);
  await page.keyboard.press('Control+Alt+j');
  await side.getByText(aside).waitFor();
  assert.deepEqual(await lines(), [opening, '', after, '', last]);
  let document = await until(page, item => item.passages?.length === 1);
  assert.equal(document.body, sample.body, 'the manuscript itself is unchanged');
  assert.match(await page.locator('.single-view .document-statistics-trigger').first().innerText(), /^21 字，另有 11 字在侧稿$/);
  await screenshot(page, 'passage-set-aside');
  // An earlier passage taken later comes first, as in the manuscript.
  await pick(opening);
  await page.locator('.excerpt-handle').getByRole('button', { name: /^收进/ }).click();
  await side.getByText(opening).waitFor();
  assert.ok((await side.innerText()).indexOf(opening) < (await side.innerText()).indexOf(aside));
  await page.keyboard.press('Control+z');
  await page.waitForFunction(words => !document.querySelector('.side-draft-content .cm-content').textContent.includes(words), opening);
  assert.deepEqual(await lines(), [opening, '', after, '', last]);

  // One text: an edit in the side draft is stored where the passage stands.
  await side.getByText(aside).click();
  await page.keyboard.press('End');
  await page.keyboard.type('（改过）');
  let edited = aside + '（改过）';
  await until(page, item => item.body === sample.body.replace(aside, edited) && item.passages.length === 1);
  checks.sideEditStored = true;

  // Clearing the whole manuscript leaves the passage alone, and so does moving a line past it.
  await text.locator('.cm-line', { hasText: after }).click();
  await page.keyboard.press('Alt+ArrowUp');
  await page.keyboard.press('Alt+ArrowUp');
  assert.deepEqual(await lines(), [after, opening, '', '', last]);
  await page.keyboard.press('Control+a');
  await page.keyboard.type('只剩这一句。');
  assert.deepEqual((await lines()).filter(Boolean), ['只剩这一句。']);
  document = await until(page, item => item.body.includes('只剩这一句。'));
  assert.equal(document.body.split(edited).length, 2);
  await side.getByText(edited).waitFor();
  checks.untouchedByEdits = document.body;
  await page.getByRole('button', { name: '侧稿更多', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '在正文里显示收起的段落' }).click();
  await text.locator('.tr-passage-shown', { hasText: edited }).waitFor();
  await screenshot(page, 'passage-shown-faintly');
  await page.getByRole('button', { name: '侧稿更多', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: '在正文里显示收起的段落' }).click();
  await text.locator('.tr-passage-shown').waitFor({ state: 'detached' });

  // A second window hides the same passage, and what it changes in the side draft arrives here.
  const waiting = page.context().waitForEvent('page');
  await invoke(page, 'open_workspace_window', { input: { initialDocumentId: id, newDocument: false, width: 1250, height: 750 } });
  const peer = await waiting;
  peer.setDefaultTimeout(9000);
  peer.on('pageerror', error => evidence.pageErrors.push(error.message));
  await at(peer).text.waitFor();
  assert.deepEqual((await at(peer).lines()).filter(Boolean), ['只剩这一句。']);
  if (!(await peer.locator('.side-draft-panel').isVisible())) await peer.keyboard.press('Control+Shift+\\');
  await at(peer).side.getByText(edited).click();
  await peer.keyboard.press('End');
  await peer.keyboard.type('另一窗补写');
  await until(page, item => item.body.includes(edited + '另一窗补写') && item.passages.length === 1);
  await side.getByText(edited + '另一窗补写').waitFor();
  assert.deepEqual((await lines()).filter(Boolean), ['只剩这一句。']);
  // Giving it back there shows it here; undoing that there hides it here again.
  await peer.locator('.side-draft-content .tr-passage-rule').hover();
  await peer.getByRole('button', { name: '放回正文' }).click();
  await text.getByText(edited + '另一窗补写').waitFor();
  await at(peer).text.click();
  await peer.keyboard.press('Control+z');
  await text.getByText(edited + '另一窗补写').waitFor({ state: 'detached' });
  await side.getByText(edited + '另一窗补写').waitFor();
  await delay(1200); // Autosave has caught up; the app's own close button is outside the page.
  await invoke(peer, 'commit_window_close', { groupId: null });
  await peer.evaluate(() => window.__TAURI_INTERNALS__.invoke('plugin:window|destroy', { label: window.__TAURI_INTERNALS__.metadata.currentWindow.label })).catch(() => {});
  for (let attempt = 0; attempt < 50 && !peer.isClosed(); attempt++) await delay(100);
  assert.ok(peer.isClosed());
  edited += '另一窗补写';
  checks.secondWindow = true;

  // The flow hides it as well, and leaves it out of its count.
  await page.getByRole('switch', { name: '一图流' }).click();
  const card = page.locator('.flow-scroll .cm-content[aria-label="' + sample.title + ' 正文"]');
  await card.waitFor();
  assert.ok(!(await card.innerText()).includes(edited));
  await screenshot(page, 'passage-in-flow');
  await page.getByRole('switch', { name: '一图流' }).click();
  await text.waitFor();

  await closeApp();
  const reopened = await start('passages-reopen', ['--library-path', vault, '--mode=single', '--sidebar=show']);
  await reopened.locator('.app-shell').waitFor();
  await bind(reopened);
  await open(reopened);
  ({ text, side, lines, pick } = at(reopened));
  await side.getByText(edited).waitFor();
  assert.deepEqual((await lines()).filter(Boolean), ['只剩这一句。']);
  await screenshot(reopened, 'passage-after-reopen');
  checks.reopened = true;
  const rule = reopened.locator('.side-draft-content .tr-passage-rule');
  await rule.hover();
  await rule.getByRole('button', { name: '放回正文' }).click();
  document = await until(reopened, item => !item.passages);
  await text.getByText(edited).waitFor();
  assert.deepEqual((await lines()).filter(Boolean).sort(), ['只剩这一句。', edited].sort(), 'back on a line of its own');
  await screenshot(reopened, 'passage-given-back');
  evidence.checks.passages = { ...checks, body: document.body };
  return reopened;
}

let stage = '准备独立运行目录';
try {
  await save('fixture.json', fixture);
  await prepareProfile();
  stage = '启动并创建合成库';
  const page = await start('initial', ['--library-path', vault, '--mode=single', '--sidebar=show']);
  const { folder, scrollFolder } = await createFixture(page);
  const controls = ui(page);
  const scrollRoot = controls.folder(scrollFolder.id);
  if ((await scrollRoot.getAttribute('aria-expanded')) === 'true') await scrollRoot.click();
  assert.equal(await scrollRoot.getAttribute('aria-expanded'), 'false');
  await readBack(page, folder);
  if (mode === 'privacy') {
    stage = '黑洞跨窗投递、私密编辑与重开';
    await controls.open(proposal);
    const waiting = page.context().waitForEvent('page');
    await invoke(page, 'open_workspace_window', {
      input: { initialDocumentId: proposal.id, newDocument: false, width: 900, height: 650 },
    });
    const peer = await waiting;
    await ui(peer).heading(proposal).waitFor();
    const { libraryId } = await invoke(peer, 'get_window_library_context');
    await assert.rejects(invoke(peer, 'unlock_private_panel', { libraryId, phrase: '错误词' }));
    const token = await invoke(peer, 'unlock_private_panel', { libraryId, phrase: '黑洞' });
    const queryWithPeerToken = target => invoke(target, 'search_private_documents', { token, query: '', searchBody: true });
    await assert.rejects(queryWithPeerToken(page));
    await invoke(peer, 'lock_private_panel', { token });
    await assert.rejects(queryWithPeerToken(peer));
    evidence.checks.windowScopedToken = true;

    const peerNote = '同库另一扇窗口的合成补记';
    await ui(peer).body(proposal).press('Control+End');
    await peer.keyboard.insertText('（' + peerNote + '）');
    await page.keyboard.press('Control+Alt+Shift+h');
    await page.waitForFunction(async id => {
      const docs = await window.__TAURI_INTERNALS__.invoke('list_documents');
      return !docs.some(row => row.id === id);
    }, proposal.id);
    await controls.row(proposal).waitFor({ state: 'hidden' });
    await ui(peer).heading(proposal).waitFor({ state: 'hidden' });
    for (const target of [page, peer]) {
      assert.equal((await target.locator('body').innerText()).includes(proposal.title), false);
    }
    evidence.checks.hiddenInBothWindows = true;
    await closeApp();
    const reopened = await start('reopen', ['--library-path', vault, '--mode=single', '--sidebar=show']);
    await reopened.locator('.app-shell').waitFor();
    await bind(reopened);
    const visible = await invoke(reopened, 'list_documents');
    assert.equal(visible.some(row => row.id === proposal.id), false);
    assert.equal((await reopened.locator('body').innerText()).includes(proposal.title), false);
    evidence.checks.hiddenAfterRestart = true;

    const panel = reopened.getByRole('dialog', { name: '黑洞文件夹' });
    const openPanel = async () => {
      await reopened.keyboard.press('Control+Alt+Shift+j');
      const gate = reopened.getByRole('dialog', { name: '独立面板' });
      await gate.getByLabel('输入确认词').fill('黑洞');
      await gate.getByRole('button', { name: '进入' }).click();
      await panel.waitFor();
    };
    const searchBody = panel.getByRole('checkbox', { name: '搜索正文' });
    const privateEntry = panel.getByRole('button', { name: proposal.title, exact: true });
    const editor = panel.locator('textarea');
    const closeAndLock = panel.getByRole('button', { name: '关闭并锁上' });
    await openPanel();
    await panel.getByRole('searchbox').fill(peerNote);
    await panel.getByText('没有匹配的文档').waitFor();
    await searchBody.check();
    await privateEntry.click();
    assert.ok((await editor.inputValue()).includes(peerNote));
    evidence.checks.peerEditsSaved = true;
    const revisedBody = '封存期间录入的合成新稿';
    await editor.fill(revisedBody);
    await closeAndLock.click();
    await panel.waitFor({ state: 'hidden' });
    await openPanel();
    assert.equal(await searchBody.isChecked(), false);
    evidence.checks.searchReset = true;
    await privateEntry.click();
    await panel.getByRole('button', { name: '移回普通目录' }).click();
    await reopened.waitForFunction(async id => {
      const docs = await window.__TAURI_INTERNALS__.invoke('list_documents');
      return docs.some(row => row.id === id);
    }, proposal.id);
    const restored = (await invoke(reopened, 'list_documents')).find(row => row.id === proposal.id);
    assert.equal(restored.body, revisedBody);
    assert.equal(restored.folderId, proposal.folderId);
    evidence.checks.restoredOriginalId = true;
    await closeAndLock.click();
    await closeApp();
    assert.deepEqual(evidence.pageErrors, []);
    await save('result.json', { status: 'passed', ...evidence });
    console.log('PASS', stage);
    process.exit(0);
  }
  if (mode === 'manual') {
    await controls.open(proposal);
    await screenshot(page, 'ready-for-manual-check');
    await save('result.json', { status: 'ready-for-manual-check', ...evidence });
    console.log('READY: 窗口已打开《雨棚提案》。在「未整理」用「仅正文」搜索「四米灯带」。');
    process.exit(0);
  }
  if (mode === 'passages') {
    stage = '段落收进侧稿、改写、重开与放回';
    await setPassagesAside(page);
    assert.deepEqual(evidence.pageErrors, []);
    await closeApp();
    await save('result.json', { status: 'passed', ...evidence });
    console.log('PASS', stage);
    process.exit(0);
  }
  stage = '长文首尾命中与普通阅读位置';
  evidence.checks.longSearch = await searchLong(page, controls);
  console.log('PASS', stage);
  stage = '局部原位、展开、全库范围与清空恢复';
  evidence.checks.scope = await searchScopes(page, controls, folder);
  console.log('PASS', stage);
  stage = '一图流局部零结果到全库单结果';
  evidence.checks.flow = await searchFlow(page, controls);
  await readBack(page, folder);
  console.log('PASS', stage);
  stage = '暗色文件夹和文档改名';
  const renamed = await renameSidebar(page, controls, folder);
  evidence.checks.rename = renamed.checks;
  console.log('PASS', stage);
  stage = '关闭并重开读回';
  const before = await leaveLongAtReadingPosition(page, controls);
  await closeApp();
  const stored = await readJson(journal);
  const [record] = Object.values(stored.windows);
  assert.equal(Object.values(stored.windows).length, 1);
  assert.equal(record.libraryId, evidence.runs[0].library.libraryId);
  assert.equal(normalize(record.libraryPath), normalize(vault));
  const reopened = await start('reopen', []);
  await ui(reopened).heading(long).waitFor();
  await bind(reopened);
  const after = await readingPosition(reopened, before);
  await readBack(reopened, folder, renamed.expectedNames);
  await screenshot(reopened, 'reading-position-after-reopen');
  assert.deepEqual(evidence.pageErrors, []);
  evidence.checks.reopen = { before, after, sameLibrary: true, storedTitlesAndBodies: true };
  console.log('PASS', stage);
  stage = '清空全库搜索后恢复侧栏滚动';
  await checkSearchScroll(reopened, ui(reopened), scrollFolder);
  assert.deepEqual(evidence.pageErrors, []);
  console.log('PASS', stage);
  stage = '段落收进侧稿、改写、重开与放回';
  await setPassagesAside(reopened);
  assert.deepEqual(evidence.pageErrors, []);
  await closeApp();
  console.log('PASS', stage);
  await save('result.json', { status: 'passed', ...evidence });
} catch (error) {
  console.error(stage, error);
  if (active?.verified && !active.page.isClosed()) {
    await screenshot(active.page, 'failure').catch(() => {});
    await closeApp().catch(() => {});
  }
  // If normal close is unavailable, the only fallback is the child started by this script.
  if (active?.process.pid && active.process.exitCode === null) active.process.kill();
  await save('result.json', { status: 'failed', stage, error: error.stack ?? String(error), ...evidence });
  process.exitCode = 1;
}
