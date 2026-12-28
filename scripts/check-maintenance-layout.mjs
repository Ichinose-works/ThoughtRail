import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from 'node:assert/strict';
import { readFile, mkdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
const bundle = await build({entryPoints: ['scripts/fixtures/maintenance-layout.tsx'], bundle: true, write: false, format: 'esm', jsx: 'automatic', define: {'process.env.NODE_ENV': '"production"'}});
const css = await readWorkspaceStyles();
const config = JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8'));
const server = createServer((req, res) => {
  res.setHeader('Content-Security-Policy', Object.entries(config.app.security.csp).map(([key, value]) => `${key} ${value}`).join('; '));
  if(req.url==='/app.js') {res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
  else if(req.url==='/app.css') {res.setHeader('Content-Type','text/css');res.end(css);}
  else {res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>');}
});
let browser;
try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage(); const errors=[];page.on('pageerror',e=>errors.push(e.message));
  const url=`http://127.0.0.1:${server.address().port}`;
  await page.goto(url);await page.getByRole('button',{name:'确认应用整理'}).waitFor();
  for(const [width,height] of [[1000,820],[760,540],[500,480]]) {
    await page.setViewportSize({width,height});
    const layout=await page.evaluate(()=>{
      const body=document.querySelector('.vault-dialog__body'), button=[...document.querySelectorAll('button')].find(el=>el.textContent==='确认应用整理');
      const r=button.getBoundingClientRect();return {scroll:body.scrollHeight>body.clientHeight,bodyHeight:body.clientHeight,buttonBottom:r.bottom,buttonTop:r.top,overflow:document.documentElement.scrollWidth>innerWidth,reasonSize:getComputedStyle(document.querySelector('.organization-candidate-reason')).fontSize,inside:!!document.querySelector('.organization-candidate-tags .ai-setting-help')};
    });
    assert.ok(layout.scroll && layout.bodyHeight>=110);assert.ok(layout.buttonTop>=0&&layout.buttonBottom<=height);assert.ok(!layout.overflow);assert.equal(layout.reasonSize,'12px');assert.ok(layout.inside);
  }
  await mkdir('docs/visual-baselines',{recursive:true});await page.screenshot({path:'docs/visual-baselines/整理审核_长理由与多标签_矮窗口.png'});
  await page.goto(`${url}/?fonts`);await page.getByRole('listbox',{name:'本机字体族'}).waitFor();
  await page.getByRole('searchbox').fill('Consolas');await page.getByRole('listbox').selectOption('Consolas');
  assert.equal(await page.getByRole('listbox').locator('option').count(),2);
  for(const [width,height] of [[1180,820],[640,600],[440,540]]) {
    await page.setViewportSize({width,height});await page.locator('.editor-display-preview').scrollIntoViewIfNeeded();
    const layout=await page.evaluate(()=>({count:document.querySelectorAll('.editor-display-preview').length,
      nearby:document.querySelector('.editor-custom-font').nextElementSibling.matches('.editor-display-preview'),
      family:getComputedStyle(document.querySelector('.editor-display-preview p')).fontFamily,overflow:document.documentElement.scrollWidth>innerWidth}));
    assert.equal(layout.count,1);assert.ok(layout.nearby);assert.match(layout.family,/Consolas/);assert.ok(!layout.overflow);
  }
  await page.screenshot({path:'docs/visual-baselines/本机字体_选择与就近预览.png'});
  assert.deepEqual(errors,[]);console.log('PASS: organization long reason/60 tags and visible actions at three sizes; 3263 plain-text families, search and single nearby preview without horizontal overflow');
} finally {await browser?.close();await new Promise(resolve=>server.close(resolve));}
