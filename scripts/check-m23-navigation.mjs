import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { buildBrowserFixture } from './fixtures/build-browser-fixture.mjs';
const { chromium } = await desktopPlaywright();
const out='output/playwright/m23'; await mkdir(out,{recursive:true});
const [searchFixture, flowFixture] = await Promise.all(['m15-search','m18-flow'].map(name => buildBrowserFixture(name)));
// The M23 comparison uses the revision immediately before its layout fix.
const baseline=await readFile(new URL('./fixtures/m23-before.css', import.meta.url), 'utf8');
const server=createServer((req,res)=>{
 if(req.url==='/search.js'||req.url==='/flow.js'){res.setHeader('Content-Type','text/javascript');res.end(req.url==='/search.js'?searchFixture.js:flowFixture.js);}
 else if(req.url==='/search.css'||req.url==='/flow.css'){res.setHeader('Content-Type','text/css');res.end(req.url==='/search.css'?searchFixture.css:flowFixture.css);}
 else {const name=req.url==='/flow'?'flow':'search';res.setHeader('Content-Type','text/html; charset=utf-8');res.end(`<html><head><link rel="stylesheet" href="/${name}.css"></head><body><div id="root"></div><script type="module" src="/${name}.js"></script></body></html>`);}
});
let browser; const results=[], errors=[];
try {
 await new Promise(r=>server.listen(0,'127.0.0.1',r)); browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage({viewport:{width:1000,height:640}});page.on('pageerror',e=>errors.push(e.message));
 const frames=async(n=8)=>page.evaluate(async n=>{for(let i=0;i<n;i++)await new Promise(requestAnimationFrame);},n);
 await page.goto(`http://127.0.0.1:${server.address().port}/search`);await page.waitForFunction(()=>window.searchProbe);
 await page.evaluate(()=>window.searchProbe.layout());await frames();
 const rowBounds=()=>page.locator('.sidebar-search-results .document-row').evaluateAll(nodes=>nodes.map(n=>{const r=n.getBoundingClientRect();return {top:r.top,bottom:r.bottom};}));
 await page.locator('link[rel=stylesheet]').evaluate(e=>e.disabled=true);
 const old=await page.addStyleTag({content:baseline});await frames();const before=await rowBounds();await page.screenshot({path:`${out}/search-before.png`});await old.evaluate(e=>e.remove());
 await page.locator('link[rel=stylesheet]').evaluate(e=>e.disabled=false);await frames();
 assert.ok(before.some((r,i)=>i&&r.top<before[i-1].bottom),'baseline overlap reproduced');
 for(const theme of ['prototype-b','warm-paper']) {
   await page.evaluate(theme=>window.searchProbe.theme(theme),theme);await frames();const rows=await rowBounds();
   assert.ok(rows.every((r,i)=>!i||r.top>=rows[i-1].bottom));
   assert.equal(await page.locator('.document-row__search-path').first().textContent(),'未整理');
   await page.locator('.sidebar').evaluate(el=>el.style.width='220px');
   await page.screenshot({path:`${out}/search-${theme}.png`});results.push({theme,rows});
 }
 await page.getByRole('combobox',{name:'搜索范围'}).selectOption('here');await frames();
 const titleWidth=await page.locator('.sidebar-tree .document-row__title').first().evaluate(el=>el.getBoundingClientRect().width);assert.ok(titleWidth>60,'directory search title retains width');
 await page.getByRole('combobox',{name:'搜索范围'}).selectOption('library');await frames();
 const result=page.locator('.sidebar-search-results .document-row').first();await result.click({button:'right'});
 const textBefore=await page.locator('.cm-content').textContent();
 await page.getByRole('menuitem',{name:'在侧栏中定位',exact:true}).click();await frames(24);
 assert.equal(await page.locator('.sidebar-search-results').count(),0);assert.equal(await page.locator('.cm-content').textContent(),textBefore);
 await page.screenshot({path:`${out}/reveal.png`}); await page.locator('.sidebar-tree .is-revealed').first().waitFor();
 await page.evaluate(()=>window.searchProbe.longText());await frames();
 for(const scale of [1,1.5]){
   await page.evaluate(scale=>{document.querySelector('.app-shell').style.setProperty('--editor-line-height-scale',scale);const v=window.searchProbe.view();v.dispatch({selection:{anchor:0},scrollIntoView:true});v.focus();},scale);await frames();
   for(const key of ['ArrowDown','End','Home','Enter']){
     const n=key==='ArrowDown'?50:1;for(let i=0;i<n;i++)await page.keyboard.press(key);await frames();
     const geometry=await page.evaluate(()=>{const v=window.searchProbe.view(),c=v.coordsAtPos(v.state.selection.main.head),s=document.querySelector('.single-view').getBoundingClientRect(),f=document.querySelector('.statusbar').getBoundingClientRect();return{key:c.top,caretBottom:c.bottom,visibleTop:s.top,visibleBottom:Math.min(s.bottom,f.top)};});
     assert.ok(geometry.caretBottom<=geometry.visibleBottom+1&&geometry.key>=geometry.visibleTop-1,JSON.stringify({scale,key,geometry}));results.push({scale,key,geometry});
   }
 }
 await page.goto(`http://127.0.0.1:${server.address().port}/flow`);await page.waitForFunction(()=>window.flowProbe);await frames();
 await page.locator('.overview-rail').click({button:'right'});await page.getByRole('menuitemradio',{name:'按布局高度比例'}).click();
 for(const index of [22,43,7,22,43,7,22,43,7]) {
   const segment=page.getByRole('button',{name:`定位到 文档 ${index}`,exact:true});  const box=await segment.boundingBox(); await page.mouse.click(box.x+box.width/2,box.y+box.height/2);await frames(32);
   const state=await page.evaluate(index=>{const s=document.querySelector('.flow-scroll'),c=s.querySelector(`[data-reorder-document-id="doc-${index}"]`),r=s.getBoundingClientRect(),b=c?.getBoundingClientRect();return{active:window.flowProbe.active(),delta:b?.top-r.top,height:s.scrollHeight,cards:[...s.querySelectorAll(".flow-card")].map(e=>({id:e.dataset.reorderDocumentId,h:e.getBoundingClientRect().height,content:e.querySelector(".cm-content")?.getBoundingClientRect().height}))};},index);
   assert.equal(state.active,`doc-${index}`);assert.ok(Math.abs(state.delta-12)<3,JSON.stringify(state));results.push({index,state});
 }
 assert.equal(new Set(results.filter(r=>r.state).slice(-6).map(r=>r.state.height)).size,1,'warm navigation no longer oscillates layout heights');
 await page.screenshot({path:`${out}/flow-proportional.png`});
 await page.evaluate(()=>window.flowProbe.reveal(20));await frames(40);
 const match=await page.locator('[data-reorder-document-id="doc-20"] .cm-selectionLayer').count();assert.ok(match);
 const selection=await page.evaluate(()=>{const editor=document.querySelector('[data-reorder-document-id="doc-20"] .cm-editor'),selected=editor.querySelector('.cm-selectionBackground'),scroll=document.querySelector('.flow-scroll').getBoundingClientRect();if(!selected)return null;const rect=selected.getBoundingClientRect();return{top:rect.top,bottom:rect.bottom,viewportTop:scroll.top,viewportBottom:scroll.bottom};});
 assert.ok(selection && selection.top>=selection.viewportTop-1&&selection.bottom<=selection.viewportBottom+1,JSON.stringify(selection));results.push({deepSearchMatch:selection});

 assert.deepEqual(errors,[]);console.log(JSON.stringify({results,errors}));
} finally { await writeFile(`${out}/navigation.json`,JSON.stringify({results,errors},null,2));await browser?.close();await new Promise(r=>server.close(r)); }
