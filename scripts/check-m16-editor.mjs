import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
const bundle = await build({ entryPoints: ['scripts/fixtures/m13-editor-stability.tsx'], bundle: true, write: false,
  format: 'esm', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
const css = await readWorkspaceStyles();
const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const server = createServer((req, res) => {
  res.setHeader('Content-Security-Policy', Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join('; '));
  if (req.url === '/fixture.js') { res.setHeader('Content-Type', 'text/javascript'); res.end(bundle.outputFiles[0].text); }
  else if (req.url === '/fixture.css') { res.setHeader('Content-Type', 'text/css'); res.end(css); }
  else { res.setHeader('Content-Type', 'text/html; charset=utf-8'); res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>'); }
});
const results = [], errors = [];
let browser;
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(() => window.stabilityProbe);
  const frames = () => page.evaluate(async () => { for (let i = 0; i < 7; i++) await new Promise(requestAnimationFrame); });
  for (const mode of ['single', 'quick', 'flow']) {
    const body = '[普通] [有效](https://example.org) [引用][id]\n```**粗体** *斜体* ~~删除~~``` 闭合后的正文\n\n[id]: https://example.org';
    await page.evaluate(({ body, mode }) => window.stabilityProbe.custom(body, mode), { body, mode }); await frames();
    const styles = await page.evaluate(() => {
      const view = window.stabilityProbe.view(), comments = [...view.contentDOM.querySelectorAll('.tr-comment')];
      return { links: [...view.contentDOM.querySelectorAll('.tr-link')].map(e => e.textContent),
        formats: comments.flatMap(comment => [...comment.querySelectorAll('.tr-strong,.tr-emphasis,.tr-strike')].map(e => ({ text:e.textContent, color:getComputedStyle(e).color, weight:getComputedStyle(e).fontWeight, style:getComputedStyle(e).fontStyle, decoration:getComputedStyle(e).textDecorationLine }))),
        body: view.state.doc.toString() };
    });
    results.push({ test:'styles', mode, ...styles });
    assert.equal(styles.body, body); assert.ok(!styles.links.some(text => text.includes('普通')));
    assert.ok(styles.links.some(text => text.includes('有效')) && styles.links.some(text => text.includes('引用')));
    assert.equal(styles.formats.length, 3); assert.ok(styles.formats.every(f => f.color === 'rgb(47, 138, 85)'));
    assert.ok(styles.formats.some(f => +f.weight >= 600)); assert.ok(styles.formats.some(f => f.style !== 'normal'));
    assert.ok(styles.formats.some(f => f.decoration.includes('line-through')));
    await page.evaluate(mode => window.stabilityProbe.custom('前文 ABC\n---\n后文 XYZ', mode), mode); await frames();
    await page.getByRole('separator', { name:'分隔线', exact:true }).click(); await frames();
    const clicked = await page.evaluate(() => { const v = window.stabilityProbe.view(); return { line:v.state.doc.lineAt(v.state.selection.main.head).number, rules:v.contentDOM.querySelectorAll('.tr-horizontal-rule').length, body:v.state.doc.toString() }; });
    assert.equal(clicked.line,2); assert.equal(clicked.rules,0);
    await page.keyboard.press('ArrowDown'); await frames();
    assert.equal(await page.getByRole('separator',{name:'分隔线',exact:true}).count(),1);
    results.push({ test:'rule-click',mode,...clicked });
    for (const sample of [
      { body:'前后',at:1,expected:'前\n图\n后' },
      { body:'前\n\n后',at:2,expected:'前\n图\n后' },
      { body:'[^1]: 注释\n    ',at:13,expected:'[^1]: 注释\n    图' }
    ]) {
      await page.evaluate(({sample,mode})=>window.stabilityProbe.custom(sample.body,mode),{sample,mode}); await frames();
      await page.evaluate(at => {
        const v=window.stabilityProbe.view(); v.dispatch({selection:{anchor:at}}); v.focus();
        const transfer=new DataTransfer(); transfer.items.add(new File([new Uint8Array([1])],'图.png',{type:'image/png'}));
        v.contentDOM.dispatchEvent(new ClipboardEvent('paste',{clipboardData:transfer,bubbles:true,cancelable:true}));
      },sample.at); await frames();
      const actual=await page.evaluate(()=>window.stabilityProbe.view().state.doc.toString().replace(/!\[图\]\(thoughtrail-asset:\/\/[^)]+\)/g,'图'));
      results.push({test:'paste',mode,actual,expected:sample.expected}); assert.equal(actual,sample.expected);
      await page.keyboard.press('Control+z'); await frames();
      assert.equal(await page.evaluate(()=>window.stabilityProbe.view().state.doc.toString()),sample.body);
      await page.keyboard.press('Control+y'); await frames();
      assert.ok((await page.evaluate(()=>window.stabilityProbe.view().state.doc.toString())).includes('thoughtrail-asset://'));
    }
  }
  assert.equal(errors.length,0);
} finally {
  await mkdir('src-tauri/target/m16-evidence',{recursive:true});
  await writeFile('src-tauri/target/m16-evidence/editor-browser.json',JSON.stringify({results,errors},null,2));
  console.log(JSON.stringify({checks:results.length,errors}));
  await browser?.close(); await new Promise(resolve=>server.close(resolve));
}
