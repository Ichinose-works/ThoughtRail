import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { build } from 'esbuild';
import { readWorkspaceStyles } from './fixtures/build-browser-fixture.mjs';
const require=createRequire(import.meta.url);
const {chromium}=require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE||'playwright');
const bundle=await build({entryPoints:['scripts/fixtures/m18-flow.tsx'],bundle:true,write:false,format:'esm',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'}});
const css=await readWorkspaceStyles();
const evidence='src-tauri/target/m18-evidence';
const capturePrefix=process.env.FLOW_PHASE||'visual-repair';
await mkdir(evidence,{recursive:true});
const server=createServer((req,res)=>{
 if(req.url==='/fixture.js'){res.setHeader('Content-Type','text/javascript');res.end(bundle.outputFiles[0].text);}
 else if(req.url==='/fixture.css'){res.setHeader('Content-Type','text/css');res.end(css);}
 else{res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html><head><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');}
});
let browser;const results=[],errors=[];
try{
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 browser=await chromium.launch({channel:'msedge',headless:true});
 const page=await browser.newPage({viewport:{width:1100,height:820}});page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.flowProbe);
 const frames=()=>page.evaluate(async()=>{for(let i=0;i<6;i++)await new Promise(requestAnimationFrame);});await frames();
 const state=()=>page.evaluate(()=>{const s=document.querySelector('.flow-scroll'),r=s.getBoundingClientRect();return{top:s.scrollTop,height:s.scrollHeight,viewport:s.clientHeight,width:s.clientWidth,x:r.right-7,y:r.top,left:r.left,bottom:r.bottom,cards:document.querySelectorAll('.flow-card').length,visible:[...document.querySelectorAll('.flow-card')].filter(c=>{const q=c.getBoundingClientRect();return q.bottom>r.top&&q.top<r.bottom}).map(c=>c.dataset.reorderDocumentId)};});
 // Narrowing the window re-lays out every card, including those whose height stays the same.
 for(const width of [900,1300,980,1100]){await page.setViewportSize({width,height:820});await frames();await frames();
  const gaps=await page.evaluate(()=>{const r=[...document.querySelectorAll('.flow-card')].map(e=>e.getBoundingClientRect()).sort((a,b)=>a.top-b.top);return r.slice(1).map((x,i)=>x.top-r[i].bottom);});
  assert.ok(gaps.every(gap=>gap>=11),`cards overlap at ${width}px: ${gaps}`);}
 for(const phase of ['cold','warm']){
  if(phase==='cold')await page.evaluate(()=>window.flowProbe.delay());
  const start=await state();
  await page.mouse.move(start.x,start.y+18+Math.max(8,(start.viewport-36)*start.viewport/start.height/2));await page.mouse.down();
  const samples=[];
  // Headless Chromium does not deliver native thumb dragging. Exercise the same
  // scroll/measurement race explicitly here; Windows thumb input is a separate check.
  for(const ratio of [.15,.7,.3,.85,.1,.65]){await page.mouse.move(start.x,start.y+start.viewport*ratio,{steps:2});
    const requested=await page.evaluate(ratio=>{const s=document.querySelector('.flow-scroll');s.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,clientX:s.getBoundingClientRect().right-7}));const top=(s.scrollHeight-s.clientHeight)*ratio;s.scrollTop=top;return top;},ratio);
    await frames();samples.push({requested,...await state()});}
  if(phase==='cold'){await page.evaluate(()=>window.flowProbe.release());await frames();samples.push(await state());}
  await page.mouse.up();await page.evaluate(()=>window.dispatchEvent(new PointerEvent('pointerup')));await frames();const end=await state();
  if(process.env.FLOW_PHASE!=='before')for(const sample of samples.filter(s=>s.requested!==undefined))assert.ok(Math.abs(sample.top-sample.requested)<=1,'measurement must not override active scroll offset');
  assert.ok(end.cards<35,'virtual list must remain bounded');results.push({phase,start,samples,end});
  await page.evaluate(()=>document.querySelector('.flow-scroll').scrollTop=0);await frames();
 }
 await page.evaluate(()=>{const s=document.querySelector('.flow-scroll');s.scrollTop=(s.scrollHeight-s.clientHeight)*.45;});await frames();
 const before=await state();const active=await page.evaluate(()=>window.flowProbe.active());
 assert.equal(await page.locator('.overview-rail__viewport').count(),0);
 await page.locator('.overview-rail').click({button:'right'});
 await page.getByRole('menuitemradio',{name:'按布局高度比例'}).click();await frames();
 assert.equal(await page.locator('.overview-rail__viewport').count(),1);
 assert.ok(Math.abs((await state()).top-before.top)<=1);
 assert.equal(await page.evaluate(()=>window.flowProbe.active()),active);
 const proportional=await page.evaluate(()=>{const s=document.querySelector('.flow-scroll'),rail=document.querySelector('.overview-rail'),v=document.querySelector('.overview-rail__viewport');return{height:parseFloat(v.style.height),expected:s.clientHeight/s.scrollHeight*100,top:parseFloat(v.style.top),expectedTop:s.scrollTop/s.scrollHeight*100,min:getComputedStyle(rail.querySelector('button')).minHeight};});
 assert.ok(Math.abs(proportional.height-proportional.expected)<.01);assert.ok(Math.abs(proportional.top-proportional.expectedTop)<.01);assert.equal(proportional.min,'0px');
 const segments=await page.evaluate(()=>{const s=document.querySelector('.flow-scroll'),buttons=[...document.querySelectorAll('.overview-rail__segment')];return [...document.querySelectorAll('.flow-card')].map(card=>{const index=Number(card.dataset.index),b=buttons[index];return{index,top:parseFloat(b.style.top)*s.scrollHeight/100,start:new DOMMatrixReadOnly(getComputedStyle(card).transform).m42,height:parseFloat(b.style.height)*s.scrollHeight/100,measured:card.getBoundingClientRect().height};});});
 for(const segment of segments){assert.ok(Math.abs(segment.top-segment.start)<1,'segment start matches actual virtual placement '+JSON.stringify(segment));assert.ok(Math.abs(segment.height-segment.measured)<1,'segment height matches measured card '+JSON.stringify(segment));}
 // Borders and visual separators must not inflate proportional geometry.
 const painted=await page.evaluate(()=>{const rail=document.querySelector('.overview-rail'),v=rail.querySelector('.overview-rail__viewport'),h=rail.clientHeight;
   const buttons=[...rail.querySelectorAll('button')],rect=v.getBoundingClientRect();return{viewport:rect.height,expected:parseFloat(v.style.height)*h/100,
     rows:buttons.map(b=>({height:b.getBoundingClientRect().height,expected:parseFloat(b.style.height)*h/100,color:getComputedStyle(b).backgroundColor,boundary:getComputedStyle(b).boxShadow})),
     radius:getComputedStyle(v).borderRadius,frame:getComputedStyle(v).boxShadow};});
 assert.ok(Math.abs(painted.viewport-painted.expected)<.1);
 for(const row of painted.rows)assert.ok(Math.abs(row.height-row.expected)<.1);
 for(let i=2;i<painted.rows.length;i++)assert.ok(painted.rows[i].color!==painted.rows[i-1].color ||
   painted.rows[i-1].boundary.includes('inset') && painted.rows[i-1].boundary.includes('-1px'),'adjacent segments have a visible boundary');
 await page.mouse.move(20,20);await page.screenshot({path:`${evidence}/${capturePrefix}-overview.png`});
 for(const theme of ['warm-paper','mist','prototype-b']){
   await page.evaluate(theme=>window.flowProbe.theme(theme),theme);await frames();
   await page.locator('.overview-rail').screenshot({path:`${evidence}/${capturePrefix}-rail-${theme}.png`});
 }
 const tinyFrame=await page.evaluate(()=>{const v=document.querySelector('.overview-rail__viewport'),height=v.style.height;v.style.height='.01%';const measured=v.getBoundingClientRect().height;v.style.height=height;return measured;});
 assert.ok(tinyFrame<1,'painted frame must not impose a minimum height');results.push({test:'proportional-paint',painted,tinyFrame});
 await page.setViewportSize({width:960,height:680});await frames();
 await page.locator('.overview-rail').click({button:'right'});await page.getByRole('menuitemradio',{name:'压缩概览'}).click();await frames();
 assert.equal(await page.locator('.overview-rail__viewport').count(),0);results.push({test:'mode-switch',proportional,segments});
 // Fold and re-expand an actual mounted footnote, then scroll again without replacing editors.
 await page.evaluate(()=>document.querySelector('.flow-scroll').scrollTop=0);await frames();
 const toggle=page.getByRole('button',{name:'收起脚注 1',exact:true}).first();
 if(await toggle.count()){await toggle.click();await frames();await page.getByRole('button',{name:'展开脚注 1',exact:true}).first().click();await frames();results.push({test:'footnote-fold-unfold'});}
 await page.evaluate(()=>window.flowProbe.showTabs());await frames();
 const badges=await page.locator('.tab').evaluateAll(tabs=>tabs.map(tab=>{const title=tab.querySelector('.tab__title'),badge=tab.querySelector('.tab__preview-label'),close=tab.querySelector('.tab__close');return{text:badge.textContent,font:getComputedStyle(badge).fontSize,color:getComputedStyle(badge).color,
   afterTitle:badge.getBoundingClientRect().left>=title.getBoundingClientRect().right,beforeClose:badge.getBoundingClientRect().right<=close.getBoundingClientRect().left};}));
 assert.deepEqual(badges.map(b=>b.text),['预览','临时']);assert.equal(badges[0].font,badges[1].font);assert.equal(badges[0].color,badges[1].color);
 assert.ok(badges.every(b=>b.afterTitle&&b.beforeClose));await page.locator('.tabs').screenshot({path:`${evidence}/${capturePrefix}-tabs.png`});
 await page.evaluate(()=>window.flowProbe.showResources());await page.getByText('引用来源 · 24 篇文档（当前正文、历史）').first().waitFor();
 const references=page.locator('.resource-dialog__list details');assert.equal(await references.count(),6);
 assert.equal(await page.locator('.resource-dialog__list details[open]').count(),0);
 const visibleRows=await page.locator('.resource-dialog__list').evaluate(list=>{const r=list.getBoundingClientRect();return [...list.children].filter(row=>{const b=row.getBoundingClientRect();return b.top>=r.top&&b.bottom<=r.bottom}).length;});
 await page.screenshot({path:`${evidence}/${capturePrefix}-resources.png`});
 assert.ok(visibleRows>=2,`short window still shows multiple complete entries (got ${visibleRows})`);
 const foldedHeight=await references.first().evaluate(node=>node.closest('article').getBoundingClientRect().height);
 const summary=references.first().locator('summary');await summary.focus();await page.keyboard.press('Enter');
 assert.equal(await references.first().getAttribute('open'),'');assert.equal(await references.first().locator('li').count(),25);
 assert.ok(await references.first().evaluate(node=>node.closest('article').getBoundingClientRect().height)>foldedHeight+200);
 await page.keyboard.press('Enter');assert.equal(await references.first().getAttribute('open'),null);
 assert.equal(await references.first().evaluate(node=>node.closest('article').getBoundingClientRect().height),foldedHeight);
 await page.getByRole('checkbox',{name:'选择 共享文件 0.txt',exact:true}).check();
 await page.getByRole('button',{name:'高级：释放有引用文件快照…'}).click();await page.getByRole('button',{name:'释放文件快照内容…',exact:true}).click();
 assert.equal(await page.locator('.resource-release-confirm .resource-references li').count(),25);
 assert.equal(await page.locator('.resource-release-confirm details').count(),0);
 await page.keyboard.press('Escape');assert.equal(await page.locator('.resource-release-confirm').count(),0);
 await page.keyboard.press('Escape');assert.equal(await page.locator('.resource-dialog').count(),0);
 results.push({test:'reference-collapse-and-tab-badges',visibleRows,badges});
 assert.deepEqual(errors,[]);
}finally{
 await mkdir('src-tauri/target/m18-evidence',{recursive:true});
 await writeFile(`src-tauri/target/m18-evidence/flow-${process.env.FLOW_PHASE||'current'}.json`,JSON.stringify({results,errors},null,2));
 console.log(JSON.stringify({results,errors}));await browser?.close();await new Promise(r=>server.close(r));
}
