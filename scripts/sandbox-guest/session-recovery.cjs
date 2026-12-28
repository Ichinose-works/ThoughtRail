// Drive Win32 windows and read only the two run-specific synthetic SQLite libraries.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');

const batch=process.argv[2];
assert.match(batch,/^[a-f0-9]{32}$/);
const share=path.join('C:\\TRShare',batch);
assert.equal(process.env.USERNAME,'WDAGUtilityAccount');
assert.equal(__dirname.toLowerCase(),path.join(share,'driver').toLowerCase());
const out=path.join(share,'out');
const run=path.join('C:\\ThoughtRailQA',batch);
const exe=path.join(run,'thoughtrail.exe');
const identifier='com.thoughtrail.development';
const journal=path.join(process.env.LOCALAPPDATA,identifier,'window-session-v1.json');
const previousJournal=path.join(run,'prior-checked-test-session.json');
const report={status:'running',batch,stages:[],processes:[]};
const read=file=>JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
const write=(file,value)=>fs.writeFileSync(file,JSON.stringify(value,null,2));
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex').toUpperCase();
const normalize=file=>path.resolve(file.replace(/^\\\\\?\\/,'')).toLowerCase();
let child;
let fixture;

function stage(name) {
  report.stages.push({name,at:new Date().toISOString()});
  write(path.join(out,'progress.json'),report);
}
async function until(description,check,timeout=45000) {
  const end=Date.now()+timeout;
  let last;
  do {
    try { const value=await check(); if(value)return value; }
    catch(error) {last=error;}
    await delay(250);
  } while(Date.now()<end);
  throw new Error(description+(last?': '+last.message:''));
}
function createFixture(suffix) {
  const vault=path.join(process.env.LOCALAPPDATA,'ThoughtRailAcceptanceSandbox','.local','manual-acceptance',
    'qa',batch+'-'+suffix,'ThoughtRail 人工验收.idea-vault');
  assert.ok(!fs.existsSync(vault),'Fixture must be fresh');
  const prepared=spawnSync(path.join(run,'thoughtrail-acceptance.exe'),['--prepare',vault],{encoding:'utf8',windowsHide:true});
  assert.equal(prepared.status,0,prepared.stderr || prepared.error?.message);
  const status=JSON.parse(prepared.stdout);
  const owner=read(path.join(vault,'.thoughtrail-manual-acceptance.json'));
  assert.equal(owner.kind,'thoughtrail.manual-acceptance.v1');
  assert.equal(owner.vaultId,status.vaultId);
  assert.equal(read(path.join(vault,'manifest.json')).vaultId,status.vaultId);
  assert.equal(normalize(fs.realpathSync(vault)),normalize(vault));
  return {...status,vault};
}
function rows(sql,...params) {
  const db=new DatabaseSync(path.join(fixture.vault,'vault.sqlite3'),{readOnly:true});
  try{return db.prepare(sql).all(...params);}finally{db.close();}
}
function session(expectedCount) {
  const data=read(journal);
  assert.equal(data.version,1);
  const entries=Object.entries(data.windows);
  assert.equal(entries.length,expectedCount);
  for(const [id,entry] of entries) {
    assert.equal(entry.id,id);
    assert.equal(entry.libraryId,fixture.vaultId);
    assert.equal(normalize(entry.libraryPath),normalize(fixture.vault));
  }
  return data;
}
function native(request) {
  assert.ok(child && child.wrapper.exitCode === null,'A current test process is required');
  const encoded=Buffer.from(JSON.stringify(request)).toString('base64');
  const command=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
    '-File',path.join(__dirname,'session-window.ps1'),'-Batch',batch,'-ProcessId',String(child.pid),'-Request',encoded],
    {encoding:'utf8',windowsHide:true,timeout:14000});
  assert.equal(command.status,0,command.stderr || command.error?.message);
  const result=JSON.parse(Buffer.from(command.stdout.trim(),'base64').toString('utf8'));
  if(request.kind==='inspect')write(path.join(out,'last-visible-windows.json'),result);
  return result;
}
async function start(args,count) {
  assert.ok(!child);
  const receipt='native-launch-'+randomUUID()+'.json';
  const request=Buffer.from(JSON.stringify({kind:'launch',args,receipt})).toString('base64');
  const wrapper=spawn('powershell.exe',['-NoProfile','-NonInteractive','-WindowStyle','Hidden','-ExecutionPolicy','Bypass',
    '-File',path.join(__dirname,'session-window.ps1'),'-Batch',batch,'-ProcessId','0','-Request',request],
  {cwd:run,windowsHide:true,stdio:'ignore',env:{...process.env,
    WEBVIEW2_USER_DATA_FOLDER:path.join(run,'webview')}});
  child={wrapper,exited:new Promise(resolve=>{
    wrapper.once('exit',code=>resolve({code})); wrapper.once('error',error=>resolve({error:error.message}));
  })};
  child.pid=await until('Guest interactive launch did not produce a PID',()=>Number(fs.readFileSync(path.join(run,receipt),'ascii')));
  write(path.join(out,'instance.json'),{pid:child.pid,exe,sha256:report.sha256,identifier,vault:fixture.vault,libraryId:fixture.vaultId});
  await until('The intended library did not bind to all windows',()=>session(count),80000);
  const view=await until('Expected visible native window count',()=>{
    const snapshot=native({kind:'inspect'}); return snapshot.windows.length===count && snapshot;
  });
  report.processes.push({pid:child.pid,vaultId:fixture.vaultId,windows:count});
  return view;
}
async function closeAll(count) {
  const before=session(count);
  native({kind:'group',count});
  const end=await Promise.race([child.exited,delay(30000,null,{ref:false})]);
  assert.equal(end?.code,0,'Native batch close must finish');
  child=null;
  // A solitary ordinary WM_CLOSE ends that one window's recovery record. Its live
  // snapshot supplies the synthetic three-window setup. The three-window check
  // below requires the actual post-close journal, including all three identities.
  return count===1 ? before : session(count);
}

function scheduledBackups() {
  const directory=path.join(fixture.vault,'backups');
  const records=fs.readdirSync(directory).filter(name=>name.endsWith('.json')).map(name=>read(path.join(directory,name)))
    .filter(r=>r.kind==='daily' || r.kind==='weekly');
  for(const row of records) {
    assert.equal(path.basename(row.fileName),row.fileName);
    assert.equal(hash(path.join(directory,row.fileName)),row.databaseSha256.toUpperCase());
  }
  return records;
}
const blankRows=()=>rows('SELECT id,title,body,draft_closed,draft_visible FROM documents WHERE blank_draft_number IS NOT NULL');
async function checkNumbers(mainHandle) {
  const opened=async()=>{
    const known=new Set(blankRows().map(row=>row.id));
    native({kind:'key',key:'new',handle:mainHandle});
    return until('No new untouched draft in the active synthetic database',()=>blankRows().find(row=>
      !known.has(row.id)&&row.body===''&&!row.draft_closed&&!row.draft_visible&&/^无标题 \d+$/.test(row.title)));
  };
  const target=()=>{
    const windows=native({kind:'inspect'}).windows;
    // The main window keeps its identity in tab mode; single-tab mode creates a standalone draft.
    return windows.find(w=>w.title.includes('[临时]'))?.handle ?? mainHandle;
  };
  const close=async draft=>{
    const handle=target();
    native(handle===mainHandle?{kind:'key',key:'close',handle}:{kind:'close',handle});
    await until('Untouched draft survived its first close',()=>!blankRows().some(r=>r.id===draft.id));
  };
  const first=await opened();
  await close(first);
  const second=await opened();
  assert.equal(second.title,first.title);
  assert.notEqual(second.id,first.id);
  const handle=target();
  native({kind:'key',key:'body',handle});
  await until('Entered body did not reach the synthetic document',()=>blankRows().some(r=>r.id===second.id&&r.body.includes('291107')));
  native(handle===mainHandle?{kind:'key',key:'close',handle}:{kind:'close',handle});
  await until('Kept draft was not closed',()=>rows('SELECT draft_closed,body FROM documents WHERE id=?',second.id)
    .some(r=>r.draft_closed&&r.body.includes('291107')));
  const third=await opened();
  assert.notEqual(third.title,second.title);
  await close(third);
  report.numbers={reusedTitle:second.title,first:first.id,retained:second.id,next:third.title};
}

function threeDocumentJournal(one) {
  const prototype=Object.values(one.windows)[0];
  const chosen=rows("SELECT id,title,folder_id FROM documents WHERE title_origin='manual' AND status!='trashed' AND body<>'' ORDER BY sequence,id")
    .filter((row,index,all)=>all.findIndex(other=>other.title===row.title)===index).slice(0,3);
  assert.equal(chosen.length,3);
  const data=structuredClone(one);
  data.windows={};
  for(const doc of chosen) {
    const record=structuredClone(prototype);
    record.id=randomUUID();
    const p=record.payload;
    p.previewId=null; p.temporaryIds=[]; p.bodies=[]; p.titleDrafts=[]; p.sidebarNameDrafts=[];
    p.selection={ids:[doc.id],mode:false,flowOnly:false};
    delete p.rangeTitle;
    Object.assign(p.sidebar.workspace,{viewMode:'single',activeFolderId:doc.folder_id || 'inbox',activeDocumentId:doc.id,
      pinnedIds:[doc.id],documentViews:[]});
    data.windows[record.id]=record;
  }
  return {data,chosen};
}
function mapWindows(view,chosen) {
  assert.equal(view.windows.length,chosen.length);
  return chosen.map(doc=>{
    const matches=view.windows.filter(w=>w.title.startsWith(doc.title+' · ') || w.title===doc.title+' - ThoughtRail');
    assert.equal(matches.length,1,'No unique native title for '+doc.title+': '+view.windows.map(w=>w.title).join(', '));
    return matches[0];
  });
}
const rectangle=({x,y,width,height})=>({x,y,width,height});
async function setPositions(chosen) {
  const initial=await until('Expected document titles were not painted',()=>{
    const view=native({kind:'inspect'}); return {windows:mapWindows(view,chosen),area:view.workArea};
  });
  const a=initial.area;
  const width=Math.min(1000,a.width-50), height=Math.min(700,a.height-28);
  const desired=initial.windows.map((w,i)=>{
    const fraction=i===2?0.8:0.2;
    const rect={x:a.x+Math.round((a.width-width)*fraction),y:a.y+Math.round((a.height-height)*fraction),width,height};
    native({kind:'move',handle:w.handle,...rect});
    return rect;
  });
  const actual=await until('Win32 rectangles did not reach the requested arrangement',()=>{
    const rects=mapWindows(native({kind:'inspect'}),chosen).map(rectangle);
    assert.deepEqual(rects,desired); return rects;
  });
  assert.deepEqual(actual[0],actual[1]);
  assert.notDeepEqual(actual[0],actual[2]);
  return actual;
}
async function verifyPositions(chosen,expected) {
  return until('Restored Win32 rectangles do not match their documents',()=>{
    const rects=mapWindows(native({kind:'inspect'}),chosen).map(rectangle);
    assert.deepEqual(rects,expected);
    return rects;
  });
}
async function runChecks() {
  assert.ok(!fs.existsSync(run),'Cannot overwrite prior guest evidence');
  const processes=spawnSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    'if (Get-Process -Name thoughtrail -ErrorAction SilentlyContinue) {exit 5}'],{windowsHide:true});
  assert.equal(processes.status,0,'Complete the other guest test before starting');
  fs.mkdirSync(run,{recursive:true});
  if(fs.existsSync(journal)) {
    // A failed earlier run can leave its recoverable journal. Preserve it, never retire a foreign session.
    const qaRoot=path.join(process.env.LOCALAPPDATA,'ThoughtRailAcceptanceSandbox','.local','manual-acceptance','qa');
    const prior=read(journal);
    const entries=[
      ...Object.values(prior.windows),
      ...Object.values(prior.organizer?.closed || {}).map(item=>item.record)
    ];
    assert.equal(prior.version,1);
    for(const record of entries) {
      const vault=normalize(record.libraryPath);
      const rel=path.relative(normalize(qaRoot),vault).split(path.sep);
      assert.ok(rel.length===2 && /^[a-f0-9]{32}-(normal|changed-display)$/.test(rel[0]) &&
        rel[1]==='thoughtrail 人工验收.idea-vault','Preserving unrelated guest window session');
      assert.equal(read(path.join(vault,'.thoughtrail-manual-acceptance.json')).vaultId,record.libraryId);
    }
    for(const field of ['parked','groups','layouts']) {
      assert.ok(!Object.keys(prior.organizer?.[field] || {}).length,'Preserving guest workspace '+field);
    }
    fs.renameSync(journal,previousJournal);
  }
  const build=read(path.join(share,'app','build.json'));
  assert.equal(build.identifier,identifier);
  for(const [name,digest] of [['thoughtrail.exe',build.sha256],['thoughtrail-acceptance.exe',build.acceptanceSha256]]) {
    const dest=path.join(run,name);
    fs.copyFileSync(path.join(share,'app',name),dest,fs.constants.COPYFILE_EXCL);
    assert.equal(hash(dest),digest.toUpperCase());
  }
  Object.assign(report,{sha256:build.sha256,frontendEntry:build.frontendEntry,identifier});
  fixture=createFixture('normal');
  stage('cold start, bound library and physical backup files');
  const first=await start(['--library-path='+fixture.vault,'--mode=single','--sidebar=show','--folder-path','开发批次/'+fixture.batch],1);
  const baseline=await until('Daily and weekly backup files with matching hashes did not appear',()=>{
    const found=scheduledBackups();
    return ['daily','weekly'].every(kind=>found.some(r=>r.kind===kind))&&found;
  });
  report.backups={atStartup:baseline.map(({id,kind,periodKey})=>({id,kind,periodKey})),
    clock:'Guest OS clock was not changed. Cross-period frontend/backend behavior has separate synthetic-clock tests.'};
  stage('new draft, first close, reuse and retained number');
  await checkNumbers(first.windows[0].handle);
  const template=await closeAll(1);
  const {data,chosen}=threeDocumentJournal(template);
  fs.renameSync(journal,path.join(run,'template-session.json'));
  write(journal,data);
  stage('three actual windows, two deliberately superimposed');
  await start([],3);
  const expected=await setPositions(chosen);
  // Final close records positions from actual live windows, including the deliberate overlap.
  const original=await closeAll(3);
  write(path.join(out,'normal-session.json'),original);
  for(const entry of Object.values(original.windows)) {
    const i=chosen.findIndex(doc=>doc.id===entry.payload.sidebar.workspace.activeDocumentId);
    assert.ok(i>=0);
    assert.deepEqual(entry.payload.placement.position,{x:expected[i].x,y:expected[i].y});
  }
  report.before=chosen.map((doc,i)=>({id:doc.id,title:doc.title,rect:expected[i]}));
  stage('cold process restart on same display');
  await start([],3);
  report.sameDisplay=await verifyPositions(chosen,expected);
  const after=scheduledBackups();
  assert.equal(new Set(after.map(row=>row.kind+'/'+row.periodKey)).size,after.length);
  for(const old of baseline)assert.ok(after.some(now=>now.id===old.id));
  report.backups.afterNativeRestarts=after.map(({id,kind,periodKey})=>({id,kind,periodKey}));
  await closeAll(3);
  fs.renameSync(journal,path.join(run,'same-monitor-session.json'));
  const previous=fixture;
  fixture=createFixture('changed-display');
  assert.notEqual(fixture.vaultId,previous.vaultId);
  const changed=structuredClone(original);
  for(const record of Object.values(changed.windows)) {
    assert.ok(rows('SELECT id FROM documents WHERE id=?',record.payload.sidebar.workspace.activeDocumentId).length);
    record.libraryId=fixture.vaultId; record.libraryPath=fixture.vault;
    const {monitor,position}=record.payload.placement;
    monitor.name='Detached synthetic monitor';
    monitor.workArea.x+=2400; position.x+=2400;
  }
  write(path.join(out,'changed-display-session.json'),changed);
  write(journal,changed);
  stage('independent synthetic vault with detached-display coordinates');
  await start([],3);
  report.changedDisplay=await verifyPositions(chosen,expected);
  await closeAll(3);
  fs.renameSync(journal,path.join(run,'changed-display-result.json'));
  if(fs.existsSync(previousJournal)) fs.renameSync(previousJournal,journal);
  report.status='passed';
}
runChecks().catch(error=>{
  report.status='failed'; report.error=error.stack||String(error);process.exitCode=1;
}).finally(()=>{
  write(path.join(out,'result.json'),report);
  // Preserve the synthetic fixture and window for diagnosis after any failure.
  process.exit(process.exitCode||0);
});
