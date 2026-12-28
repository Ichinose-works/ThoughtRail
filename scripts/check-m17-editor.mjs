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
  const page = await browser.newPage({ viewport: { width:1100,height:820 } });
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.waitForFunction(()=>window.stabilityProbe);
  const frames=()=>page.evaluate(async()=>{for(let i=0;i<8;i++) await new Promise(requestAnimationFrame);});
  for(const mode of ['single','quick','flow']) {
    for(const body of ['', '正文结尾', '[^1]: 说明\n    末尾']) {
      await page.evaluate(({body,mode})=>window.stabilityProbe.custom(body,mode),{body,mode}); await frames();
      await page.evaluate(()=>{
        const view=window.stabilityProbe.view(), content=view.contentDOM.getBoundingClientRect();
        const target=view.dom.closest('.flow-card,.single-view');
        const transfer=new DataTransfer();transfer.items.add(new File([new Uint8Array([1])],'拖入.png',{type:'image/png'}));
        target.dispatchEvent(new DragEvent('drop',{dataTransfer:transfer,clientX:content.left+15,clientY:content.bottom+4,bubbles:true,cancelable:true}));
      }); await frames();
      const actual=await page.evaluate(()=>window.stabilityProbe.view().state.doc.toString());
      assert.ok(actual.startsWith(body));assert.ok(actual.includes('![拖入](thoughtrail-asset://'));
      if(body.startsWith('[^'))assert.ok(actual.includes('\n    ![拖入]'));
      results.push({test:'blank-drop',mode,body,actual});
    }
    await page.evaluate(mode=>{window.stabilityProbe.completion(false);window.stabilityProbe.custom('- abc',mode);},mode);await frames();
    await page.evaluate(()=>{const v=window.stabilityProbe.view();v.dispatch({selection:{anchor:v.state.doc.length}});v.focus();});
    await page.keyboard.press('Enter');await frames();
    assert.equal(await page.evaluate(()=>window.stabilityProbe.doc().body),'- abc\n');
    await page.keyboard.type('(');await frames();
    assert.equal(await page.evaluate(()=>window.stabilityProbe.doc().body),'- abc\n(');
    await page.keyboard.press('Control+z');await frames();
    await page.keyboard.press('Control+y');await frames();
    assert.equal(await page.evaluate(()=>window.stabilityProbe.doc().body),'- abc\n(');
    results.push({test:'completion-off',mode});
    await page.evaluate(mode=>{window.stabilityProbe.completion(true);window.stabilityProbe.custom('- abc',mode);},mode);await frames();
    await page.evaluate(()=>{const v=window.stabilityProbe.view();v.dispatch({selection:{anchor:v.state.doc.length}});v.focus();});
    await page.keyboard.press('Enter');await frames();
    assert.equal(await page.evaluate(()=>window.stabilityProbe.doc().body),'- abc\n- ');
    results.push({test:'completion-on',mode});
    const geometry=()=>page.evaluate(()=>{const s=window.stabilityProbe.scroll(),v=window.stabilityProbe.view(),r=v.contentDOM.getBoundingClientRect();const count=document.querySelector('.editor-word-count,.flow-statusbar__summary')?.getBoundingClientRect();return {left:r.left,width:r.width,gutter:getComputedStyle(s).scrollbarGutter,scroll:s.scrollHeight>s.clientHeight,countRight:count?.right,overflow:document.documentElement.scrollWidth>innerWidth};});
    await page.evaluate(mode=>window.stabilityProbe.custom('短文',mode),mode);await frames();const before=await geometry();
    await page.evaluate(mode=>window.stabilityProbe.custom('长文段落 ABCDE\n'.repeat(120),mode),mode);await frames();const after=await geometry();
    assert.equal(before.gutter,'stable');assert.equal(after.scroll,true);assert.equal(after.overflow,false);
    assert.ok(Math.abs(before.left-after.left)<1);assert.ok(Math.abs(before.width-after.width)<1);
    if(before.countRight && after.countRight)assert.ok(Math.abs(before.countRight-after.countRight)<1);
    results.push({test:'stable-scrollbar',mode,before,after});
  }
  assert.deepEqual(errors,[]);
} finally {
  await mkdir('src-tauri/target/m17-evidence',{recursive:true});
  await writeFile('src-tauri/target/m17-evidence/editor-browser.json',JSON.stringify({results,errors},null,2));
  console.log(JSON.stringify({checks:results.length,errors}));
  await browser?.close();await new Promise(resolve=>server.close(resolve));
}
