import { readWorkspaceStyles } from "./fixtures/build-browser-fixture.mjs";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { desktopPlaywright } from "./manual-acceptance/desktop-playwright.mjs";
import { build } from "esbuild";

const {chromium} = await desktopPlaywright();
const {outputFiles} = await build({entryPoints:["scripts/fixtures/m29-side-drafts.tsx"],outdir:"out",
  bundle:true,write:false,format:"esm",jsx:"automatic",define:{"process.env.NODE_ENV":'"production"'}});
const baseCss = await readWorkspaceStyles();
const js = outputFiles.find(f=>f.path.endsWith(".js")).text;
const css = baseCss + outputFiles.find(f=>f.path.endsWith(".css")).text;
const server=createServer((req,res)=>{
  res.setHeader("Content-Type",req.url==="/js"?"text/javascript":req.url==="/css"?"text/css":"text/html; charset=utf-8");
  res.end(req.url==="/js"?js:req.url==="/css"?css:'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/css"><div id="root"></div><script type="module" src="/js"></script>');
});
let browser;
try {
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+server.address().port;
  browser=await chromium.launch({channel:"msedge",headless:true});
  const errors=[];
  const context=await browser.newContext({viewport:{width:1100,height:800}});
  context.setDefaultTimeout(15000);
  const page=await context.newPage();
  page.on("pageerror",error=>{errors.push(error.message); console.error(error.message);});
  await page.goto(url);
  await page.getByText("在旁边写一份侧稿").waitFor();
  console.log("已挂载空侧稿面板");
  await page.evaluate(()=>window.sideFixture.seedSession());
  await page.locator(".workspace .single-view").hover();
  await page.mouse.wheel(0,620);
  await page.waitForFunction(()=>document.querySelector(".single-view").scrollTop>400);
  const initial=await page.evaluate(()=>window.sideFixture.status("main"));
  const reading=await page.evaluate(()=>window.sideFixture.reading("main"));
  console.log("原稿阅读位置",await page.locator(".workspace .single-view").evaluate(el=>[el.scrollTop,el.clientHeight,el.scrollHeight]));
  assert.equal(initial.undo,1); assert.equal(initial.redo,1); assert.equal(initial.folds,1);
  await page.getByRole("button",{name:"正文转为新侧稿"}).click();
  await page.waitForFunction(()=>document.querySelector(".side-draft-content .cm-editor") && !window.sideFixture.status("main").text);
  const after=await page.evaluate(()=>({main:window.sideFixture.status("main"),side:window.sideFixture.status("side")}));
  console.log("已完成整稿转移", {undo:after.side.undo, redo:after.side.redo, folds:after.side.folds});
  assert.equal(after.main.undo,0); assert.equal(after.main.redo,0); assert.equal(after.main.folds,0);
  assert.deepEqual({...after.side,focus:initial.focus},{...initial});
  try {
    await page.waitForFunction(()=>window.sideFixture.status("main").focus && document.querySelector(".side-draft-content").scrollTop>120);
  } catch(e) {
    console.error("转稿后视口",await page.evaluate(()=>{const el=document.querySelector(".side-draft-content");return {
      focus:document.activeElement?.outerHTML.slice(0,200),top:el.scrollTop,height:el.clientHeight,scrollHeight:el.scrollHeight
    };})); throw e;
  }
  const receivedReading=await page.evaluate(()=>window.sideFixture.reading("side"));
  assert(Math.abs(receivedReading.position-reading.position)<=8, "侧稿首个可见正文行与原阅读位置应一致");
  await page.getByRole("button",{name:"侧稿更多",exact:true}).click();
  await page.getByRole("menuitemcheckbox",{name:"专注",exact:true}).click();
  await page.waitForFunction(position => Math.abs(window.sideFixture.reading("side").position - position) <= 8,receivedReading.position);
  await page.getByRole("button",{name:"退出专注",exact:true}).click();
  await page.waitForFunction(position => Math.abs(window.sideFixture.reading("side").position - position) <= 8,receivedReading.position);
  await page.getByRole("button",{name:"撤回整稿转移"}).click();
  await page.waitForFunction(()=>!document.querySelector(".side-draft-content")&&window.sideFixture.status("main").redo===1);
  assert.deepEqual(await page.evaluate(()=>window.sideFixture.status("main").selection),initial.selection);
  await page.getByRole("button",{name:"正文转为新侧稿"}).click();
  await page.locator(".side-draft-content .cm-editor").waitFor();
  assert(await page.evaluate(()=>window.sideFixture.redo("side")));
  await page.waitForFunction(()=>window.sideFixture.data().state.drafts[0].body.startsWith("版本乙"));
  await page.locator(".workspace .single-view .cm-content").click();
  await page.keyboard.insertText("新写正式稿");
  await page.getByRole("button",{name:"撤回整稿转移"}).click();
  await page.getByRole("region",{name:"恢复两份稿件预览"}).getByText(/新写正式稿/).waitFor();
  await page.locator(".workspace .single-view .cm-content").click();
  await page.keyboard.press("Control+End"); await page.keyboard.insertText("增补");
  await page.getByRole("button",{name:"保留当前正文为新侧稿并恢复"}).click();
  await page.getByRole("alert").filter({hasText:"请核对更新后的预览"}).waitFor();
  const beforeSwap=await page.evaluate(()=>({main:window.sideFixture.status("main"),side:window.sideFixture.status("side")}));
  await page.getByRole("button",{name:"保留当前正文为新侧稿并恢复"}).click();
  await page.waitForFunction(()=>window.sideFixture.status("main").text.startsWith("版本乙") && window.sideFixture.status("side").text==="新写正式稿增补");
  const afterSwap=await page.evaluate(()=>({main:window.sideFixture.status("main"),side:window.sideFixture.status("side")}));
  assert.equal(afterSwap.side.undo,beforeSwap.main.undo); assert.equal(afterSwap.main.undo,beforeSwap.side.undo);
  assert.equal(afterSwap.main.redo,beforeSwap.side.redo); assert.equal(afterSwap.main.folds,beforeSwap.side.folds);
  await page.reload();
  await page.locator(".side-draft-content .cm-editor").waitFor();
  const reopened=await page.evaluate(()=>window.sideFixture.status("side"));
  assert.equal(reopened.undo,0); assert.equal(reopened.redo,0); assert.equal(reopened.text,"新写正式稿增补");
  assert((await page.evaluate(()=>window.sideFixture.status("main").text)).startsWith("版本乙"));
  // With another side draft on screen, the text that just moved is still what opens.
  const openTab=page.getByRole("tab",{selected:true});
  const previousTab=await openTab.innerText();
  await page.getByRole("button",{name:"正文转为新侧稿"}).click();
  await page.waitForFunction(()=>!window.sideFixture.status("main").text && window.sideFixture.status("side").text.startsWith("版本乙"));
  assert.notEqual(await openTab.innerText(),previousTab);
  await page.locator("output").getByText(`全文已移到《${await openTab.innerText()}》`).waitFor();
  await page.getByRole("button",{name:"撤回整稿转移"}).click();
  await page.waitForFunction(()=>window.sideFixture.status("main").text.startsWith("版本乙") && window.sideFixture.status("side").text==="新写正式稿增补");
  assert.equal(await openTab.innerText(),previousTab);
  const grip=page.getByRole("separator",{name:"调整侧稿宽度"});
  await grip.focus(); await page.keyboard.press("ArrowLeft");
  assert.equal(await grip.getAttribute("aria-valuenow"),"358");
  await page.getByRole("button",{name:"收起侧稿"}).click();
  await page.getByRole("button",{name:"打开侧稿",exact:true}).click();
  assert.equal(await grip.getAttribute("aria-valuenow"),"358");
  // One place opens and closes the column, and it slides there and back without squeezing its text.
  const slide=async(presses,gap=0)=>{
    const {x,y,width,height}=await page.locator(".panel-toggle--right").boundingBox();
    await page.mouse.move(x+width/2,y+height/2);
    const frames=page.evaluate(async()=>{
      const seen=[], start=performance.now();
      while(performance.now()-start<650) {
        await new Promise(requestAnimationFrame);
        seen.push({edge:document.querySelector(".workspace").getBoundingClientRect().right,left:document.querySelector(".workspace").getBoundingClientRect().left,
          width:document.querySelector(".side-draft-panel")?.getBoundingClientRect().width,wide:document.documentElement.scrollWidth>innerWidth});
      }
      return seen;
    });
    for(let i=0;i<presses;i++) { await page.mouse.down(); await page.mouse.up(); if(gap) await page.waitForTimeout(gap); }
    return await frames;
  };
  const between=frames=>frames.filter(({edge})=>edge>743 && edge<1099).length;
  await page.locator(".side-draft-content .cm-content").click();
  await page.keyboard.press("Control+End"); await page.keyboard.insertText("边收边存");
  const closing=await slide(1);
  assert(between(closing)>3 && closing.every(frame=>!frame.wide && [undefined,358].includes(frame.width)),JSON.stringify(closing));
  assert.equal(closing.at(-1).edge,1100); assert.equal(await page.locator(".side-draft-panel").count(),0);
  assert(await page.evaluate(()=>window.sideFixture.status("main").focus),"侧稿里写着时收起，光标回到正文");
  assert(between(await slide(1))>3);
  await page.waitForFunction(()=>window.sideFixture.status("side").text.endsWith("边收边存"));
  assert.equal((await slide(3,60)).at(-1).edge,1100);
  await slide(1);
  // The directory still slides while this column is open.
  const directory=page.evaluate(async()=>{
    const seen=new Set(), start=performance.now();
    while(performance.now()-start<400) { await new Promise(requestAnimationFrame); seen.add(Math.round(document.querySelector(".workspace").getBoundingClientRect().left)); }
    return seen.size;
  });
  await page.getByRole("button",{name:"切换目录"}).click(); assert(await directory>4);
  await page.getByRole("button",{name:"切换目录"}).click(); await page.waitForTimeout(300);
  await page.emulateMedia({reducedMotion:"reduce"});
  assert.equal(between(await slide(2,80)),0,"减少动态效果时直接到位");
  await page.emulateMedia({reducedMotion:"no-preference"});
  async function dragDividerTo(x) {
    const bounds=await grip.boundingBox();
    assert(bounds);
    await page.mouse.move(bounds.x+bounds.width/2, bounds.y+bounds.height/2);
    await page.mouse.down();
    await page.mouse.move(x, bounds.y+bounds.height/2, {steps:8});
    await page.mouse.up();
  }
  await dragDividerTo(80);
  const widest=Number(await grip.getAttribute("aria-valuenow"));
  assert.equal(widest, Number(await grip.getAttribute("aria-valuemax")));
  assert(widest>358);
  const panesAreUsable = () => {
    const panes = [".sidebar",".workspace",".side-draft-panel"].map(s => document.querySelector(s));
    return panes.every(el => {
      const rect=el.getBoundingClientRect(), x=rect.x+rect.width/2;
      return !el.inert && rect.width>=60 && rect.top===0 && rect.height===innerHeight &&
        el.contains(document.elementFromPoint(x,innerHeight/2));
    });
  };
  for(const width of [1100,820,475]) {
    await page.setViewportSize({width,height:730});
    await page.waitForFunction(panesAreUsable);
  }
  await page.setViewportSize({width:1100,height:800});
  await page.getByRole("button",{name:"切换目录"}).click();
  assert(await page.locator(".sidebar").evaluate(el=>el.inert));
  await dragDividerTo(55);
  assert(Number(await grip.getAttribute("aria-valuenow"))>widest);
  await page.getByRole("button",{name:"切换目录"}).click();
  await page.waitForFunction(panesAreUsable);
  await context.close();

  const second=await browser.newContext();
  second.setDefaultTimeout(15000);
  const primary=await second.newPage(), peer=await second.newPage();
  primary.on("pageerror",error=>errors.push(error.message));
  await Promise.all([primary.goto(url),peer.goto(url)]);
  await primary.getByText("在旁边写一份侧稿").waitFor();
  // The shortcut sets passages aside; copies go through the right-click menu.
  const copy=async()=>{
    await primary.evaluate(()=>window.sideFixture.range(0,2));
    await primary.locator(".workspace .single-view .cm-line").first().click({button:"right",position:{x:4,y:8}});
    await primary.getByRole("menuitem").first().waitFor();
    const items=await primary.getByRole("menuitem").allTextContents();
    // Once there is a side draft the menu names the one it will land in.
    const names=await primary.evaluate(()=>window.sideFixture.data().state.drafts.map(draft=>`《${draft.name}》`));
    const commands=items.filter(name=>/^(收进|复制到)/.test(name)), target=commands[0]?.replace(/^收进/,"");
    assert.deepEqual(commands,[`收进${target}`,`复制到${target}`]);
    assert.ok(names.length?names.includes(target):target==="侧稿",`${target} / ${names}`);
    await primary.getByRole("menuitem",{name:/^复制到/}).click();
  };
  await copy();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts[0]?.body==="开头");
  await copy();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts[0]?.body==="开头\n\n---\n\n开头");
  await primary.getByRole("button",{name:"侧稿更多"}).click();
  await primary.getByRole("menuitemcheckbox",{name:"复制时插入分隔线"}).click();
  await copy();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts[0].body.endsWith("开头\n开头"));
  await primary.getByRole("button",{name:"新建侧稿",exact:true}).click();
  await primary.getByRole("tab",{name:"草稿 2"}).waitFor();
  await primary.getByRole("button",{name:"收起侧稿"}).click();
  await copy();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts[1].body==="开头");
  assert.equal(await primary.locator(".side-draft-panel").count(),0);
  await primary.locator("output").getByText("选中文字已复制到《草稿 2》").waitFor();
  await primary.getByRole("button",{name:"打开侧稿",exact:true}).click();
  await primary.locator(".side-draft-content .cm-content").click();
  await primary.keyboard.press("Control+h");
  await primary.getByRole("region",{name:"侧稿搜索替换"}).waitFor();
  assert.equal(await primary.getByRole("region",{name:"单篇搜索替换"}).count(),0);
  await primary.keyboard.press("Escape");
  assert.deepEqual(await primary.getByRole("tab").allTextContents(),["草稿 1","草稿 2"]);
  assert.equal(await primary.getByText("全部侧稿",{exact:true}).count(),0);
  assert.equal(await primary.locator(".side-draft-panel .tab__close").count(),2);
  assert.equal(await primary.locator(".side-draft-panel .tab__pin").count(),0);
  await primary.getByRole("button",{name:"侧稿更多",exact:true}).click();
  await primary.getByRole("menuitemcheckbox",{name:"专注",exact:true}).click();
  assert.equal(await primary.locator(".side-draft-panel .single-view--quick").count(),1);
  assert.equal(await primary.locator(".workspace .single-view--quick").count(),0);
  assert.equal(await primary.locator(".side-draft-panel .document-title-row").count(),0);
  await primary.getByRole("tab",{name:"草稿 1",exact:true}).click();
  assert.equal(await primary.locator(".side-draft-panel .single-view--quick").count(),1);
  await primary.waitForFunction(()=>window.sideFixture.status("side").focus);
  await primary.keyboard.press("Control+Tab");
  await primary.getByRole("tab",{name:"草稿 2",selected:true}).waitFor();
  await primary.waitForFunction(()=>window.sideFixture.status("side").focus);
  await primary.keyboard.press("Control+Shift+Tab");
  await primary.getByRole("tab",{name:"草稿 1",selected:true}).waitFor();
  await primary.getByRole("tab",{name:"草稿 2",exact:true}).click({button:"right"});
  await primary.getByRole("menuitem",{name:"改名",exact:true}).click();
  const rename = primary.getByRole("textbox",{name:"侧稿名称"});
  await rename.fill("晚班提纲");
  await rename.press("Enter");
  await primary.getByRole("tab",{name:"晚班提纲",exact:true}).waitFor();
  await primary.getByRole("button",{name:"退出专注",exact:true}).click();
  await primary.getByRole("heading",{name:"晚班提纲"}).waitFor();
  assert.equal(await primary.locator(".side-draft-content").evaluate(el=>el.scrollTop),0);
  await primary.locator(".side-draft-content .cm-content").click();
  await primary.keyboard.press("Control+w");
  await primary.getByRole("tab",{name:"草稿 1",selected:true}).waitFor();
  const archive=primary.getByRole("button",{name:"已关闭的侧稿",exact:true});
  await archive.click();
  await primary.getByRole("menuitem",{name:"晚班提纲",exact:true}).click();
  await primary.getByRole("tab",{name:"晚班提纲",selected:true}).waitFor();
  // Ctrl+Alt+J sets the passage aside: the text stays in the body, hidden, and is shown in the last side draft.
  const main=()=>primary.evaluate(()=>window.sideFixture.status("main").text);
  const settles=(read,expected)=>primary.waitForFunction(([name,text])=>(name==="side" ? window.sideFixture.status("side").text : window.sideFixture.visible())===text,
    [read,expected],{timeout:5000}).catch(async()=>assert.equal(await primary.evaluate(name=>name==="side" ? window.sideFixture.status("side").text : window.sideFixture.visible(),read),expected,
    await primary.locator("output").innerText()));
  const visible=expected=>settles("main",expected), sideText=expected=>settles("side",expected);
  const whole=await main();
  // Reopening a side draft ends with the caret in it.
  await primary.waitForFunction(()=>!document.querySelector(".side-draft-new").disabled && window.sideFixture.status("side").focus);
  await primary.evaluate(()=>window.sideFixture.range(0,2));
  await primary.keyboard.press("Control+Alt+j");
  await visible(whole.slice(3));
  await sideText("开头\n\n开头\n");
  await primary.getByText("选中文字已收进《晚班提纲》").first().waitFor();
  assert.equal(await main(),whole);
  await primary.keyboard.press("Control+z");
  await visible(whole);
  await sideText("开头\n");
  await primary.getByText("已放回正文").first().waitFor();
  await primary.keyboard.press("Control+y");
  await visible(whole.slice(3));
  await sideText("开头\n\n开头\n");
  await primary.getByText("已重新收进《晚班提纲》").first().waitFor();
  // Written in the side draft, the passage changes where it stands. Undoing it there changes it back.
  await primary.locator(".side-draft-content .tr-passage").click();
  await primary.keyboard.press("End");
  await primary.keyboard.type("改过");
  await primary.waitForFunction(()=>window.sideFixture.hidden()[0]==="开头改过");
  await sideText("开头\n\n开头改过\n");
  assert.equal(await main(),"开头改过"+whole.slice(2));
  await primary.keyboard.press("Control+z");
  await primary.waitForFunction(()=>window.sideFixture.hidden()[0]==="开头");
  // Nothing done to the body reaches it: not a line moved past it, nor clearing everything around it.
  await primary.evaluate(()=>window.sideFixture.range(3,3));
  await primary.keyboard.press("Control+a");
  await primary.keyboard.type("重写");
  await visible("重写");
  assert.deepEqual(await primary.evaluate(()=>window.sideFixture.hidden()),["开头"]);
  await primary.keyboard.press("Control+z");
  await visible(whole.slice(3));
  // Its rule leads back to the place, and the caret there shows a mark that opens it again.
  await primary.locator(".side-draft-content .tr-passage-rule__locate").click();
  await primary.waitForFunction(()=>window.sideFixture.status("main").focus);
  await primary.getByRole("button",{name:"收起侧稿"}).click();
  await primary.locator(".workspace .tr-hidden-passage button").click();
  await primary.locator(".side-draft-content .tr-passage-rule").waitFor();
  // Several passages go together, and each to its place in the order of the body.
  const [fold,line,part]=[whole.indexOf("折叠内容"),whole.indexOf("手稿"),whole.lastIndexOf("手稿的")];
  assert.equal(await primary.evaluate(pairs=>window.sideFixture.ranges(pairs),[[part,part+3],[line,line+7]]),2);
  await primary.locator(".workspace .single-view .cm-line",{hasText:"手稿的一行正文"}).first().click({button:"right",position:{x:4,y:8}});
  await primary.getByRole("menuitem",{name:/^收进《/}).click();
  await sideText("开头\n\n开头\n\n手稿的一行正文\n\n手稿的\n");
  await primary.evaluate(([from,to])=>window.sideFixture.range(from,to),[fold,fold+4]);
  await primary.keyboard.press("Control+Alt+j");
  await sideText("开头\n\n开头\n\n折叠内容\n\n手稿的一行正文\n\n手稿的\n");
  // Shown faintly on request, the text is still where it was.
  await primary.getByRole("button",{name:"侧稿更多",exact:true}).click();
  await primary.getByRole("menuitemcheckbox",{name:"在正文里显示收起的段落"}).click();
  await primary.locator(".workspace .cm-line.tr-passage-shown").filter({hasText:"折叠内容"}).waitFor();
  assert.ok(Number(await primary.locator(".workspace .tr-passage-shown").first().evaluate(el=>getComputedStyle(el).opacity))<.7);
  await primary.getByRole("button",{name:"侧稿更多",exact:true}).click();
  await primary.getByRole("menuitemcheckbox",{name:"在正文里显示收起的段落"}).click();
  assert.equal(await primary.locator(".workspace .tr-passage-shown").count(),0);
  // Deleting a passage in the side draft gives it back; only the separate command removes the text.
  await primary.locator(".side-draft-content .tr-passage",{hasText:"折叠内容"}).click({clickCount:3});
  await primary.keyboard.press("Delete");
  await sideText("开头\n\n开头\n\n手稿的一行正文\n\n手稿的\n");
  assert.ok((await primary.evaluate(()=>window.sideFixture.visible())).includes("折叠内容"));
  assert.equal(await main(),whole);
  await primary.locator(".side-draft-content .tr-passage-rule").nth(1).hover();
  await primary.getByRole("button",{name:"从原文删除"}).nth(1).click();
  await sideText("开头\n\n开头\n\n手稿的\n");
  assert.equal(await main(),whole.slice(0,line)+whole.slice(line+8));
  await primary.evaluate(()=>window.sideFixture.range(0,0));
  await primary.keyboard.press("Control+z");
  await primary.waitForFunction(text=>window.sideFixture.status("main").text===text,whole);
  await sideText("开头\n\n开头\n\n手稿的一行正文\n\n手稿的\n");
  for (let left=3; left; left--) {
    await primary.locator(".side-draft-content .tr-passage-rule").first().hover();
    await primary.getByRole("button",{name:"放回正文"}).first().click();
    await primary.waitForFunction(count=>window.sideFixture.hidden().length===count,left-1);
  }
  await visible(whole);
  // Giving a passage back is one step of the body too.
  await primary.evaluate(()=>window.sideFixture.range(0,0));
  await primary.keyboard.press("Control+z");
  await primary.waitForFunction(()=>window.sideFixture.hidden().length===1);
  await sideText("开头\n\n手稿的\n");
  await primary.keyboard.press("Control+y");
  await visible(whole);
  await sideText("开头\n");
  await peer.evaluate(()=>window.sideFixture.remote());
  await primary.getByRole("button",{name:"正文转为新侧稿"}).click();
  await primary.getByRole("alert").filter({hasText:"正文已变化"}).waitFor();
  assert.equal(await primary.evaluate(()=>window.sideFixture.data().body),"另一窗新正文");
  assert.equal(await primary.evaluate(()=>window.sideFixture.data().state.drafts.length),2);
  const add=primary.getByRole("button",{name:"新建侧稿",exact:true});
  const activeTab=primary.getByRole("tab",{selected:true});
  await add.click();
  await primary.getByRole("tab",{name:"草稿 3",selected:true}).waitFor();
  await primary.getByRole("button",{name:"关闭 草稿 3",exact:true}).click();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts.length===2);
  assert.equal(await primary.evaluate(()=>window.sideFixture.data().state.archived.length),0);
  await add.click();
  await primary.getByRole("tab",{name:"草稿 3",selected:true}).waitFor();
  const archivedName=await activeTab.innerText();
  await primary.locator(".side-draft-content .cm-content").click();
  await primary.keyboard.insertText("岸");
  await primary.keyboard.press("Control+z");
  await primary.keyboard.press("Control+w");
  await primary.waitForFunction(()=>window.sideFixture.data().state.archived.length===1);
  await archive.click();
  const archivedEntry=primary.getByRole("menuitem",{name:archivedName,exact:true});
  await archivedEntry.click({button:"right"});
  await primary.getByRole("menuitem",{name:/删除/}).click();
  const deletion=primary.getByRole("dialog",{name:/删除/});
  await deletion.getByRole("button",{name:"取消",exact:true}).click();
  assert.equal(await primary.evaluate(()=>window.sideFixture.data().state.archived.length),1);
  if (!(await archivedEntry.isVisible())) await archive.click();
  await archivedEntry.click();
  await primary.getByRole("tab",{name:archivedName,selected:true}).waitFor();
  assert.equal(await primary.evaluate(()=>window.sideFixture.status("side").text),"");
  await primary.getByRole("tab",{name:"草稿 1",exact:true}).click({button:"right"});
  await primary.getByRole("menuitem",{name:/删除/}).click();
  await deletion.getByRole("button",{name:"删除",exact:true}).click();
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts.length===2);
  assert.equal(await activeTab.innerText(),archivedName);
  await primary.getByRole("button",{name:`关闭 ${archivedName}`,exact:true}).click();
  await archive.click();
  await archivedEntry.click({button:"right"});
  await primary.getByRole("menuitem",{name:/删除/}).click();
  await deletion.getByRole("button",{name:"删除",exact:true}).click();
  await primary.waitForFunction(()=>window.sideFixture.data().state.archived.length===0);
  await add.click();
  const created=primary.locator(".side-draft-toolbar [role=tab][aria-selected=true]");
  await primary.waitForFunction(()=>window.sideFixture.data().state.drafts.length===2);
  await created.click({button:"right"});
  await primary.getByRole("menuitem",{name:"改名",exact:true}).click();
  const pendingTitle=primary.getByRole("textbox",{name:"侧稿名称"});
  await pendingTitle.fill("只命名的空稿");
  await pendingTitle.press("Control+w");
  await archive.click();
  await primary.getByRole("menuitem",{name:"只命名的空稿",exact:true}).click();
  await primary.getByRole("tab",{name:"只命名的空稿",selected:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log("Edge 编辑器通过整稿历史交接、窄窗三栏、摘录、冲突、关闭与重开、空稿判定和两个删除入口。");
} finally {
  await browser?.close(); server.close();
}
