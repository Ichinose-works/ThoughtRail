// Explicitly isolated native acceptance helper. The remote-debugging port is
// enabled uniformly through the isolated launcher's environment, never the shipped app.
// Prepare the synthetic fixture with window_sessions::tests::prepare_session_acceptance_libraries.
// Pass THOUGHTRAIL_SESSION_JOURNAL from the host's LocalAppData registry path.
import {createRequire} from "node:module";
import {readFile,writeFile} from "node:fs/promises";
import path from "node:path";
import assert from "node:assert/strict";
const require=createRequire(import.meta.url),{chromium}=require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE||"playwright");
const root=path.resolve("src-tauri/target/m25-evidence"), fixture=JSON.parse(await readFile(path.join(root,"native/fixture.json"),"utf8"));
const mode=process.argv[2]||"inspect";
const browser=await chromium.connectOverCDP("http://127.0.0.1:9325");
const all=()=>browser.contexts().flatMap(context=>context.pages()).filter(page=>page.url().startsWith("http://tauri.localhost"));
const context=page=>page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("get_window_library_context"));
for(const page of all()){
 const ctx=await context(page);assert.ok(fixture.some(item=>item.libraryId===ctx.libraryId),"only isolated libraries may be exercised");
}
const main=all().find(page=>new URL(page.url()).pathname==="/")??all()[0];
if(mode==="extended-state"){
 const pages=await Promise.all(all().map(async page=>({page,ctx:await context(page)})));
 const other=pages.find(({ctx})=>ctx.libraryId===fixture[1].libraryId).page;
 if(await other.getByRole("button",{name:"关闭设置",exact:true}).count())await other.getByRole("button",{name:"关闭设置",exact:true}).click();
 await other.locator(".flow-scroll").evaluate(element=>{element.scrollTop=650; element.dispatchEvent(new Event("scroll"));});
 await other.waitForTimeout(1000);
 await other.getByRole("button",{name:"历史",exact:true}).click();
 const editing=pages.find(({page,ctx})=>page!==main&&ctx.libraryId===fixture[0].libraryId).page;
 const documentId=fixture[0].ids[3];
 await editing.locator(`.sidebar-library [data-reorder-id="${documentId}"]`).first().click({button:"right"});
 await editing.getByRole("menuitem",{name:"修改标题",exact:true}).click();
 await editing.getByRole("textbox",{name:"侧栏文档标题",exact:true}).fill("侧栏尚未确认标题");
 await other.waitForTimeout(1500);
 const journal=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 const records=Object.values(journal.windows);
 assert.ok(records.some(record=>record.payload.panels.historyId));
 assert.ok(records.some(record=>record.payload.sidebarNameDrafts.some(draft=>draft.value==="侧栏尚未确认标题"&&draft.location)));
 const flow=records.find(record=>record.libraryId===fixture[1].libraryId).payload.sidebar.workspace.flowAnchor;
 assert.ok(flow&&flow.anchor,"live flow anchor is captured without requiring a React render");
 console.log("Prepared history dialog, live flow scroll anchor and unconfirmed sidebar title for native-close restore.");
 process.exit(0);
}
if(mode==="features"){
 const id=fixture[0].ids[0];
 const docs=()=>main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("list_documents"));
 const folders=()=>main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("list_folders"));
 const row=documentId=>main.locator(`.sidebar-library [data-reorder-id="${documentId}"] .document-row__main`).first();
 const wait=()=>main.waitForTimeout(700);
 if(await main.getByRole("button",{name:"清除搜索",exact:true}).count())await main.getByRole("button",{name:"清除搜索",exact:true}).click();
 const expand=main.locator(".sidebar-library").getByRole("button",{name:/^展开全部/});
 if(await expand.count())await expand.first().click();
 await row(id).click();await main.locator(".cm-content").click();
 const body=await main.locator(".cm-content").textContent();
 await main.keyboard.press("Control+Shift+Enter");await wait();
 const completed=(await docs()).find(doc=>doc.id===id), resolved=(await folders()).find(folder=>folder.id===completed.folderId);
 assert.equal(resolved.name,"已解决");assert.equal(await main.locator(".cm-content").textContent(),body);
 await main.keyboard.press("Control+Shift+Z");await wait();
 assert.equal((await docs()).find(doc=>doc.id===id).folderId,"inbox");
 await row(id).click({button:"right"});
 await main.getByRole("menuitem",{name:"更多",exact:true}).click();
 await main.getByRole("menuitem",{name:"新建文件夹并放入此文档…",exact:true}).click();
 await main.locator(".ask-dialog input").fill("M25 收纳文件夹");await main.keyboard.press("Enter");await wait();
 const collected=(await docs()).find(doc=>doc.id===id), folder=(await folders()).find(folder=>folder.id===collected.folderId);
 assert.equal(folder.name,"M25 收纳文件夹");assert.ok(await main.getByRole("button",{name:"M25 收纳文件夹，已展开",exact:true}).isVisible());
 await main.locator(".cm-content").click();await main.keyboard.press("Control+Shift+Z");await wait();
 assert.equal((await docs()).find(doc=>doc.id===id).folderId,"inbox");assert.ok(!(await folders()).some(item=>item.id===folder.id));
 await main.locator('.sidebar-library .sidebar-label').click({button:"right",position:{x:80,y:10}});
 await main.getByRole("menuitem",{name:/^(在此处)?新建文件夹…$/}).click();
 await main.locator(".ask-dialog input").fill("M25 空白新建");await main.keyboard.press("Enter");await wait();
 assert.ok((await folders()).some(folder=>folder.name==="M25 空白新建"));
 await row(fixture[0].ids[0]).click();
 await row(fixture[0].ids[2]).hover();await main.keyboard.down("Alt");await wait();
 assert.match(await main.locator(".cm-content").textContent(),/库甲 文档 3/);
 await main.keyboard.up("Alt");await wait();
 assert.match(await main.locator(".cm-content").textContent(),/库甲 文档 1/);
 await row(fixture[0].ids[0]).click();await row(fixture[0].ids[2]).click({modifiers:["Shift"]});await wait();
 const journal=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 const selected=Object.values(journal.windows).find(record=>record.payload.selection.ids.includes(id));
 assert.equal(selected.payload.selection.ids.length,3);
 await writeFile(path.join(root,"native-features-pass.json"),JSON.stringify({complete:true,editorToastUndo:true,collectAndUndo:true,blankFolder:true,stationaryHover:true,rangeSelection:selected.payload.selection.ids},null,2));
 console.log("PASS: Complete shortcut, editor-focused file undo, collect-and-reveal with undo, blank-area folder creation, stationary hover preview, Shift range selection.");
 process.exit(0);
}
if(mode==="crash-body"){
 const documents=await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("list_documents"));
 const original=documents.find(document=>document.id===fixture[0].ids[3]);
 assert.ok(original);
 await main.locator(".cm-content").click();await main.keyboard.press("Control+End");
 await main.keyboard.insertText("\nM25 CRASH PENDING BODY");
 await main.waitForTimeout(1800);
 const journal=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 const pending=Object.values(journal.windows).flatMap(record=>record.payload.bodies).find(body=>body.body.includes("M25 CRASH PENDING BODY"));
 assert.ok(pending,"unsaved body must reach the separate journal before crash injection");
 await writeFile(path.join(root,"native-crash-before.json"),JSON.stringify({original,pending,journal},null,2));
 console.log("PASS: unsaved body safely journaled while synthetic database is write-locked");
 process.exit(0);
}
if(mode==="verify-crash"){
 const before=JSON.parse(await readFile(path.join(root,"native-crash-before.json"),"utf8"));
 const documents=await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("list_documents"));
 assert.equal(documents.find(document=>document.id===before.original.id).body,before.original.body,"authoritative original must stay unchanged");
 const copies=documents.filter(document=>document.id!==before.original.id&&document.body===before.pending.body);
 assert.equal(copies.length,1);assert.match(copies[0].title,/恢复副本/);
 await main.waitForTimeout(1200);
 const after=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 assert.equal(all().length,3);assert.deepEqual(Object.keys(after.windows),Object.keys(before.journal.windows));
 for(const [id,record] of Object.entries(before.journal.windows)){
  assert.deepEqual(after.windows[id].payload.temporaryIds,record.payload.temporaryIds);
  assert.deepEqual(after.windows[id].payload.placement,record.payload.placement);
 }
 assert.equal(after.windows[Object.keys(before.journal.windows)[0]].payload.sidebar.workspace.activeDocumentId,copies[0].id);
 await writeFile(path.join(root,"native-crash-after.json"),JSON.stringify({copyId:copies[0].id,originalUnchanged:true,after},null,2));
 console.log("PASS: forced process exit restored all three windows, temporary identity and positions; unsaved body recovered as one separate copy, original unchanged.");
 process.exit(0);
}
if(mode==="state"){
 assert.equal(all().length,3);
 const pages=await Promise.all(all().map(async page=>({page,ctx:await context(page)})));
 const child=pages.find(({page,ctx})=>page!==main&&ctx.libraryId===fixture[0].libraryId).page;
 const other=pages.find(({ctx})=>ctx.libraryId===fixture[1].libraryId).page;
 await child.getByRole("button",{name:"新建空白想法",exact:true}).click();
 await child.locator(".cm-content").waitFor();
 await main.locator(".cm-content").click();
 await main.keyboard.press("Control+End");
 await main.keyboard.press("Shift+ArrowLeft");
 if(!await main.getByRole("textbox",{name:"搜索想法",exact:true}).count()) await main.getByRole("button",{name:"搜索资料库",exact:true}).click();
 await main.getByRole("textbox",{name:"搜索想法",exact:true}).fill("独立");
 await main.getByRole("combobox",{name:"搜索字段",exact:true}).selectOption("body");
 if(!await other.locator('.app-settings-backdrop').count()) {
  await other.getByRole("button",{name:"一图流",exact:true}).click();
  await other.getByRole("button",{name:"设置",exact:true}).click();
 }
 await other.evaluate(()=>window.__TAURI_INTERNALS__.invoke("plugin:window|maximize"));
 await child.locator('[title="双击修改标题"]').first().dblclick();
 await child.getByRole("textbox",{name:"文档标题",exact:true}).fill("尚未确认的临时标题");
 await main.waitForTimeout(1600);
 const journal=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 const records=Object.values(journal.windows);
 assert.equal(records.length,3);
 assert.ok(records.some(record=>record.payload.temporaryIds.length>=1));
 assert.ok(records.some(record=>record.payload.titleDrafts.some(draft=>draft.value==="尚未确认的临时标题")));
 assert.ok(records.some(record=>record.payload.search.query==="独立"&&record.payload.search.fields==="body"));
 assert.ok(records.some(record=>record.payload.dialogs.settings&&record.payload.presentation.maximized));
 await writeFile(path.join(root,"native-session-before.json"),JSON.stringify(journal,null,2));
 console.log("Prepared three real windows: blank temporary draft, unsubmitted title, search, caret, flow, dialog and maximized state.");
}
if(mode==="verify-restored"){
 await main.waitForTimeout(1600);
 const before=JSON.parse(await readFile(path.join(root,"native-session-before.json"),"utf8"));
 const after=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 assert.equal(all().length,3);assert.deepEqual(Object.keys(after.windows),Object.keys(before.windows));
 for(const [id,record] of Object.entries(before.windows)){
  const restored=after.windows[id];
  assert.equal(restored.libraryId,record.libraryId);
  for(const field of ["temporaryIds","titleDrafts","search","dialogs","presentation","previewId"])
   assert.deepEqual(restored.payload[field],record.payload[field],`${id} ${field}`);
  for(const field of ["activeDocumentId","pinnedIds","viewMode","sidebarHidden","sidebarWidth"])
   assert.deepEqual(restored.payload.sidebar.workspace[field],record.payload.sidebar.workspace[field],`${id} ${field}`);
  assert.deepEqual(restored.payload.placement,record.payload.placement,`${id} geometry`);
 }
 assert.ok(await Promise.any(all().map(async page=>{if(await page.getByRole("textbox",{name:"文档标题",exact:true}).inputValue({timeout:2000})!=="尚未确认的临时标题")throw Error("title");return true;})));
 await writeFile(path.join(root,"native-session-after.json"),JSON.stringify(after,null,2));
 console.log("PASS: Three windows across two libraries restored with exact session IDs, bounds, blank temporary draft, unsubmitted title, search, tabs, mode, dialog and maximize state.");
}
if(mode==="probe"){
 console.log(await main.evaluate(async()=>{
  const invoke=window.__TAURI_INTERNALS__.invoke;
  const receipt=await invoke("open_workspace_window",{input:{width:1000,height:700}});
  const size=await invoke("plugin:window|inner_size",{label:receipt.label}).catch(String);
  const position=await invoke("plugin:window|outer_position",{label:receipt.label}).catch(String);
  const shown=await invoke("plugin:window|show",{label:receipt.label}).catch(String);
  return {receipt,size,position,shown,last:await invoke("is_last_app_window")};
 }));
 await main.waitForTimeout(2000);
}
if(mode==="prepare"){
 assert.equal(all().length,1,"prepare only a fresh native instance");
 await main.evaluate(async({first,second})=>{
  await window.__TAURI_INTERNALS__.invoke("open_workspace_window",{input:{initialDocumentId:first.ids[1],width:1100,height:760,x:220,y:100}});
  await window.__TAURI_INTERNALS__.invoke("open_workspace_window",{input:{startupArguments:["ThoughtRail","--library-path",second.root],width:1050,height:720,x:300,y:160}});
 },{first:fixture[0],second:fixture[1]});
 await main.waitForTimeout(2200);
}
if(mode==="os-close-all"){
 const before=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 assert.equal(Object.keys(before.windows).length,all().length);
 await writeFile(path.join(root,"native-before-system-close.json"),JSON.stringify(before,null,2));
 await Promise.all(all().map(page=>page.evaluate(()=>window.__TAURI_INTERNALS__.invoke("plugin:window|close"))));
 console.log("Requested concurrent native per-window closes (OS close route)");process.exit(0);
}
if(mode==="verify-system-close"){
 await main.waitForTimeout(1400);
 const before=JSON.parse(await readFile(path.join(root,"native-before-system-close.json"),"utf8"));
 const after=JSON.parse(await readFile(process.env.THOUGHTRAIL_SESSION_JOURNAL,"utf8"));
 assert.deepEqual(Object.keys(after.windows),Object.keys(before.windows));
 assert.equal(all().length,Object.keys(before.windows).length);
 const initial=JSON.parse(await readFile(path.join(root,"native-session-before.json"),"utf8"));
 const single=JSON.parse((await readFile(path.join(root,"native-after-single-close.json"),"utf8")).replace(/^\uFEFF/,""));
 const removed=Object.keys(initial.windows).filter(id=>!single.windows[id]);
 assert.equal(removed.length,1);
 assert.ok(!after.windows[removed[0]],"previously individually closed window stays closed");
 for(const [id,record] of Object.entries(before.windows)){
  for(const field of ["temporaryIds","titleDrafts","sidebarNameDrafts","search","dialogs","panels","presentation","placement"])
   assert.deepEqual(after.windows[id].payload[field],record.payload[field],`${id} ${field}`);
  if(record.payload.sidebar.workspace.viewMode==="flow")assert.deepEqual(after.windows[id].payload.sidebar.workspace.flowAnchor,record.payload.sidebar.workspace.flowAnchor,`${id} flow scroll`);
 }
 assert.ok((await Promise.all(all().map(page=>page.locator(".history-view").count()))).some(Boolean));
 assert.ok(await Promise.any(all().map(async page=>{assert.equal(await page.getByRole("textbox",{name:"侧栏文档标题",exact:true}).inputValue({timeout:2000}),"侧栏尚未确认标题");return true;})));
 await writeFile(path.join(root,"native-after-system-close.json"),JSON.stringify(after,null,2));
 console.log(`PASS: ${all().length} windows restored after native per-window close requests; individual close stayed removed.`);
 process.exit(0);
}
if(mode==="close-all"){
 await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke("close_all_windows"));
 console.log("Requested safe close of all isolated windows");process.exit(0);
}
const data=[];
for(const page of all()){
 const ctx=await context(page);
 data.push({context:ctx,url:page.url(),ui:await page.evaluate(()=>({
  title:document.title,mode:document.querySelector('.app-shell')?.getAttribute('data-view'),
  buttons:[...document.querySelectorAll('button')].slice(0,65).map(button=>({text:button.textContent,title:button.title,aria:button.getAttribute('aria-label')})),
  inputs:[...document.querySelectorAll('input')].map(input=>({placeholder:input.placeholder,aria:input.getAttribute('aria-label'),value:input.value})),
  tabs:[...document.querySelectorAll('[role=tab]')].map(tab=>tab.textContent),body:document.querySelector('.cm-content')?.textContent,
  editor:[...document.querySelector('.markdown-editor')?.attributes??[]].map(attr=>[attr.name,attr.value]),
  alerts:[...document.querySelectorAll('[role=alert]')].map(element=>element.textContent)
 }))});
}
await writeFile(path.join(root,`native-${mode}.json`),JSON.stringify(data,null,2));
console.log(JSON.stringify(data.map(item=>({library:item.context.libraryName,url:item.url,mode:item.ui.mode,tabs:item.ui.tabs,inputs:item.ui.inputs,alerts:item.ui.alerts}))));
process.exit(0);
