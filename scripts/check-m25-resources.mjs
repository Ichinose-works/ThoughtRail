import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {desktopPlaywright} from "./manual-acceptance/desktop-playwright.mjs";
import {build} from "esbuild";
import { checkNarrowImageTools } from "./fixtures/image-preview-checks.mjs";
const {chromium}=await desktopPlaywright();
const js=(await build({entryPoints:["scripts/fixtures/m25-resources.tsx"],bundle:true,write:false,format:"esm",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}})).outputFiles[0].text;
const css=await readWorkspaceStyles(),out=process.env.THOUGHTRAIL_RESOURCE_OUTPUT||"output/playwright/m25-resources";await mkdir(out,{recursive:true});
const server=createServer((req,res)=>{res.setHeader("Content-Type",req.url==="/js"?"text/javascript":req.url==="/css"?"text/css":"text/html; charset=utf-8");res.end(req.url==="/js"?js:req.url==="/css"?css:'<html><head><link rel="stylesheet" href="/css"></head><body><div id="root"></div><script type="module" src="/js"></script></body></html>');});
let browser;const errors=[],result={};
try{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));browser=await chromium.launch({channel:"msedge",headless:true});const page=await browser.newPage({viewport:{width:1100,height:900}});page.on("pageerror",e=>errors.push(e.message));
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.locator('.tr-image-preview img').waitFor();
 const reset=async()=>{await page.evaluate(()=>{const v=window.resourceProbe.view();v.dispatch({selection:{anchor:0}})});await page.waitForTimeout(150);};
 await page.locator(".tr-file-card").click({button:"right"});
 const fileMenu=page.getByRole("menu",{name:"文件引用操作",exact:true});
 const more=fileMenu.getByRole("menuitem",{name:"更多…",exact:true});
 await more.click();
 const fileSubmenu=page.getByRole("menu",{name:"更多文件操作",exact:true});
 await fileSubmenu.waitFor();
 assert.equal(await more.getAttribute("aria-expanded"),"true");
 const triggerBox=await more.boundingBox(), menuBox=await fileSubmenu.boundingBox();
 assert.ok(menuBox.x+menuBox.width <= triggerBox.x || menuBox.x >= triggerBox.x+triggerBox.width);
 await page.keyboard.press("Escape");
 assert.ok(await more.evaluate(el=>el===document.activeElement));
 await page.keyboard.press("ArrowRight");
 await fileSubmenu.getByRole("menuitem",{name:"编辑引用源码",exact:true}).click();
 assert.equal(await page.getByRole("menu").count(),0);
 result.fileCascade=true;
 await reset();
 await page.locator('.tr-file-card strong').dblclick();await page.waitForTimeout(100);
 result.fileDouble=await page.evaluate(()=>window.resourceProbe.opens());assert.equal(result.fileDouble,1,"double click still opens the file");
 await reset();await page.locator('.tr-image-preview img').dblclick();await page.getByRole('dialog').waitFor();result.imageDouble=true;
 await page.keyboard.press('Escape');
 for(const [selector,text]of [['.tr-file-card strong','thoughtrail-file:'],['.tr-horizontal-rule','---'],['.tr-image-preview img','![测试图片]']]){
  await reset();await page.locator(selector).click();await page.waitForTimeout(50);
  const state=await page.evaluate(()=>{const v=window.resourceProbe.view();return{atEnd:v.state.selection.main.head===v.state.doc.lineAt(v.state.selection.main.head).to,line:v.state.doc.lineAt(v.state.selection.main.head).text,body:v.state.doc.toString(),source:window.resourceProbe.source}});
  assert.ok(state.line.includes(text),`${selector} enters its source`);assert.equal(state.body,state.source);assert.equal(state.atEnd,true,"caret is at syntax line end");result[selector]=true;
 }
 await reset();
 const block=await page.locator('.tr-file-block').boundingBox(),card=await page.locator('.tr-file-card').boundingBox();
 assert.ok(block.width>card.width+50,"file row has a blank region");
 await page.mouse.click(block.x+block.width-20,block.y+block.height/2);
 result.fileBlank=await page.evaluate(()=>{const v=window.resourceProbe.view(),line=v.state.doc.lineAt(v.state.selection.main.head);return line.text.includes('thoughtrail-file:')&&v.state.selection.main.head===line.to});
 assert.equal(result.fileBlank,true,"blank region enters file syntax at end");
 await reset();
 const picture=await page.locator('.tr-image-preview img').boundingBox(),content=await page.locator('.cm-content').boundingBox();
 assert.ok(content.width>picture.width+50,"image row has a blank region");
 await page.mouse.click(content.x+content.width-15,picture.y+picture.height/2);
 result.imageBlank=await page.evaluate(()=>{const v=window.resourceProbe.view(),line=v.state.doc.lineAt(v.state.selection.main.head);return line.text.includes('![测试图片]')&&v.state.selection.main.head===line.to});
 assert.equal(result.imageBlank,true,"blank region enters image syntax at end");
 await page.screenshot({path:`${out}/resource-source.png`});
 for (const [selector, name, shortcut] of [
   [".tr-image-preview", "图片", "Backspace"], [".tr-file-card", "文件引用", "Delete"], [".tr-horizontal-rule", "分隔线", "Delete"]
 ]) {
   await reset();
   const object = page.locator(selector);
   const target = await object.evaluate(el => ({ from: Number(el.dataset.resourceObjectFrom), to: Number(el.dataset.resourceObjectTo) }));
   if (name === "分隔线") {
     await object.focus(); await page.keyboard.press("Shift+F10");
     await page.getByRole("menuitem", { name: "选择整个对象" }).press("Enter");
   } else {
     await object.click({ button: "right" }); await page.getByRole("menuitem", { name: "选择整个对象" }).click();
   }
   await page.waitForFunction(() => !!document.querySelector(".tr-resource-selected"));
   const selected = await page.evaluate(() => { const r = window.resourceProbe.view().state.selection.main; return { from: r.from, to: r.to }; });
   assert.deepEqual(selected, target, name + " selects exactly its source");
   await page.keyboard.press(shortcut);
   await page.waitForFunction(({ from, to }) => {
     const { source, body } = window.resourceProbe;
     return body() === source.slice(0, from) + source.slice(to + 1);
   }, target);
   await page.keyboard.press("Control+z");
   await page.waitForFunction(() => window.resourceProbe.body() === window.resourceProbe.source);
   await page.keyboard.press(shortcut);
   await page.waitForFunction(({ from, to }) => {
     const { source, body } = window.resourceProbe;
     return body() === source.slice(0, from) + source.slice(to + 1);
   }, target);
   await page.keyboard.press("Control+z");
   await page.waitForFunction(() => window.resourceProbe.body() === window.resourceProbe.source);
   await reset();
   await object.click({ button: "right" });
   await page.getByRole("menuitem", { name: "删除此处" + name }).click();
   await page.waitForFunction(() => window.resourceProbe.body() !== window.resourceProbe.source);
   await page.keyboard.press("Control+z");
   await page.waitForFunction(() => window.resourceProbe.body() === window.resourceProbe.source);
   result["selectDeleteUndo" + name] = true;
 }
 await page.goto(`http://127.0.0.1:${server.address().port}/?height`);
 const dimensions = () => page.evaluate(() => {
   const image = document.querySelector('img[alt="竖图"]'), small = document.querySelector('img[alt="小图"]');
   const landscape = document.querySelector('img[alt="横向截图"]'), box = image.getBoundingClientRect();
   return { row: image.closest(".tr-image-block").getBoundingClientRect().height, width: box.width, height: box.height,
     landscapeRow: landscape.closest(".tr-image-block").getBoundingClientRect().height,
     smallWidth: small.clientWidth, smallHeight: small.clientHeight, viewport: document.querySelector("[data-editor-viewport]").clientHeight };
 });
 // M35: a stored width is shown as stored, bounded only by the editor width and the picture's own 200 pixels.
 const manualSize = async () => {
   await page.evaluate(() => {
     const view = window.resourceProbe.view();
     view.dispatch({ effects: view.constructor.scrollIntoView(view.state.doc.toString().indexOf("![宽度竖图"), { y: "start" }) });
   });
   await page.waitForFunction(() => document.querySelector('img[alt="宽度竖图"]')?.naturalWidth > 0);
   const size = await page.locator('img[alt="宽度竖图"]').evaluate(image => {
     const box = image.getBoundingClientRect(); return { width: box.width, height: box.height };
   });
   await page.locator("[data-editor-viewport]").evaluate(el => { el.scrollTop = 0; });
   assert.ok(Math.abs(size.width - 200) < .5 && Math.abs(size.height - 1200) < .5,
     "a stored width keeps the portrait at 200 × 1200 without a height bound: " + JSON.stringify(size));
   return size;
 };
 await page.locator('img[alt="竖图"]').waitFor();
 await page.locator('img[alt="小图"]').waitFor();
 const waitHeight = percent => page.waitForFunction(pct => {
   const row = document.querySelector('img[alt="竖图"]').closest(".tr-image-block").getBoundingClientRect().height;
   return Math.abs(row - Math.floor(document.querySelector("[data-editor-viewport]").clientHeight * pct / 100)) < 2;
 }, percent);
 // M35: an unsized 1:6 portrait keeps a 135 px short side up to 360 px, here limited to half of the
 // 690 px pane: 345 − 16 px padding = 329 px high.
 await waitHeight(50);
 result.defaultHeight = await dimensions();
 assert.ok(Math.abs(result.defaultHeight.height - 329) < 1, "default portrait height " + result.defaultHeight.height);
 const landscape = await page.locator('img[alt="横向截图"]').boundingBox();
 assert.ok(Math.abs(landscape.width - 294) < 1 && Math.abs(landscape.height - 135) < 1, "compact landscape thumbnail matches the reference size");
 result.compactLandscape = { width: landscape.width, height: landscape.height };
 assert.ok(Math.abs(result.defaultHeight.width * 6 - result.defaultHeight.height) < 4);
 assert.equal(result.defaultHeight.smallWidth, 240); assert.equal(result.defaultHeight.smallHeight, 100);
 result.manualDefault = await manualSize();
 await page.locator("[data-editor-viewport]").evaluate(el => { el.style.height = "350px"; });
 await waitHeight(50); result.resizedHeight = await dimensions();
 // Landscape pictures still shrink with a short pane: a 33 % row.
 assert.ok(Math.abs(result.resizedHeight.landscapeRow - Math.floor(350 * 33 / 100)) < 2, "short-pane landscape row " + result.resizedHeight.landscapeRow);
 result.manualResized = await manualSize();
 await page.getByRole("button", { name: "正文显示" }).click();
 await page.getByRole("combobox", { name: "图片预览方式" }).selectOption("percent");
 await page.getByRole("slider", { name: "图片预览限高" }).press("Home");
 await page.getByRole("button", { name: "完成" }).click();
 await waitHeight(5); result.minimumHeight = await dimensions();
 assert.ok(result.minimumHeight.height > 10, "most of the smallest row budget is available for the picture");
 result.manualMinimum = await manualSize();
 await page.getByRole("button", { name: "正文显示" }).click();
 await page.getByRole("slider", { name: "图片预览限高" }).press("End");
 await page.getByRole("button", { name: "完成" }).click();
 await waitHeight(100); result.preferenceHeight = await dimensions();
 result.manualPreference = await manualSize();
 assert.equal(await page.evaluate(() => window.resourceProbe.body() === window.resourceProbe.source), true, "sizing preserves explicit Markdown width");
 await page.locator('img[alt="竖图"]').dblclick({ position: { x: 5, y: 5 } });
 await page.getByRole("button", {name:"原始尺寸"}).click();
 assert.equal(await page.locator(".image-viewer__stage img").evaluate(img => img.clientHeight), 1200);
 await page.keyboard.press("Escape");
 await page.screenshot({path:`${out}/image-height.png`});
 await page.reload(); await page.locator('img[alt="竖图"]').waitFor(); await waitHeight(100);
 result.narrowControls = await checkNarrowImageTools(page, out);
 assert.deepEqual(errors,[]);await writeFile(`${out}/results.json`,JSON.stringify({result,errors},null,2));console.log(JSON.stringify({result,errors}));
}finally{await browser?.close();server.close();}
