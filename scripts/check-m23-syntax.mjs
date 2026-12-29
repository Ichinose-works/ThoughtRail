import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {createRequire} from "node:module";
import {build} from "esbuild";
import {readWorkspaceStyles} from "./fixtures/build-browser-fixture.mjs";
import {checkHeadingEndsHiddenParagraph,checkItalicComments,checkMultilineSelections} from './fixtures/editor-selection-checks.mjs';

async function checkVisibleSlant(page, frames, mode, phrase) {
 const sample = `*${phrase}*`;
 await page.evaluate(({mode, sample}) => window.searchProbe.syntax(mode, sample), {mode, sample});
 await page.waitForFunction(sample => window.searchProbe.view()?.state.doc.toString() === sample, sample);
 await page.evaluate(() => window.searchProbe.view().dispatch({selection:{anchor:0}, scrollIntoView:true}));
 await frames();
 const emphasis = page.locator('.cm-content .tr-emphasis').filter({hasText:phrase}).first();
 const box = await emphasis.boundingBox();
 assert.ok(box, `${mode}: the italic sample must be visible`);
 // Sample the center so the surrounding ASCII asterisks cannot contribute.
 const inset = Math.ceil(box.width * 0.15);
 const clip = {x:Math.ceil(box.x) + inset, y:Math.floor(box.y) - 2, width:Math.floor(box.width) - 2 * inset, height:Math.ceil(box.height) + 4};
 const italic = await page.screenshot({clip});
 const previousStyles = await emphasis.evaluate(element => {
  return [element, ...element.querySelectorAll('*')].map(run => {
   const previousStyle = run.getAttribute('style');
   run.style.setProperty('font-style', 'normal', 'important');
   run.style.setProperty('transform', 'none', 'important');
   return previousStyle;
  });
 });
 await frames();
 const upright = await page.screenshot({clip});
 await emphasis.evaluate((element, styles) => {
  [element, ...element.querySelectorAll('*')].forEach((run, index) => {
   if (styles[index] === null) run.removeAttribute('style');
   else run.setAttribute('style', styles[index]);
  });
 }, previousStyles);
 const changedPixels = await page.evaluate(async ({italic, upright}) => {
  async function pixels(encoded) {
   const image = new Image();
   image.src = `data:image/png;base64,${encoded}`;
   await image.decode();
   const canvas = document.createElement('canvas');
   canvas.width = image.width;
   canvas.height = image.height;
   const context = canvas.getContext('2d');
   context.drawImage(image, 0, 0);
   return context.getImageData(0, 0, canvas.width, canvas.height).data;
  }
  const [slanted, normal] = await Promise.all([pixels(italic), pixels(upright)]);
  let changed = 0;
  for (let i = 0; i < slanted.length; i += 4) {
   if (Math.abs(slanted[i] - normal[i]) > 32) changed++;
  }
  return changed;
 }, {italic:italic.toString('base64'), upright:upright.toString('base64')});
 assert.ok(changedPixels >= 40, `${mode}: emphasis should visibly change ${phrase} (${changedPixels} pixels)`);
 return changedPixels;
}

async function checkEmphasisWrapping(page, frames, mode) {
 const digits = '1234564564623456'.repeat(9);
 const source = `***${digits}***\n\n***123456***`;
 await page.evaluate(({mode, source}) => window.searchProbe.syntax(mode, source), {mode, source});
 const readings = [];
 for (const width of [650, 790, 930]) {
  await page.setViewportSize({width, height:720});
  await frames();
  const reading = await page.evaluate(digitCount => {
   const editor = window.searchProbe.view();
   const lines = editor.contentDOM.querySelectorAll('.cm-line');
   function characterBox(line, offset) {
    const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
     if (offset < node.length) {
      const range = document.createRange();
      range.setStart(node, offset);
      range.setEnd(node, offset + 1);
      return range.getBoundingClientRect();
     }
     offset -= node.length;
    }
    throw new Error('Expected source marker or digit is missing');
   }
   const firstDigit = characterBox(lines[0], 3);
   const lastDigit = characterBox(lines[0], digitCount + 2);
   const closing = [3, 4, 5].map(offset => characterBox(lines[0], digitCount + offset));
   const available = lines[0].getBoundingClientRect().right - lastDigit.right;
   return {
    source: editor.state.doc.toString(),
    wrapped: lastDigit.y > firstDigit.y + 10,
    openingGap: Math.abs(characterBox(lines[0], 1).y - firstDigit.y),
    closingGap: Math.abs(closing[1].y - lastDigit.y),
    closingFits: available > closing.reduce((width, mark) => width + mark.width, 2),
    shortGap: Math.abs(characterBox(lines[2], 1).y - characterBox(lines[2], 10).y),
   };
  }, digits.length);
  assert.equal(reading.source, source, `${mode} at ${width}px: visual wrapping must preserve the source`);
  assert.ok(reading.wrapped, `${mode} at ${width}px: long text should soft-wrap`);
  assert.ok(reading.openingGap <= 3 && (reading.closingGap <= 3 || !reading.closingFits),
   `${mode} at ${width}px: formatting markers should stay with the wrapped text when they fit (${reading.openingGap}, ${reading.closingGap})`);
  assert.ok(reading.shortGap <= 3, `${mode} at ${width}px: short formatted text should stay on one row`);
  readings.push({width, wrapped:reading.wrapped, openingGap:reading.openingGap, closingGap:reading.closingGap, closingFits:reading.closingFits, shortGap:reading.shortGap});
 }
 await page.setViewportSize({width:1100, height:720});
 return readings;
}

async function checkParagraphMarkers(page, frames, mode) {
 const lines = [
  'U **重点** *123456* ~~删~~ ~旧~ _下划_ ***粗斜***',
  '次行 /~~删除线~~/ 与 `*源码*`、\\*转义\\* 和 [源](https://x/*literal*)',
  '', '普通段 **保留** 与 ~{**旧标**}', '', '尾段'
 ];
 const source = lines.join('\n');
 await page.evaluate(({mode, source}) => window.searchProbe.syntax(mode, source), {mode, source});
 await frames();
 const rendered = () => page.evaluate(() =>
  [...window.searchProbe.view().contentDOM.querySelectorAll('.cm-line')].map(line => line.textContent));
 const expected = [
  '重点 123456 删 旧 下划 粗斜',
  '次行 删除线 与 `*源码*`、\\*转义\\* 和 [源](https://x/*literal*)',
  '', '普通段 **保留** 与 旧标', '', '尾段'
 ];
 await page.evaluate(() => {
  const v = window.searchProbe.view(); v.dispatch({selection:{anchor:v.state.doc.length}}); v.focus();
 });
 await frames();
 assert.deepEqual(await rendered(), expected, mode + ': read the marked paragraph across its lines');
 await page.evaluate(() => {
  const v = window.searchProbe.view();
  v.dispatch({selection:{anchor:v.state.doc.line(2).from + 1}});
 });
 await frames();
 assert.deepEqual((await rendered()).slice(0, 2), [expected[0], lines[1]], mode + ': reveal only the continuation');
 await page.keyboard.insertText('Z');
 await page.keyboard.press('Control+z');
 assert.equal(await page.evaluate(() => window.searchProbe.view().state.doc.toString()), source);
 await page.keyboard.press('Home');
 await page.keyboard.press('ArrowLeft');
 await frames();
 assert.deepEqual((await rendered()).slice(0, 2), [lines[0], expected[1]], mode + ': return to the first line');
 await page.keyboard.press('Shift+ArrowRight');
 await frames();
 assert.deepEqual((await rendered()).slice(0, 2), lines.slice(0, 2), mode + ': selection spans both lines');
 await page.evaluate(() => window.searchProbe.view().contentDOM.blur());
 await frames();
 assert.deepEqual(await rendered(), expected, mode + ': leaving the editor restores the reading view');
}

async function checkSingleBodyCaret(page, frames, mode) {
 const source = '第一处正文\n\n第二处正文\n\n第三处正文';
 await page.evaluate(({mode, source}) => window.searchProbe.syntax(mode, source), {mode, source});
 await frames();
 const body = page.locator('.cm-content').first();
 await body.getByText('第一处正文', {exact:true}).click();
 await body.getByText('第二处正文', {exact:true}).click({modifiers:['Control']});
 const selection = await page.evaluate(() => {
  const editor = window.searchProbe.view();
  const {head} = editor.state.selection.main;
  return {head, count:editor.state.selection.ranges.length, line:editor.state.doc.lineAt(head).number};
 });
 assert.equal(selection.count, 1, `${mode}: Ctrl+click should leave one body caret`);
 assert.equal(selection.line, 3, `${mode}: the caret should move to the Ctrl+clicked line`);
 await page.keyboard.insertText('Z');
 assert.equal(await page.evaluate(() => window.searchProbe.view().state.doc.toString()), `${source.slice(0, selection.head)}Z${source.slice(selection.head)}`);
 await page.keyboard.press('Control+z');
 assert.equal(await page.evaluate(() => window.searchProbe.view().state.doc.toString()), source);
}

async function checkScrollAfterLastParagraph(page, frames, mode) {
 const lastLine = '这里只是末段测试';
 const source = [...Array.from({length:45}, (_, index) => `合成正文第 ${index + 1} 行`), lastLine].join('\n');
 const scroller = page.locator(mode === 'flow' ? '.flow-scroll' : '.single-view');
 const checkFooter = async () => {
  if (mode === 'flow') return;
  const gap = await scroller.evaluate(element =>
   element.getBoundingClientRect().bottom - element.querySelector('.statusbar').getBoundingClientRect().bottom);
  assert.ok(Math.abs(gap) <= 1, `${mode}: footer must stay at the bottom of the viewport (gap ${gap}px)`);
 };
 // M35: content that fits leaves no space past the end and no scrollbar.
 const overflow = () => scroller.evaluate(element => element.scrollHeight - element.clientHeight);
 const shortOverflow = {};
 for (const [label, body] of [['empty', ''], ['short', '第一行\n第二行\n第三行']]) {
  await page.evaluate(({mode, body}) => window.searchProbe.syntax(mode, body), {mode, body});
  await frames();
  await checkFooter();
  shortOverflow[label] = await overflow();
  assert.ok(shortOverflow[label] <= 1, `${mode}: a ${label} draft must not scroll (overflow ${shortOverflow[label]}px)`);
 }
 await page.evaluate(({mode, source}) => window.searchProbe.syntax(mode, source), {mode, source});
 await frames();
 await checkFooter();
 await scroller.evaluate(element => { element.scrollTop = element.scrollHeight; });
 await frames();
 await checkFooter();
 const geometry = await scroller.evaluate((element, lastLine) => {
  const matches = [...element.querySelectorAll('.cm-line')].filter(line => line.textContent === lastLine);
  const bottom = matches.at(-1)?.getBoundingClientRect().bottom;
  // Flow cards have no info bar inside the scroller: measure against its bottom edge.
  const barTop = (element.querySelector('.statusbar') ?? element).getBoundingClientRect()[element.querySelector('.statusbar') ? 'top' : 'bottom'];
  return {scrollTop:element.scrollTop, max:element.scrollHeight-element.clientHeight, viewport:element.clientHeight,
   lastLineBottom:bottom === undefined ? null : bottom-element.getBoundingClientRect().top,
   bottomGap:bottom === undefined ? null : barTop-bottom,
   bodies:window.searchProbe.docs().map(document => document.body)};
 }, lastLine);
 assert.ok(geometry.bodies.every(body => body === source), `${mode}: the visual space must not add document newlines`);
 await scroller.evaluate(element => { element.scrollTop = 0; });
 await frames();
 return {scrolledTo:geometry.scrollTop, max:geometry.max, viewport:geometry.viewport, lastLineBottom:geometry.lastLineBottom, bottomGap:geometry.bottomGap, shortOverflow};
}

const require=createRequire(import.meta.url),{chromium}=require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE||"playwright");
const {outputFiles}=await build({entryPoints:["scripts/fixtures/m15-search.tsx"],outdir:"out",bundle:true,write:false,format:"esm",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
const js=outputFiles.find(file=>file.path.endsWith('.js')).text;
const css=[await readWorkspaceStyles(),...outputFiles.filter(file=>file.path.endsWith('.css')).map(file=>file.text)].join('\n');
const out=process.env.THOUGHTRAIL_SYNTAX_OUTPUT||"output/playwright/m23";await mkdir(out,{recursive:true});
const server=createServer((req,res)=>{res.setHeader("Content-Type",req.url==="/js"?"text/javascript":req.url==="/css"?"text/css":"text/html; charset=utf-8");res.end(req.url==="/js"?js:req.url==="/css"?css:'<html><head><link rel="stylesheet" href="/css"></head><body><div id="root"></div><script type="module" src="/js"></script></body></html>');});
let browser;const results=[],errors=[];
try{
 await new Promise(r=>server.listen(0,"127.0.0.1",r));browser=await chromium.launch({channel:"msedge",headless:true});const page=await browser.newPage({viewport:{width:1100,height:720}});page.on("pageerror",e=>errors.push(e.message));
 await page.goto(`http://127.0.0.1:${server.address().port}`);await page.waitForFunction(()=>window.searchProbe);
 const frames=()=>page.evaluate(async()=>{for(let i=0;i<10;i++)await new Promise(requestAnimationFrame);});
 const source="_下划线_ __双线__ **粗体** *斜体* ~~删除~~\n```_**绿色下划线粗体**_```\n<details>\n<summary>验收标题</summary>\n\n内部正文 cat cat[^1]\n\n[^1]: 说明\n    第二段\n</details>\n外部正文";
 // Verify that the decoration reaches the text, including across nested spans.
 const combinations=[
  {source:"*~~内层删除~~*",label:"内层删除",lines:["line-through"]},
  {source:"~~*外层删除*~~",label:"外层删除",lines:["line-through"]},
  {source:"~~**粗体 *嵌套删除***~~",label:"嵌套删除",lines:["line-through"]},
  {source:"```~~*注释删除*~~```",label:"注释删除",lines:["line-through"]},
  {source:"_*下划斜体*_",label:"下划斜体",lines:["underline"]},
  {source:"__**粗体 *嵌套下划***__",label:"嵌套下划",lines:["underline"]},
  {source:"_~~*双线斜体*~~_",label:"双线斜体",lines:["underline","line-through"]},
  {source:"~~_*反序双线*_~~",label:"反序双线",lines:["underline","line-through"]},
  {source:"*普通斜体*",label:"普通斜体",lines:[]},
  {source:"/*新跨段\n\n斜体末段*/",label:"斜体末段",lines:[]},
  {source:"/**/*块粗斜体*/**/",label:"块粗斜体",lines:[]},
  {source:"/~~/*块删除斜体*/~~/",label:"块删除斜体",lines:["line-through"]},
  {source:"/_/*块下划斜体*/_/",label:"块下划斜体",lines:["underline"]},
  {source:"/*\n独占首尾\n*/",label:"独占首尾",lines:[]}
 ];
 const combinedSource=combinations.map(item=>item.source).join("\n\n");
 for(const mode of ["single","quick","flow"]){
  await page.evaluate(({mode,source})=>window.searchProbe.syntax(mode,source),{mode,source:combinedSource});await frames();
  await page.evaluate(()=>{const v=window.searchProbe.view();v.dispatch({selection:{anchor:0},scrollIntoView:true});});await frames();
  const painted=await page.locator('.cm-content').first().evaluate((content,cases)=>cases.map(item=>{
   const walker=document.createTreeWalker(content,NodeFilter.SHOW_TEXT);
   const runs=[];
   let rendered='';
   for(let node=walker.nextNode();node;node=walker.nextNode()){
    runs.push({node,start:rendered.length});
    rendered+=node.textContent;
   }
   const start=rendered.indexOf(item.label);
   const node=runs.find(run=>start>=run.start&&start<run.start+run.node.length)?.node;
   if(!node)throw new Error(`Missing rendered sample: ${item.label}`);
   const emphasis=node.parentElement.closest('.tr-emphasis');
   const lines=new Set();
   for(let el=node.parentElement;el&&el!==content;el=el.parentElement){
    const style=getComputedStyle(el);
    for(const line of style.textDecorationLine.split(' '))if(line!=='none')lines.add(line);
    if(['inline-block','inline-flex','inline-grid','inline-table'].includes(style.display))break;
   }
   return{label:item.label,lines:[...lines].sort(),italic:!!emphasis&&getComputedStyle(emphasis).fontStyle!=='normal'};
  }),combinations);
  assert.equal(await page.evaluate(()=>window.searchProbe.view().state.doc.toString()),combinedSource);
  for(let i=0;i<combinations.length;i++){
   assert.deepEqual(painted[i].lines,[...combinations[i].lines].sort(),`${mode}: ${combinations[i].label} decoration must reach italic text`);
   assert.equal(painted[i].italic,true,`${mode}: ${combinations[i].label} must retain emphasis styling`);
  }
  await page.screenshot({path:`${out}/format-combinations-${mode}.png`});
  // Editing and undo must keep source markers; rendering never rewrites prose.
  await page.evaluate(()=>{const v=window.searchProbe.view();v.dispatch({selection:{anchor:v.state.doc.toString().indexOf("外层删除")+2}});v.focus();});
  await page.keyboard.type("Z");await frames();
  assert.equal(await page.evaluate(()=>window.searchProbe.view().state.doc.toString()),combinedSource.replace("外层删除","外层Z删除"));
  await page.keyboard.press("Control+z");await frames();
  assert.equal(await page.evaluate(()=>window.searchProbe.view().state.doc.toString()),combinedSource);
  const englishSlantPixelChanges=await checkVisibleSlant(page,frames,mode,"fdsafas");
  const cjkSlantPixelChanges=await checkVisibleSlant(page,frames,mode,"中文斜体需要保留清楚的笔画倾斜");
  const digitSlantPixelChanges=await checkVisibleSlant(page,frames,mode,"1234564564623456");
  const wrapGeometry=await checkEmphasisWrapping(page,frames,mode);
  const italicComments=await checkItalicComments(page,frames,mode);
  const multilineSelections=await checkMultilineSelections(page,frames,mode);
  await checkParagraphMarkers(page,frames,mode);
  const hiddenParagraphHeading=await checkHeadingEndsHiddenParagraph(page,frames,mode);
  await checkSingleBodyCaret(page,frames,mode);
  const endScroll=await checkScrollAfterLastParagraph(page,frames,mode);
  results.push({mode,formatCombinations:painted,sourcePreserved:true,formatEditUndo:true,englishSlantPixelChanges,cjkSlantPixelChanges,digitSlantPixelChanges,wrapGeometry,italicComments,multilineSelections,hiddenParagraphHeading,singleCaret:true,endScroll});
 }
 for(const mode of ["single","quick","flow"]){
  await page.evaluate(({mode,source})=>window.searchProbe.syntax(mode,source),{mode,source});await frames();
  const toggle=page.getByRole("button",{name:"收起内容块：验收标题",exact:true}).first();await toggle.waitFor();
  assert.ok(await page.locator('.tr-underline').count()>=3);
  await page.evaluate(()=>{const v=window.searchProbe.view();v.dispatch({selection:{anchor:v.state.doc.toString().indexOf("内部正文")+2}});});
  await toggle.click();await frames();
  const folded=await page.evaluate(()=>{const v=window.searchProbe.view();return{body:v.state.doc.toString(),head:v.state.selection.main.head,text:v.contentDOM.textContent};});
  assert.equal(folded.body,source);assert.ok(folded.head<source.indexOf("内部正文"));assert.ok(!folded.text.includes("内部正文"));
  await page.screenshot({path:`${out}/details-${mode}.png`});
  await page.evaluate(()=>{const v=window.searchProbe.view();v.dispatch({selection:{anchor:v.state.doc.toString().indexOf("内部正文")+2},scrollIntoView:true});v.focus();});await frames();
  assert.ok(await page.locator('.cm-content').first().textContent().then(t=>t.includes("内部正文")));
  await page.keyboard.type("Z");await frames();assert.ok((await page.evaluate(()=>window.searchProbe.view().state.doc.toString())).includes("内部Z正文"));
  await page.keyboard.press("Control+z");await frames();assert.equal(await page.evaluate(()=>window.searchProbe.view().state.doc.toString()),source);
  await page.keyboard.press("Control+y");await frames();assert.ok((await page.evaluate(()=>window.searchProbe.view().state.doc.toString())).includes("内部Z正文"));
  results.push({mode,foldPreservesBody:true,caretMoved:true,explicitReveal:true,undoRedo:true});
 }
 await page.evaluate(()=>window.searchProbe.reset("single"));await frames();await page.evaluate(()=>window.searchProbe.open());await frames();
 const panel=page.locator('.floating-search-panel'),find=panel.locator('input[name=search]'),replace=panel.locator('input[name=replace]');
 await find.fill('');assert.equal((await panel.locator('.search-feedback').allTextContents()).join(''),'');
 await find.fill('cat');await replace.fill('dog');await panel.locator('button[name=next]').click();await frames();assert.ok((await panel.textContent()).includes('1 / 4'));
 await panel.locator('button[name=replaceAll]').click();await frames();assert.ok((await panel.textContent()).includes('已替换 4 处'));assert.ok((await panel.textContent()).includes('没有匹配'));
 await panel.locator('button[name=replaceAll]').click();await frames();assert.ok((await panel.textContent()).includes('已替换 0 处'));
 await page.getByRole('button',{name:'关闭搜索',exact:true}).click();
 const folder=page.locator('.sidebar-tree__folder').first();await folder.click({button:'right'});await page.getByRole('menuitem',{name:'新建文档',exact:true}).click();assert.equal(await page.evaluate(()=>window.createdFolder),'inbox');
 results.push({findCounts:true,actualReplacementCounts:true,explicitFolder:true});
 // No space past the end (author, 2026-11-30): at full scroll the last line sits just above the info bar.
 const endScrollFailures = results.filter(({mode,endScroll}) => endScroll && (endScroll.scrolledTo <= 0 ||
  Math.abs(endScroll.max-endScroll.scrolledTo) > 3 || endScroll.bottomGap === null ||
  endScroll.bottomGap < 0 || endScroll.bottomGap > 96));
 assert.deepEqual(endScrollFailures.map(({mode,endScroll})=>({mode,endScroll})), [], 'At full scroll the last line should sit just above the info bar, with no blank space below');
 assert.deepEqual(errors,[]);console.log(JSON.stringify({results,errors}));
}finally{await writeFile(`${out}/syntax.json`,JSON.stringify({results,errors},null,2));await browser?.close();await new Promise(r=>server.close(r));}
