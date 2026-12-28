// Windows WebView2 acceptance. Launch scripts/launch-dev.ps1 -Inspect first.
// Only the explicitly marked M18 synthetic library and isolated app are accepted.
import { createRequire } from 'node:module';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.THOUGHTRAIL_PLAYWRIGHT_MODULE || 'playwright');
const mode = process.argv[2] || 'features';
assert.ok(['prepare', 'features', 'flow', 'agent', 'aggregate', 'followup', 'close'].includes(mode));
const fixture = JSON.parse(await readFile('.local/acceptance/fixture.json', 'utf8'));
assert.equal(fixture.synthetic, true);
const normal = value => path.resolve(value.replace(/^\\\\\?\\/, '')).toLowerCase();
assert.equal(normal(fixture.vault), normal('.local/acceptance/M18 资源与一图流.idea-vault'));
const manifest = JSON.parse(await readFile(path.join(fixture.vault, 'manifest.json'), 'utf8'));
const b = await chromium.connectOverCDP('http://127.0.0.1:9326');
const pages = () => b.contexts().flatMap(c => c.pages()).filter(page => page.url().startsWith('http://tauri.localhost'));
const p = pages().find(page => page.url() === 'http://tauri.localhost/');
assert.ok(p, 'Isolated main WebView was not found');
p.setDefaultTimeout(10000);
const invoke = (command, args = {}) => p.evaluate(({command, args}) => window.__TAURI_INTERNALS__.invoke(command, args), {command, args});
for (const page of pages()) {
  const ctx = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('get_window_library_context'));
  assert.equal(ctx.libraryId, manifest.vaultId);
  assert.equal(normal(ctx.libraryPath), normal(fixture.vault));
}
assert.equal((await invoke('diagnostics_index')).currentSession.appIdentifier, 'com.thoughtrail.development');
await mkdir('src-tauri/target/m26-evidence', { recursive: true });
const cli = request => {
  const result = JSON.parse(execFileSync(path.resolve('src-tauri/target/debug/thoughtrail-agent.exe'), ['--library', fixture.vault], {input: JSON.stringify(request), encoding: 'utf8', windowsHide: true}));
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.result;
};
if (mode === 'close') { await invoke('close_all_windows'); process.exit(0); }
if (mode === 'prepare') {
let snapshot=cli({command:'snapshot'});
let parent=snapshot.structure.folders.find(f=>f.name==='M26 导航与整理')?.id;
let setup;
if(!parent){
 parent=crypto.randomUUID();const childA=crypto.randomUUID(),childB=crypto.randomUUID(),aggregate=crypto.randomUUID(),aggChild=crypto.randomUUID();
 cli({command:'apply',expectedRevision:snapshot.revision,operations:[
 {action:'createFolder',space:'library',id:parent,name:'M26 导航与整理'},
 {action:'createFolder',space:'library',id:childA,parentId:parent,name:'子文件夹甲'},
 {action:'createFolder',space:'library',id:childB,parentId:parent,name:'子文件夹乙'},
 {action:'createFolder',space:'aggregate',id:aggregate,name:'M26 总集整理'},
 {action:'createFolder',space:'aggregate',id:aggChild,parentId:aggregate,name:'M26 总集子文件夹'}]});
 const bodies=['M26 导航甲\n'+Array.from({length:110},(_,i)=>`第 ${i+1} 段：观察返回时的阅读位置。中文 ABCDE，保持原来的滚动位置。`).join('\n'),
 'M26 导航乙\n/*多行斜体\n\n第二段斜体*/\n\n---\n\n导航跳转、文件操作撤销和手动排序样本。',
 'M26 导航丙\n## 图片、文件、脚注\n'+snapshot.documents.find(d=>d.body.includes('M18 样本 34')).body];
 const docs=[];
 for(let i=0;i<bodies.length;i++) {const d=await invoke('create_document',{input:{body:bodies[i],folderId:parent}});docs.push(d.id);await invoke('apply_manual_title',{input:{documentId:d.id,title:['导航甲｜长正文','导航乙｜格式与撤销','导航丙｜图片文件脚注'][i]}});}
 snapshot=cli({command:'snapshot'});
 cli({command:'apply',expectedRevision:snapshot.revision,operations:[...docs.map(id=>({action:'moveDocument',space:'aggregate',id,folderId:aggregate})),
 {action:'reorder',space:'library',parentId:parent,items:[{kind:'document',id:docs[0]},{kind:'folder',id:childA},{kind:'document',id:docs[1]},{kind:'folder',id:childB},{kind:'document',id:docs[2]}]},
 {action:'reorder',space:'aggregate',parentId:aggregate,items:[{kind:'document',id:docs[0]},{kind:'folder',id:aggChild},{kind:'document',id:docs[1]},{kind:'document',id:docs[2]}]}]});
 setup={parent,childA,childB,aggregate,aggChild,docs};
 await writeFile('.local/acceptance/m26-samples.json',JSON.stringify(setup,null,2));
}else setup=JSON.parse(await readFile('.local/acceptance/m26-samples.json','utf8'));

await p.waitForTimeout(2600); console.log(JSON.stringify(setup)); process.exit(0);
}
const samples = JSON.parse(await readFile('.local/acceptance/m26-samples.json', 'utf8'));
if (mode === 'followup') {
  const errors = []; p.on('pageerror', error => errors.push(error.message));
  const closeSettings = p.getByRole('button', { name: '关闭设置', exact: true });
  if (await closeSettings.count()) await closeSettings.click();
  const header = p.locator('.sidebar-header-row');
  assert.equal(await header.locator('.document-navigation').count(), 1);
  assert.equal(await p.locator('.workspace-toolbar .document-navigation').count(), 0);
  const navigation = await header.locator('.document-navigation').boundingBox();
  const brand = await header.locator('.brand').boundingBox();
  const sidebar = await p.locator('.sidebar').boundingBox();
  assert.ok(navigation.x >= brand.x + brand.width && navigation.x + navigation.width <= sidebar.x + sidebar.width);
  await p.getByRole('button', { name: '隐藏目录', exact: true }).click();
  assert.equal(await p.locator('.workspace-toolbar .document-navigation').count(), 1);
  await p.getByRole('button', { name: '显示目录', exact: true }).click();
  await p.getByRole('button', { name: '单篇', exact: true }).click();
  const folder = p.locator(`.sidebar-library [data-reorder-id="${samples.parent}"] .folder-row`).first();
  if (await folder.getAttribute('aria-expanded') !== 'true') await folder.click();
  const open = async (id, marker) => {
    await p.locator(`.sidebar-library [data-reorder-id="${id}"] .document-row__main`).first().click();
    await p.waitForFunction(marker => document.querySelector('.single-view .cm-content')?.textContent.includes(marker), marker);
  };
  await open(samples.docs[0], 'M26 导航甲');
  await open(samples.docs[1], 'M26 导航乙');
  await header.getByRole('button', { name: '返回上一文档', exact: true }).click();
  await p.waitForFunction(() => document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航甲'));
  await p.keyboard.press('Alt+ArrowRight');
  await p.waitForFunction(() => document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航乙'));
  await open(samples.docs[2], 'M26 导航丙');
  const image = p.locator('.single-view .tr-image-preview img').first();
  await image.scrollIntoViewIfNeeded();
  const imageBox = await image.boundingBox();
  const blockBox = await p.locator('.single-view .tr-image-block').first().boundingBox();
  assert.ok(blockBox.x + blockBox.width - imageBox.x - imageBox.width > 50, 'Image has actual blank space alongside it');
  await p.mouse.click(imageBox.x + imageBox.width + 35, imageBox.y + Math.min(imageBox.height / 2, 100));
  await p.waitForTimeout(400);
  const caret = await p.evaluate(() => {
    const selection = window.getSelection(), node = selection?.focusNode;
    const line = (node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement)?.closest('.cm-line');
    if (!line || !node) return null;
    const prefix = document.createRange(); prefix.selectNodeContents(line); prefix.setEnd(node, selection.focusOffset);
    return { text: line.textContent, offset: prefix.toString().length, collapsed: selection.isCollapsed };
  });
  assert.ok(caret?.text.includes('!['), JSON.stringify(caret));
  assert.equal(caret.offset, caret.text.length, 'Native image blank click puts caret at syntax end');
  assert.equal(caret.collapsed, true);
  await p.screenshot({ path: 'src-tauri/target/m26-evidence/followup-navigation.png' });
  await p.getByRole('button', { name: /^设置/ }).click();
  await p.locator('.settings-section-row', { hasText: 'AI 与提示词' }).click();
  const warning = p.locator('.warning-notice[aria-label="AI 配置与连接"]');
  if (await warning.locator('button', { hasText: '恢复提醒' }).count()) {
    await p.locator('.warning-notices__ignored summary').click();
    await warning.getByRole('button', { name: /恢复提醒/ }).click();
  }
  assert.ok((await warning.innerText()).includes('选择模型'));
  const cause = await warning.locator('p').innerText();
  await p.screenshot({ path: 'src-tauri/target/m26-evidence/followup-warning.png' });
  await warning.getByRole('button', { name: /不再提醒此项/ }).click();
  assert.equal(await p.locator('.workspace-toolbar .warning-indicator').count(), 0);
  assert.equal(await p.locator('.settings-section-row .warning-indicator').count(), 0);
  await closeSettings.click();
  await p.reload();
  await p.locator('.sidebar-header-row').waitFor();
  await p.getByRole('button', { name: /^设置/ }).click();
  await p.locator('.settings-section-row', { hasText: 'AI 与提示词' }).click();
  assert.equal(await p.locator('.workspace-toolbar .warning-indicator').count(), 0);
  await p.locator('.warning-notices__ignored summary').click();
  assert.equal(await warning.locator('p').innerText(), cause);
  await warning.getByRole('button', { name: /恢复提醒/ }).click();
  assert.equal(await p.locator('.workspace-toolbar .warning-indicator').count(), 1);
  await closeSettings.click();
  await p.locator('.toolbar-menu__trigger').filter({ hasText: 'AI' }).click();
  assert.equal(await p.locator('.toolbar-menu__popover .warning-notice p').innerText(), cause);
  await p.getByRole('button', { name: 'AI 配置与连接：不再提醒此项', exact: true }).click();
  assert.equal(await p.locator('.workspace-toolbar .warning-indicator').count(), 0);
  await p.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  await writeFile('src-tauri/target/m26-evidence/native-followup.json', JSON.stringify({ navigation, brand, caret, cause, dismissalPersisted: true, restoreAndDismissFromAiMenu: true, errors }, null, 2));
  console.log('PASS sidebar navigation, hidden-sidebar fallback, native image blank caret, full warning cause and persistent dismissal/restore');
}
if (mode === 'features') {
await p.getByRole('button', {name:'单篇', exact:true}).click();const errors=[];p.on('pageerror',e=>errors.push(e.message));
const row=id=>p.locator(`.sidebar-library [data-reorder-id="${id}"] .document-row__main`).first();
const folder=p.locator(`.sidebar-library [data-reorder-id="${samples.parent}"] .folder-row`).first();
if(await folder.getAttribute('aria-expanded')!=='true') await folder.click();
const body=()=>p.locator('.single-view .cm-content').innerText();
const open=async(id,marker)=>{await row(id).click();await p.waitForFunction(marker=>document.querySelector('.single-view .cm-content')?.textContent.includes(marker),marker);};
await open(samples.docs[0],'M26 导航甲');
await p.locator('.single-view').evaluate(el=>{el.scrollTop=710;el.dispatchEvent(new Event('scroll'))});await p.waitForTimeout(250);
const before=await p.locator('.single-view').evaluate(el=>el.scrollTop);
await open(samples.docs[1],'M26 导航乙');
await p.getByRole('button',{name:'返回上一文档',exact:true}).click();await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航甲'));await p.waitForTimeout(350);
const after=await p.locator('.single-view').evaluate(el=>el.scrollTop);assert.ok(Math.abs(before-after)<8,`reading position ${before} vs ${after}`);
await p.keyboard.press('Alt+ArrowRight');await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航乙'));
await open(samples.docs[2],'M26 导航丙');
await p.getByRole('button',{name:'返回上一文档',exact:true}).click();await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航乙'));
await open(samples.docs[0],'M26 导航甲');assert.equal(await p.getByRole('button',{name:'前进到下一文档',exact:true}).isDisabled(),true);
await row(samples.docs[2]).hover();
await p.keyboard.down('Alt');
await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航丙'));
await p.keyboard.up('Alt');
await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航甲'));
assert.equal(await p.getByRole('button',{name:'前进到下一文档',exact:true}).isDisabled(),true);
await p.getByRole('button',{name:'返回上一文档',exact:true}).click();
await p.waitForFunction(()=>document.querySelector('.single-view .cm-content')?.textContent.includes('M26 导航乙'));
await open(samples.docs[0],'M26 导航甲');
await row(samples.docs[1]).click({button:'right'});
const menu=await p.getByRole('menu').innerText();
assert.ok(!menu.includes('完成 ·'));assert.ok(menu.includes('移动到'));assert.ok(!menu.includes('新建文件夹并放入'));
await p.getByRole('menuitem',{name:'更多',exact:true}).click();
assert.ok(await p.getByRole('menuitem',{name:'新建文件夹并放入此文档…',exact:true}).isVisible());
await p.keyboard.press('Escape');await p.keyboard.press('Escape');
const originalOrder=await p.locator('.sidebar-library [data-reorder-kind]').evaluateAll((els,parent)=>els.filter(el=>el.dataset.reorderParentId===parent).map(el=>el.dataset.reorderId),samples.parent);
await folder.click({button:'right'});await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:/全库文件夹始终在前/}).click();await p.waitForTimeout(500);
const order=await p.locator('.sidebar-library [data-reorder-kind]').evaluateAll((els,parent)=>els.filter(el=>el.dataset.reorderParentId===parent).map(el=>({id:el.dataset.reorderId,kind:el.dataset.reorderKind})),samples.parent);
console.log(JSON.stringify({before,after,order,errors}));
assert.deepEqual(order.map(i=>i.kind),['folder','folder','document','document','document']);
await folder.click({button:'right'});await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();await p.getByRole('menuitemcheckbox',{name:/全库文件夹始终在前/}).click();await p.waitForTimeout(500);
await folder.click({button:'right'});await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();await p.getByRole('menuitem',{name:'将子文件夹置顶一次',exact:true}).click();await p.waitForTimeout(500);
await p.locator('.single-view .cm-content').click();await p.keyboard.press('Control+End');
await p.keyboard.insertText('\nM26 正文重做检查');
await p.keyboard.press('Control+z');assert.ok(!(await body()).includes('M26 正文重做检查'));
await p.keyboard.press('Control+Shift+z');assert.ok((await body()).includes('M26 正文重做检查'));
assert.deepEqual(await p.locator('.sidebar-library [data-reorder-kind]').evaluateAll((els,parent)=>els.filter(el=>el.dataset.reorderParentId===parent).map(el=>el.dataset.reorderKind),samples.parent),['folder','folder','document','document','document']);
await p.keyboard.press('Control+z');
await p.keyboard.press('Control+Alt+z');await p.waitForTimeout(500);
const undone=await p.locator('.sidebar-library [data-reorder-kind]').evaluateAll((els,parent)=>els.filter(el=>el.dataset.reorderParentId===parent).map(el=>el.dataset.reorderKind),samples.parent);
assert.deepEqual(await p.locator('.sidebar-library [data-reorder-kind]').evaluateAll((els,parent)=>els.filter(el=>el.dataset.reorderParentId===parent).map(el=>el.dataset.reorderId),samples.parent),originalOrder);
const menuDoc = samples.docs[1];
await open(menuDoc, 'M26 导航乙');
const readMenuDoc = () => invoke('get_active_document', { input: { id: menuDoc } });
const originalBody = (await readMenuDoc()).body;
await p.locator('.single-view .cm-content').click();
await p.keyboard.press('Control+End');
await p.keyboard.insertText('\n右键移动前的待保存输入');
await p.locator('.single-view').click({button:'right', position:{x:16,y:12}});
await p.getByRole('menuitem',{name:'移动到文件夹',exact:true}).click();
await p.getByRole('menuitem',{name:'子文件夹甲',exact:true}).click();
const waitForFolder = folderId => p.waitForFunction(async ({id,folderId}) =>
  (await window.__TAURI_INTERNALS__.invoke('get_active_document',{input:{id}})).folderId === folderId,
  {id:menuDoc,folderId});
await waitForFolder(samples.childA);
const movedBody = (await readMenuDoc()).body;
assert.equal(movedBody, originalBody + '\n右键移动前的待保存输入');
await p.locator('.trash-undo-toast').filter({hasText:'子文件夹甲'}).waitFor();
await p.keyboard.press('Control+Alt+z');
await waitForFolder(samples.parent);
assert.equal((await readMenuDoc()).body, movedBody);
await open(menuDoc, 'M26 导航乙');
await p.locator('.single-view .cm-content').click();
await p.keyboard.press('Control+End');
await p.keyboard.press('Shift+Home');
await p.keyboard.press('Backspace');
await p.keyboard.press('Backspace');
await p.waitForFunction(async ({id,body}) =>
  (await window.__TAURI_INTERNALS__.invoke('get_active_document',{input:{id}})).body === body, {id:menuDoc,body:originalBody});
await writeFile('src-tauri/target/m26-evidence/native-features.json',JSON.stringify({before,after,order,undone,menu,menuMoveAndUndo:true,errors},null,2));
assert.deepEqual(errors,[]);console.log('PASS single history, keyboard forward, branch clearing, context placement, global folder display, one-time order and editor-focused undo');

}
if (mode === 'flow') {
const row=id=>p.locator(`.sidebar-library [data-reorder-id="${id}"] .document-row__main`).first();
const folder=p.locator(`.sidebar-library [data-reorder-id="${samples.parent}"] .folder-row`).first();
await folder.click();if(await folder.getAttribute('aria-expanded')!=='true')await folder.click();
await p.getByRole('button',{name:'一图流',exact:true}).click();await row(samples.docs[0]).click();await p.waitForTimeout(700);
await p.locator('.flow-scroll').evaluate(el=>{el.scrollTop=640;el.dispatchEvent(new Event('scroll'))});await p.waitForTimeout(400);
const before=await p.locator('.flow-scroll').evaluate(el=>el.scrollTop);
await row(samples.docs[1]).click();await p.waitForTimeout(650);
await p.getByRole('button',{name:'返回上一文档',exact:true}).click();await p.waitForTimeout(900);
const after=await p.locator('.flow-scroll').evaluate(el=>el.scrollTop);
assert.equal(await p.locator('.flow-card.is-active .cm-editor').getAttribute('data-editor-document-id'), samples.docs[0]);
assert.ok(Math.abs(before-after)<10,`flow reading ${before} vs ${after}`);
const colors=await p.locator('.workspace-toolbar').evaluate(el=>[...el.querySelectorAll('button')].filter(e=>['历史','设置','AI'].some(t=>e.textContent?.trim().replaceAll('有提示','').replaceAll('⚠','').replaceAll('✦','').trim()===t)).map(e=>({text:e.textContent,color:getComputedStyle(e).color})));
assert.equal(new Set(colors.map(c=>c.color)).size,1,JSON.stringify(colors));
await p.getByRole('button',{name:/^设置/}).click();await p.getByRole('button',{name:/编辑与显示/}).click();
const borders=await p.locator('.settings-section-row').evaluateAll(els=>els.filter(el=>!el.classList.contains('is-active')).map(el=>({label:el.innerText,warning:el.classList.contains('has-warning'),border:getComputedStyle(el).borderColor})));
assert.equal(new Set(borders.map(e=>e.border)).size,1);await p.screenshot({path:'src-tauri/target/m26-evidence/settings.png'});
await p.getByRole('button',{name:'关闭设置',exact:true}).click();
await writeFile('src-tauri/target/m26-evidence/native-flow-style.json',JSON.stringify({before,after,colors,borders},null,2));console.log('PASS flow position and warning colors');

}
if (mode === 'agent') {
const main=p, s=samples, existing=new Set(pages());
await main.evaluate(id=>window.__TAURI_INTERNALS__.invoke('open_workspace_window',{input:{windowId:crypto.randomUUID(),initialDocumentId:id,newDocument:false,width:1100,height:800,x:330,y:130}}),s.docs[1]);
for(let i=0;i<30&&pages().length<=existing.size;i++)await main.waitForTimeout(200);
const other=pages().find(p=>!existing.has(p));assert.ok(other);other.setDefaultTimeout(10000);
await other.locator('.single-view .cm-content').waitFor();assert.equal(await other.getByRole('button',{name:'返回上一文档',exact:true}).isDisabled(),true);
assert.equal(await main.getByRole('button',{name:'返回上一文档',exact:true}).isDisabled(),false);
const ctx=await other.evaluate(()=>window.__TAURI_INTERNALS__.invoke('get_window_library_context'));assert.equal(ctx.libraryId,manifest.vaultId);
let snap=cli({command:'snapshot'});const rename=cli({command:'apply',expectedRevision:snap.revision,operations:[{action:'renameFolder',space:'library',id:s.childA,name:'子文件夹甲（Agent 同步）'}]});
for(const p of[main,other]) await p.getByRole('button',{name:/子文件夹甲（Agent 同步）/}).waitFor({timeout:10000});
cli({command:'undo',undoId:rename.undoId});await main.waitForTimeout(2300);
await other.locator('.single-view .cm-content').click();await other.keyboard.press('Control+End');await other.keyboard.insertText('\n外部整理期间的正文输入应完整保留。');
snap=cli({command:'snapshot'});const move=cli({command:'apply',expectedRevision:snap.revision,operations:[{action:'moveDocument',space:'library',id:s.docs[1],folderId:s.childA}]});
await other.waitForTimeout(2600);let changed=cli({command:'snapshot'});
assert.match(changed.documents.find(d=>d.id===s.docs[1]).body,/外部整理期间的正文输入应完整保留/);assert.equal(changed.structure.documents.find(d=>d.id===s.docs[1]).folderId,s.childA);
cli({command:'undo',undoId:move.undoId});await other.waitForTimeout(2400);changed=cli({command:'snapshot'});
assert.match(changed.documents.find(d=>d.id===s.docs[1]).body,/外部整理期间的正文输入应完整保留/);assert.equal(changed.structure.documents.find(d=>d.id===s.docs[1]).folderId,s.parent);
assert.deepEqual(changed.structure, snap.structure, 'Undo must restore exact positions as well as folder membership');
assert.ok((await other.locator('.single-view .cm-content').innerText()).includes('外部整理期间的正文输入应完整保留'));
await writeFile('src-tauri/target/m26-evidence/native-agent.json',JSON.stringify({windows:pages().length,independentHistory:true,renameSynced:true,moveAndUndo:true,bodyRetained:true},null,2));console.log('PASS window histories independent, CLI rename synchronized to both windows, move/undo kept concurrent body input');

}

if (mode === 'aggregate') {
  const region = p.locator('.sidebar-aggregate-tree');
  const root = region.getByRole('button', {name:/^总集$/}).first();
  if (await root.count() && await root.getAttribute('aria-expanded') !== 'true') await root.click();
  const folder = region.locator(`[data-reorder-id="${samples.aggregate}"] .folder-row`).first();
  if (await folder.getAttribute('aria-expanded') !== 'true') await folder.click();
  const order = () => region.locator('[data-reorder-kind]').evaluateAll((els,parent) => els.filter(el=>el.dataset.reorderParentId===parent).map(el=>el.dataset.reorderKind), samples.aggregate);
  assert.deepEqual(await order(), ['document','folder','document','document']);
  await folder.click({button:'right'});
  await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();
  await p.getByRole('menuitemcheckbox',{name:/全库文件夹始终在前/}).click();
  await p.waitForTimeout(500);
  assert.deepEqual(await order(), ['folder','document','document','document']);
  await folder.click({button:'right'});
  await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();
  await p.getByRole('menuitemcheckbox',{name:/全库文件夹始终在前/}).click();
  await p.waitForTimeout(500);
  assert.deepEqual(await order(), ['document','folder','document','document']);
  await folder.click({button:'right'});
  await p.getByRole('menuitem',{name:'排序方式',exact:true}).click();
  await p.getByRole('menuitem',{name:'将子文件夹置顶一次',exact:true}).click();
  await p.waitForTimeout(500);
  assert.deepEqual(await order(), ['folder','document','document','document']);
  await p.keyboard.press('Control+Alt+z');
  await p.waitForTimeout(500);
  assert.deepEqual(await order(), ['document','folder','document','document']);
  await writeFile('src-tauri/target/m26-evidence/native-aggregate.json', JSON.stringify({globalToggle:true,onceAndUndo:true}));
  console.log('PASS aggregate folder priority, one-time manual order and undo');
}
process.exit(0);
