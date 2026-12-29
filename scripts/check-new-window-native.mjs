// Windows WebView2 regression: scripts/launch-dev.ps1 -Inspect, then this script.
// Delays one real list response across a real create, without modifying its data.
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
const mode = process.argv[2] || 'verify';
assert.ok(['reproduce', 'verify', 'close'].includes(mode));
const fixture = JSON.parse(await readFile('.local/acceptance/fixture.json', 'utf8'));
assert.equal(fixture.synthetic, true);
const normal = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
assert.equal(normal(fixture.vault), normal('.local/acceptance/M18 资源与一图流.idea-vault'));
const manifest = JSON.parse(await readFile(path.join(fixture.vault, 'manifest.json'), 'utf8'));
const browser = await chromium.connectOverCDP('http://127.0.0.1:9326');
const pages = () => browser.contexts().flatMap(c => c.pages()).filter(p => p.url().startsWith('http://tauri.localhost'));
const main = pages().find(p => p.url() === 'http://tauri.localhost/');
assert.ok(main);
const invoke = (page, command, args = {}) => page.evaluate(({command,args}) => window.__TAURI_INTERNALS__.invoke(command,args), {command,args});
const runtime = (await invoke(main, 'diagnostics_index')).currentSession;
assert.equal(runtime.appIdentifier, 'com.thoughtrail.development');
async function guard(page) {
  const ctx = await invoke(page, 'get_window_library_context');
  assert.equal(ctx.libraryId, manifest.vaultId);
  assert.equal(normal(ctx.libraryPath), normal(fixture.vault));
}
await Promise.all(pages().map(guard));
console.log(`Verified isolated process ${runtime.processId}`);
if (mode === 'close') { await invoke(main, 'close_all_windows'); process.exit(0); }
const output = `output/playwright/new-window-${mode}`;
await mkdir(output, {recursive:true});
await main.context().addInitScript(({ libraryId }) => {
  if (window.__newWindowRace) return;
  const original = window.fetch.bind(window);
  let armed = false, intercepted = false;
  let captured, release;
  const capture = new Promise(resolve => { captured = resolve; });
  const hold = new Promise(resolve => { release = resolve; });
  // A failed/aborted test must not leave a live test window waiting forever.
  setTimeout(() => release(), 30000);
  window.__newWindowRace = { release, createdId: null, captured: false };
  window.fetch = async (url, options) => {
    const command = new URL(String(url)).pathname.slice(1);
    if (command === 'create_document' && !intercepted) {
      const api = window.__TAURI_INTERNALS__;
      const ctx = await api.invoke('get_window_library_context');
      if (ctx.libraryId !== libraryId) throw new Error('Wrong test library');
      armed = true;
      window.dispatchEvent(new Event('focus'));
      await Promise.race([capture, new Promise((_, reject) => setTimeout(() => reject(new Error('No refresh captured')), 10000))]);
      const response = await original(url,options);
      window.__newWindowRace.createdId = (await response.clone().json()).id;
      return response;
    }
    if (command === 'list_documents' && armed && !intercepted) {
      intercepted = true;
      const response = await original(url,options);
      // Consume the real result before creation; release only the same bytes.
      const body = await response.arrayBuffer();
      const held = new Response(body,{status:response.status,headers:response.headers});
      window.__newWindowRace.captured = true;
      captured();
      await hold;
      return held;
    }
    return original(url,options);
  };
}, { libraryId: manifest.vaultId });

async function newWindow(open) {
  const previous = new Set(pages());
  await open();
  let page;
  for (let attempt=0; attempt<100 && !page; attempt++) {
    page = pages().find(p => !previous.has(p));
    if (!page) await new Promise(resolve => setTimeout(resolve,100));
  }
  assert.ok(page,'New WebView appeared');
  page.setDefaultTimeout(15000);
  await page.waitForFunction(() => Boolean(window.__newWindowRace?.createdId));
  await guard(page);
  await page.locator('.single-view .cm-content').waitFor();
  const id = await page.evaluate(() => window.__newWindowRace.createdId);
  await page.evaluate(() => window.__newWindowRace.release());
  console.log(`Released old snapshot for ${id}`);
  return {page,id};
}
async function open({multiTab=false,folderId='inbox',create=true}={}) {
  const windowId=crypto.randomUUID();
  await main.evaluate(({windowId,libraryId,multiTab,folderId})=>{
    const state=JSON.parse(localStorage.getItem(`thoughtrail.sidebar.expansion.v1:${libraryId}`)).state;
    Object.assign(state.workspace,{activeFolderId:folderId,newDocumentFolderId:folderId,activeDocumentId:null,pinnedIds:[],sidebarHidden:true,viewMode:'single'});
    Object.assign(state.workspace.display,{multiTabEnabled:multiTab,quickIdeaMode:true});
    localStorage.setItem(`thoughtrail.sidebar.initial.v1:${windowId}`,JSON.stringify({version:1,libraryId,createdAt:Date.now(),state}));
  },{windowId,libraryId:manifest.vaultId,multiTab,folderId});
  return invoke(main,'open_workspace_window',{input:{windowId,newDocument:create,initialDocumentId:null,width:1120,height:805,
    ...(create?{}:{startupArguments:['ThoughtRail','--folder-path=M26 导航与整理','--mode=quick','--sidebar=hide']})}});
}
const results=[];
const samples=JSON.parse(await readFile('.local/acceptance/m26-samples.json','utf8'));
for(let i=0;i<(mode==='reproduce'?1:4);i++) {
  const folderId=i%2?samples.parent:'inbox',multiTab=i>=2;
  const {page,id}=await newWindow(()=>open({folderId,multiTab}));
  if(mode==='reproduce') {
    await page.getByRole('heading',{name:/还没有文档/}).waitFor();
    assert.equal(await page.locator('.single-view .cm-content').count(),0);
    results.push({id,blank:true,text:await page.locator('[role=status]').innerText()});
  } else {
    await page.waitForTimeout(700);
    assert.equal(await page.locator('.single-view .cm-content').count(),1,'New document remains selected after old response');
    const body=`新窗口时序回归 ${i+1}`;
    await page.locator('.single-view .cm-content').fill(body);
    await page.waitForFunction(async ({id,body}) => (await window.__TAURI_INTERNALS__.invoke('get_active_document',{input:{id}})).body === body,{id,body});
    assert.equal((await invoke(page,'get_active_document',{input:{id}})).folderId,folderId);
    results.push({id,body,editor:true,folderId,multiTab});
  }
  await page.screenshot({path:`${output}/window-${i+1}.png`});
  await writeFile(`${output}/result.json`,JSON.stringify({mode,runtime,libraryId:manifest.vaultId,results},null,2));
}
if(mode==='verify') {
  const before=new Set(pages());
  await open({create:false,folderId:samples.parent});
  let empty;
  for(let i=0;i<100&&!empty;i++) { empty=pages().find(p=>!before.has(p)); if(!empty)await new Promise(r=>setTimeout(r,100)); }
  assert.ok(empty);
  await empty.getByRole('heading',{name:'尚未打开文档',exact:true}).waitFor();
  await guard(empty);
  const {page,id}=await newWindow(()=>empty.getByRole('button',{name:'新建想法',exact:true}).click());
  await page.waitForTimeout(700);
  assert.equal(await page.locator('.single-view .cm-content').count(),1);
  assert.equal((await invoke(page,'get_active_document',{input:{id}})).folderId,samples.parent);
  results.push({id,quickCapture:true,editor:true,folderId:samples.parent});
  await page.screenshot({path:`${output}/quick-capture.png`});
}
await writeFile(`${output}/result.json`,JSON.stringify({mode,runtime,libraryId:manifest.vaultId,results},null,2));
console.log(JSON.stringify({mode,results}));
process.exit(0);
