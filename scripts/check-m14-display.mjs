import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { build } from "esbuild";
const { chromium } = createRequire(import.meta.url)(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || "playwright");
const baseline = process.env.THOUGHTRAIL_BASELINE === "1";
const bundle = await build({entryPoints:["scripts/fixtures/m14-display.tsx"],bundle:true,write:false,format:"esm",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
const css = await readWorkspaceStyles(), config = JSON.parse(await readFile("src-tauri/tauri.conf.json","utf8"));
const server = createServer((req,res)=>{
  res.setHeader("Content-Security-Policy", Object.entries(config.app.security.csp).map(([k,v])=>`${k} ${v}`).join("; "));
  if(req.url==="/fixture.js"){res.setHeader("Content-Type","text/javascript");res.end(bundle.outputFiles[0].text);}
  else if(req.url==="/fixture.css"){res.setHeader("Content-Type","text/css");res.end(css);}
  else {res.setHeader("Content-Type","text/html; charset=utf-8");res.end('<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>');}
});
let browser;
const results=[];
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  browser=await chromium.launch({channel:"msedge",headless:true});
  const page=await browser.newPage({viewport:{width:1120,height:800}}), errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  await page.waitForFunction(()=>window.displayProbe?.view());
  const frame=()=>page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);});
  const caret=async at=>{await page.evaluate(at=>{const v=window.displayProbe.view();v.dispatch({selection:{anchor:at}});v.focus();},at);await frame();};
  const resources={image:"![示例](thoughtrail-asset://00000000-0000-4000-8000-000000000011)",file:"[验收文件.txt](thoughtrail-file://11111111-1111-4111-8111-111111111111)"};
  for(const mode of ["single","flow","quick"]) for(const [kind,resource] of Object.entries(resources)) for(const note of [false,true]) for(const blanks of [false,true]) {
    const body=note ? `正文[^a]\n\n[^a]: 前段${blanks?'\n    ':''}\n    ${resource}${blanks?'\n    ':''}\n    后段` : `前段${blanks?'\n':''}\n${resource}${blanks?'\n':''}\n后段`;
    await page.evaluate(({mode,body})=>{window.displayProbe.mode(mode);window.displayProbe.reset(body);},{mode,body});await frame();
    if(kind==="image")await page.locator('.tr-image-preview img').waitFor();
    await caret(body.indexOf("前段"));
    const measure=()=>page.evaluate(()=>{
      const content=document.querySelector('.cm-content');
      const lines=[...content.querySelectorAll(':scope > .cm-line')];
      const pre=lines.find(el=>el.textContent.includes('前段')).getBoundingClientRect();
      const post=lines.find(el=>el.textContent.includes('后段')).getBoundingClientRect();
      const block=content.querySelector('.tr-image-preview,.tr-file-block').getBoundingClientRect();
      return {top:block.top-pre.bottom,bottom:post.top-block.bottom,emptyLines:lines.filter(el=>!el.textContent.trim()).length,blockHeight:block.height,lineHeight:pre.height};
    });
    const hidden=await measure();await caret(body.indexOf(resource)+2);const shown=await measure();await caret(body.indexOf("前段"));const again=await measure();
    assert.equal(await page.evaluate(()=>window.displayProbe.body()),body);
    results.push({mode,kind,note,blanks,hidden,shown,again});
    if(!baseline){
      const expected=blanks?hidden.lineHeight:0;
      assert.ok(Math.abs(hidden.top-expected)<2,JSON.stringify(results.at(-1)));
      assert.ok(Math.abs(hidden.bottom-expected)<2,JSON.stringify(results.at(-1)));
      assert.deepEqual(again,hidden);
    }
  }
  if (!baseline) {
    for (const mode of ['single','flow','quick']) for (const resource of Object.values(resources)) {
      const body = `前段 ${resource} 同行正文\n后段`;
      await page.evaluate(({mode,body})=>{window.displayProbe.mode(mode);window.displayProbe.reset(body);},{mode,body});await frame();
      await caret(body.indexOf('后段'));
      assert.equal(await page.locator('.cm-line').filter({hasText:'前段'}).filter({hasText:'同行正文'}).count(),1);
      assert.equal(await page.evaluate(()=>window.displayProbe.body()),body);
    }
    for (const mode of ["single", "flow", "quick"]) {
      const body = `前段\n${resources.image}\n后段用于选择 ABCDE\n${resources.file}\n结尾`;
      await page.evaluate(({mode,body})=>{window.displayProbe.mode(mode);window.displayProbe.reset(body);},{mode,body});await frame();
      await page.locator('.tr-image-preview img').waitFor();
      await caret(2); await page.keyboard.press('ArrowRight'); await frame();
      assert.equal(await page.evaluate(()=>window.displayProbe.view().state.selection.main.head),3);
      assert.equal(await page.locator('.cm-line').filter({hasText:'thoughtrail-asset'}).count(),1,'keyboard can enter hidden source');
      await caret(0);
      const image = await page.locator('.tr-image-preview img').boundingBox();
      const beforeHeight = (await page.locator('.cm-content').boundingBox()).height;
      await page.mouse.move(image.x+10,image.y+image.height-10);
      const overlay = await page.locator('.tr-image-preview figcaption').boundingBox();
      assert.ok(overlay.y > image.y + image.height / 2 && overlay.y+overlay.height <= image.y+image.height);
      assert.equal((await page.locator('.cm-content').boundingBox()).height,beforeHeight);
      await page.getByRole('button',{name:'编辑图片 Markdown',exact:true}).click();await frame();
      assert.equal(await page.locator('.cm-line').filter({hasText:'thoughtrail-asset'}).count(),1);
      await caret(body.indexOf('后段'));
      await page.keyboard.type('Z');await frame();
      const original = await page.evaluate(()=>{
        window.retainedView=window.displayProbe.view();
        const css = getComputedStyle(window.retainedView.contentDOM), ui=getComputedStyle(document.querySelector('#toolbar-probe'));
        return {lineHeight:parseFloat(css.lineHeight),fontSize:parseFloat(css.fontSize),head:window.retainedView.state.selection.main.head,body:window.displayProbe.body(),ui:[ui.lineHeight,ui.letterSpacing,ui.fontSize]};
      });
      await page.evaluate(()=>window.displayProbe.preferences({...window.displayProbe.prefs(),lineHeightScale:1.4,letterSpacing:0.12}));await frame();
      const after = await page.evaluate(()=>{
        const v=window.displayProbe.view(), css=getComputedStyle(v.contentDOM), ui=getComputedStyle(document.querySelector('#toolbar-probe'));
        return {same:v===window.retainedView,lineHeight:parseFloat(css.lineHeight),letterSpacing:parseFloat(css.letterSpacing),head:v.state.selection.main.head,body:window.displayProbe.body(),ui:[ui.lineHeight,ui.letterSpacing,ui.fontSize]};
      });
      assert.ok(after.same);assert.equal(after.head,original.head);assert.equal(after.body,original.body);assert.deepEqual(after.ui,original.ui);
      assert.ok(Math.abs(after.lineHeight-original.lineHeight*1.4)<0.1);
      assert.ok(Math.abs(after.letterSpacing-original.fontSize*0.12)<0.01);
      await page.keyboard.press('Control+z');await frame();assert.equal(await page.evaluate(()=>window.displayProbe.body()),body);
      await page.keyboard.press('Control+y');await frame();assert.equal(await page.evaluate(()=>window.displayProbe.body()),original.body);
      await page.evaluate(()=>window.displayProbe.settings(true));await frame();
      await page.getByRole('slider',{name:'正文行高倍率'}).press('End');
      await page.getByRole('slider',{name:'正文字符间距'}).press('End');await frame();
      assert.equal(await page.evaluate(()=>window.displayProbe.prefs().lineHeightScale),1.6);
      assert.equal(await page.locator('.editor-display-preview').count(),1);
      const preview=await page.locator('.editor-display-preview p').first().evaluate(el=>{const c=getComputedStyle(el);return {height:parseFloat(c.lineHeight),spacing:parseFloat(c.letterSpacing),font:parseFloat(c.fontSize)};});
      assert.ok(Math.abs(preview.height-preview.font*1.8*1.6)<0.1);assert.ok(Math.abs(preview.spacing-preview.font*0.2)<0.01);
      await page.getByRole('button',{name:'恢复默认外观',exact:true}).click();await frame();
      assert.equal(await page.evaluate(()=>window.displayProbe.prefs().letterSpacing),0);
      assert.equal(await page.evaluate(()=>window.displayProbe.prefs().lineHeightScale),1);
      await page.getByRole('button',{name:'完成',exact:true}).click();await frame();
      assert.equal(await page.evaluate(()=>window.displayProbe.view()===window.retainedView),true);
      assert.equal(await page.evaluate(()=>window.displayProbe.body()),original.body);
    }
    for (const width of [1120,480]) for (const name of ['短文件.txt','这是非常长的文件名称'.repeat(12)+'.docx']) {
      await page.setViewportSize({width,height:800});
      const body=`前段\n[${name}](thoughtrail-file://11111111-1111-4111-8111-111111111111)\n后段`;
      await page.evaluate(body=>{window.displayProbe.mode('single');window.displayProbe.reset(body);},body);await frame();await caret(0);
      const card=await page.locator('.tr-file-card').evaluate(el=>{const r=el.getBoundingClientRect(),p=el.parentElement.getBoundingClientRect(),css=getComputedStyle(el);return {width:r.width,left:r.left,right:r.right,parentLeft:p.left,parentRight:p.right,border:css.borderTopWidth};});
      assert.ok(card.width<=480 && card.right<=card.parentRight+1 && card.left===card.parentLeft);
      if(name==='短文件.txt')assert.ok(card.width<250);
      assert.equal(card.border,'1px');assert.equal(await page.locator('.tr-file-card strong').getAttribute('title'),name);
      assert.equal(await page.locator('.tr-file-card button').getAttribute('title'),'文件选项');
      assert.equal(await page.locator('.tr-file-card button svg').count(),1);
      assert.equal(await page.locator('.tr-file-name-extension').textContent(),name.slice(name.lastIndexOf('.')));
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    }
  }
  assert.deepEqual(errors,[]);
  console.log(`PASS: ${results.length} resource gap cases and 6 inline resources; keyboard source access, bottom overlay, spacing/preview/reset, same editor/history and responsive file cards`);
} finally {
  await mkdir('src-tauri/target/m14-evidence',{recursive:true});
  await writeFile(`src-tauri/target/m14-evidence/resource-gaps-${baseline?'before':'after'}.json`,JSON.stringify(results,null,2));
  await browser?.close();await new Promise(resolve=>server.close(resolve));
}
