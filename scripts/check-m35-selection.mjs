// Edge check for several selected passages without several carets (M35).
// Real mouse input: Ctrl+drag appends a passage, Ctrl+click places one caret;
// copy, deletion and bold act on every passage, typing only on the last one.
import assert from "node:assert/strict";
import {mkdir, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {buildBrowserFixture} from "./fixtures/build-browser-fixture.mjs";

const require = createRequire(import.meta.url);
const {chromium} = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const out = process.env.THOUGHTRAIL_SELECTION_OUTPUT || "output/playwright/m35-selection";
await mkdir(out, {recursive: true});
const {js, css} = await buildBrowserFixture("m15-search");
const server = createServer((req, res) => {
  res.setHeader("Content-Type", req.url === "/js" ? "text/javascript" : req.url === "/css" ? "text/css" : "text/html; charset=utf-8");
  res.end(req.url === "/js" ? js : req.url === "/css" ? css
    : '<html><head><link rel="stylesheet" href="/css"></head><body><div id="root"></div><script type="module" src="/js"></script></body></html>');
});

const source = "第一段文字甲甲甲\n\n第二段文字乙乙乙\n\n第三段文字丙丙丙";
const results = [], errors = [];
let browser;
try {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  browser = await chromium.launch({channel: "msedge", headless: true});
  const page = await browser.newPage({viewport: {width: 1100, height: 720}});
  const cdp = await page.context().newCDPSession(page);
  const compose = text => cdp.send("Input.imeSetComposition", {text, selectionStart: text.length, selectionEnd: text.length});
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.searchProbe);
  const frames = () => page.evaluate(async () => { for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame); });
  const state = () => page.evaluate(() => {
    const view = window.searchProbe.view();
    const {selection, doc} = view.state;
    return {doc: doc.toString(), main: selection.mainIndex,
      ranges: selection.ranges.map(range => ({anchor: range.anchor, head: range.head, text: doc.sliceString(range.from, range.to)}))};
  });
  /** Viewport point inside the character at `index` of the first occurrence of `text`. */
  const point = (text, index = 0) => page.evaluate(({text, index}) => {
    const view = window.searchProbe.view();
    const pos = view.state.doc.toString().indexOf(text) + index;
    const start = view.coordsAtPos(pos, 1), end = view.coordsAtPos(pos + 1, -1);
    return {x: (start.left + end.right) / 2, y: (start.top + start.bottom) / 2};
  }, {text, index});
  const between = (text, index) => page.evaluate(({text, index}) => {
    const view = window.searchProbe.view();
    const coords = view.coordsAtPos(view.state.doc.toString().indexOf(text) + index, 1);
    return {x: coords.left + 0.5, y: (coords.top + coords.bottom) / 2};
  }, {text, index});
  async function drag(text, from, to, ctrl = false) {
    const a = await between(text, from), b = await between(text, to);
    if (ctrl) await page.keyboard.down("Control");
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(a.x + (b.x - a.x) * step / 6, b.y);
    await page.mouse.up();
    if (ctrl) await page.keyboard.up("Control");
    await frames();
  }
  async function setup(mode) {
    await page.evaluate(({mode, source}) => window.searchProbe.syntax(mode, source), {mode, source});
    await page.waitForFunction(source => window.searchProbe.view()?.state.doc.toString() === source, source);
    await page.evaluate(() => window.searchProbe.view().focus());
    await frames();
  }
  async function twoPassages() {
    await drag("第一段文字甲甲甲", 1, 4);
    await drag("第三段文字丙丙丙", 2, 6, true);
    const current = await state();
    assert.deepEqual(current.ranges.map(range => range.text), ["一段文", "段文字丙"]);
    assert.equal(current.main, 1, "the appended passage becomes the main one");
  }
  const painted = () => page.evaluate(() => {
    const root = window.searchProbe.view().dom;
    const visible = element => { const style = getComputedStyle(element), rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width * rect.height > 0 ? rect : null; };
    const backgrounds = [...root.querySelectorAll(".cm-selectionBackground")].map(visible).filter(Boolean);
    const lines = new Set(backgrounds.map(rect => Math.round(rect.top)));
    return {
      backgroundLines: lines.size,
      primaryCarets: [...root.querySelectorAll(".cm-cursor-primary")].filter(visible).length,
      secondaryCarets: [...root.querySelectorAll(".cm-cursor-secondary")].filter(visible).length
    };
  });

  for (const mode of ["single", "quick", "flow"]) {
    const result = {mode};
    await setup(mode);

    // Ctrl+drag appends a passage; both stay painted, and only one caret is drawn.
    await twoPassages();
    const drawing = await painted();
    assert.equal(drawing.backgroundLines, 2, `${mode}: both passages are painted`);
    assert.equal(drawing.secondaryCarets, 0, `${mode}: no secondary caret is drawn`);
    assert.ok(drawing.primaryCarets <= 1, `${mode}: at most one caret is drawn`);
    result.drawing = drawing;
    await page.screenshot({path: `${out}/two-passages-${mode}.png`});

    // Copy joins the passages in document order.
    const copied = await page.evaluate(() => new Promise(resolve => {
      const read = event => { window.removeEventListener("copy", read); resolve(event.clipboardData.getData("text/plain")); };
      window.addEventListener("copy", read);
      document.execCommand("copy");
    }));
    assert.equal(copied, "一段文\n段文字丙", `${mode}: copy joins passages in document order`);
    result.copy = copied;

    // Ctrl+click without dragging: the passages stay while held, then one caret.
    const target = await point("第二段文字乙乙乙", 3);
    await page.keyboard.down("Control");
    await page.mouse.move(target.x, target.y);
    await page.mouse.down();
    await frames();
    const held = (await state()).ranges.length;
    await page.mouse.up();
    await page.keyboard.up("Control");
    await frames();
    const clicked = await state();
    assert.equal(held, 2, `${mode}: passages stay visible while the button is held`);
    assert.equal(clicked.ranges.length, 1, `${mode}: Ctrl+click leaves one caret`);
    assert.equal(clicked.ranges[0].text, "", `${mode}: Ctrl+click leaves a caret, not a passage`);
    const caretLine = await page.evaluate(() => { const v = window.searchProbe.view(); return v.state.doc.lineAt(v.state.selection.main.head).number; });
    assert.equal(caretLine, 3, `${mode}: the caret moves to the clicked paragraph`);
    assert.equal((await painted()).secondaryCarets, 0);
    result.ctrlClick = {heldRanges: held, ranges: clicked.ranges.length, caretLine};
    await page.screenshot({path: `${out}/ctrl-click-${mode}.png`});

    // Ctrl+click again from a lone caret still yields one caret.
    const other = await point("第一段文字甲甲甲", 2);
    await page.keyboard.down("Control");
    await page.mouse.click(other.x, other.y);
    await page.keyboard.up("Control");
    await frames();
    assert.equal((await state()).ranges.length, 1, `${mode}: Ctrl+click from a caret adds no caret`);

    // Typing replaces only the main (last) passage.
    await twoPassages();
    await page.keyboard.type("Z");
    await frames();
    let current = await state();
    assert.equal(current.doc, source.replace("段文字丙", "Z"), `${mode}: typing changes only the main passage`);
    assert.equal(current.ranges.length, 1, `${mode}: typing leaves one caret`);
    await page.keyboard.press("Control+z");
    await frames();
    assert.equal((await state()).doc, source);

    // Until the user accepts a candidate, keep both the original text and its selection.
    await drag("第二段文字乙乙乙", 5, 2);
    const selected = await state();
    assert.equal(selected.ranges[0].text, "段文字");
    for (const text of ["n", "ni", "n"]) {
      await compose(text);
      await frames();
      assert.deepEqual(await state(), selected, `${mode}: preedit ${text} must not replace the selection`);
      assert.ok(await page.evaluate(() => window.searchProbe.view().composing), `${mode}: side draft actions must see composition`);
      assert.equal(await page.locator(".tr-ime-preedit").innerText(), text);
      assert.equal((await painted()).backgroundLines, 1);
      assert.equal(await page.evaluate(() => window.searchProbe.docs()[0].body), source);
    }
    await compose("");
    await frames();
    assert.deepEqual(await state(), selected, `${mode}: cancelling composition restores the passage and selection`);
    assert.equal(await page.locator(".tr-ime-preedit").count(), 0);
    await compose("ni");
    await cdp.send("Input.insertText", {text: "你"});
    await frames();
    assert.equal((await state()).doc, source.replace("第二段文字", "第二你"));
    await page.keyboard.press("Control+z");
    await frames();
    assert.equal((await state()).doc, source);

    // Backspace deletes every passage, in one undo step.
    await twoPassages();
    await page.keyboard.press("Backspace");
    await frames();
    current = await state();
    assert.equal(current.doc, source.replace("一段文", "").replace("段文字丙", ""), `${mode}: Backspace deletes every passage`);
    await page.keyboard.press("Control+z");
    await frames();
    assert.equal((await state()).doc, source);

    // Bold wraps every passage.
    await twoPassages();
    await page.keyboard.press("Control+b");
    await frames();
    current = await state();
    assert.equal(current.doc, source.replace("一段文", "**一段文**").replace("段文字丙", "**段文字丙**"), `${mode}: bold wraps every passage`);
    await page.screenshot({path: `${out}/bold-${mode}.png`});
    await page.keyboard.press("Control+z");
    await frames();
    assert.equal((await state()).doc, source);
    result.inputMainOnly = result.deleteAll = result.boldAll = true;
    results.push(result);
  }
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({results, errors}));
} finally {
  await writeFile(`${out}/selection.json`, JSON.stringify({results, errors}, null, 2));
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
