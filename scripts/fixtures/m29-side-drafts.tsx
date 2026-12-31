import { useRef, useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { mockIPC } from "@tauri-apps/api/mocks";
import { EditorView } from "@codemirror/view";
import { EditorSelection } from "@codemirror/state";
import { foldEffect, foldedRanges } from "@codemirror/language";
import { isolateHistory, redo, redoDepth, undo, undoDepth } from "@codemirror/commands";
import { SideDraftPanel } from "../../src/components/SideDraftPanel";
import { PanelToggle } from "../../src/components/PanelToggle";
import { MarkdownEditor } from "../../src/components/MarkdownEditor";
import { SidebarResizeHandle } from "../../src/components/SidebarResizeHandle";
import { useSideDraftLayout, DEFAULT_SIDE_DRAFT_WIDTH } from "../../src/hooks/useSideDraftLayout";
import { useEditorSearchShortcuts } from "../../src/hooks/useEditorSearchShortcuts";
import { EditorBodyMenu } from "../../src/components/EditorBodyMenu";
import { DEFAULT_SHORTCUT_PREFERENCES } from "../../src/utils/shortcutPreferences";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../../src/utils/editorDisplayPreferences";
import { captureEditorScrollAnchor } from "../../src/utils/editorScrollAnchor";
import type { SideAction, SideDrafts } from "../../src/services/sideDrafts";
import { passagesOf, passagesShown, rememberPassages, showPassages, withoutRanges, extentOf, type Passage } from "../../src/services/passages";
import { passagesField } from "../../src/passageExtensions";

const ownerId = "00000000-0000-4000-8000-000000000011";
const base = "开头\n:::fold 样例\n折叠内容\n:::\n" + "手稿的一行正文\n".repeat(85);
const empty = (): SideDrafts => ({drafts:[], archived:[], lastUsedId:null, separators:true});
function read() {
  return JSON.parse(localStorage.getItem("fixture-data") || "null") ??
    {body:base, version:1, passages:[], state:empty(), token:null, untouched:[], archivedBodies:{}, order:[]};
}
function write(value: unknown) { localStorage.setItem("fixture-data", JSON.stringify(value)); }
const marker=(id: string)=>`[[tr-excerpt:${id}]]`;
function doc(body: string, version = 1, passages: Passage[] = []) {
  return { id:ownerId, title:"河岸手稿", body, folderId:"inbox", kind:"未分类", tags:[], updatedLabel:"现在",
    updatedAt:version, passages, sequence:0, viewState:{documentId:ownerId, anchor:0, head:0, scrollTop:0, updatedAt:0}};
}
mockIPC(async (command,args: Record<string, any> = {}) => {
  const data=read(), state: SideDrafts=data.state;
  if (command === "broadcast_vault_change") return;
  if (command === "list_side_drafts") return state;
  if (command === "save_side_draft") {
    const side=state.drafts.find(s=>s.id===args.sideId);
    if (!side || side.revision!==args.expectedRevision) throw new Error("版本冲突");
    data.untouched=data.untouched.filter((id:string)=>id!==side.id);
    if (side.body!==args.body) { side.body=args.body; side.revision++; }
    write(data); return side;
  }
  if (command!=="mutate_side_draft") throw new Error(command);
  const a = args.action as SideAction;
  let main=null, affectedId=null, transferToken=null;
  const added: string[]=[];
  const manuscript=()=>doc(data.body,++data.version,data.passages);
  /** The same bookkeeping as the library: rows end, their markers and lines go. */
  function end(ids: string[]) {
    for (const side of state.drafts) for (const id of ids) if (side.body.includes(marker(id))) {
      side.body=side.body.replace(new RegExp(`\\[\\[tr-excerpt:${id}\\]\\]\\n{0,2}`),"").replace(/\n\n$/,"\n").trimStart(); side.revision++;
    }
    data.passages=data.passages.filter((passage: Passage)=>!ids.includes(passage.id));
    main=manuscript();
  }
  const separatorAfter=(body:string)=>body ? state.separators ? "\n\n---\n\n" : "\n" : "";
  function create(name:string,body:string) {
    const id=crypto.randomUUID();
    data.order.push(id);
    state.drafts.push({id,name,body,revision:1});
    return id;
  }
  if (a.kind==="transfer" || a.kind==="excerpt") {
    if (data.body!==a.expectedBody) throw new Error("正文已变化");
  }
  switch(a.kind) {
    case "create":
      affectedId=create(a.name ?? "草稿 "+(state.drafts.length+state.archived.length+1),a.body ?? "");
      if (!a.name && !a.body) data.untouched.push(affectedId);
      break;
    case "transfer":
      affectedId=create("草稿 "+(state.drafts.length+1),data.body);
      transferToken=data.token=crypto.randomUUID(); data.body=""; main=doc(""); break;
    case "undoTransfer": {
      const side=state.drafts.find(d=>d.id===a.sideId);
      if (!side || data.body || data.token!==a.token || side.revision!==a.expectedRevision) throw new Error("SIDE_RESTORE_CHANGED");
      data.body=side.body; main=doc(data.body); affectedId=side.id; state.drafts=state.drafts.filter(d=>d!==side); break;
    }
    case "previewRestore":
      affectedId=a.sideId; main=doc(data.body); break;
    case "restoreKeepingMain": {
      const side=state.drafts.find(d=>d.id===a.sideId);
      if (!side || side.revision!==a.expectedRevision || data.body!==a.expectedBody || data.token!==a.token) throw new Error("SIDE_RESTORE_CHANGED");
      affectedId=create("恢复前正文 2",data.body); data.body=side.body; main=doc(data.body);
      state.drafts=state.drafts.filter(d=>d!==side); break;
    }
    case "rename": {
      const side=state.drafts.find(d=>d.id===a.sideId)!;
      side.name=a.name; side.revision++; affectedId=side.id;
      data.untouched=data.untouched.filter((id:string)=>id!==side.id);
      break;
    }
    case "close": case "delete": case "reopen": {
      const side=state.drafts.find(d=>d.id===a.sideId);
      const archived=state.archived.find(d=>d.id===a.sideId);
      if ((side ?? archived)?.revision!==a.expectedRevision) throw new Error("版本冲突");
      if (a.kind==="reopen" && archived) {
        state.drafts.push({id:archived.id,name:archived.name,revision:archived.revision+1,body:data.archivedBodies[a.sideId]});
        state.drafts.sort((left,right)=>data.order.indexOf(left.id)-data.order.indexOf(right.id));
        affectedId=a.sideId;
      }
      state.archived=state.archived.filter(d=>d.id!==a.sideId);
      if (a.kind==="close" && side && !data.untouched.includes(a.sideId)) {
        state.archived.unshift({id:side.id,name:side.name,revision:side.revision+1,archivedAt:Date.now()});
        data.archivedBodies[a.sideId]=side.body;
      } else {
        delete data.archivedBodies[a.sideId];
      }
      if (a.kind==="delete") {
        const kept=data.passages.filter((passage: Passage)=>passage.sideId===a.sideId).map((passage: Passage)=>passage.id);
        if (kept.length) end(kept);
      }
      if (a.kind!=="reopen") {
        state.drafts=state.drafts.filter(d=>d.id!==a.sideId);
        if (state.lastUsedId===a.sideId) state.lastUsedId=null;
      }
      data.untouched=data.untouched.filter((id:string)=>id!==a.sideId);
      break;
    }
    case "separators": state.separators=a.enabled; break;
    case "excerpt": {
      affectedId=a.sideId ?? state.lastUsedId ?? state.drafts[0]?.id ?? create("草稿 1","");
      const side=state.drafts.find(d=>d.id===affectedId)!;
      data.untouched=data.untouched.filter((id:string)=>id!==side.id);
      state.lastUsedId=side.id;
      side.revision++;
      if(!a.moveText) { side.body+=separatorAfter(side.body)+a.ranges.map(r=>data.body.slice(r.from,r.to)).join("\n"); break; }
      a.ranges.forEach((r,index)=>{
        const id=a.ids?.[index] ?? crypto.randomUUID();
        const whole=(!r.from || data.body[r.from-1]==="\n") && data.body[r.to]==="\n";
        added.push(id);
        const next=data.passages.find((passage: Passage)=>passage.sideId===side.id && passage.from>r.from);
        data.passages.push({id,sideId:side.id,...r,lead:0,tail:whole?1:0});
        data.passages.sort((left: Passage,right: Passage)=>left.from-right.from);
        if (next) side.body=side.body.replace(marker(next.id),`${marker(id)}\n\n${marker(next.id)}`);
        else side.body=(side.body ? side.body.replace(/\n*$/,"\n\n") : "")+marker(id)+"\n";
      });
      main=manuscript();
      break;
    }
    case "release": end(a.ids); break;
    case "erase": {
      for (const passage of [...data.passages].reverse() as Passage[]) if (a.ids.includes(passage.id)) {
        const {from,to}=extentOf(passage); data.body=data.body.slice(0,from)+data.body.slice(to);
        for (const other of data.passages) if (other.from>=to) {other.from-=to-from;other.to-=to-from;}
      }
      end(a.ids); break;
    }
  }
  write(data);
  return {state,main,affectedId,transferToken,passages:added};
});

function App() {
  const [owner,setOwner]=useState(()=>{ const {body,version,passages}=read(); rememberPassages(ownerId,body,passages,version); return doc(body); });
  const latest=useRef(owner.body);
  const [open,setOpen]=useState(true);
  const [directoryHidden,setDirectoryHidden]=useState(false);
  const [message,setMessage]=useState("");
  const [canUndo, setCanUndo] = useState(false);
  const dirty=useRef(false);
  const layout=useSideDraftLayout(open,directoryHidden,276);
  useEditorSearchShortcuts({active:true,flow:false,onFlowSearch:()=>{}});
  return <div className={`app-shell app-shell--right-toggle ${layout.className}`} style={{height:"100vh","--sidebar-width":layout.leftWidth+"px","--side-draft-width":layout.width+"px"} as CSSProperties}>
    <aside className="sidebar" inert={directoryHidden}>目录</aside>
    <EditorBodyMenu documents={new Map([[ownerId,owner]])} folders={[]} onLocate={()=>{}} onMove={()=>{}}
      onError={setMessage} onToggleSidebar={()=>{}} onQuickCapture={()=>{}} sidebarHidden reorderBusy={false}/>
    <section className="workspace">
      <header className="workspace-toolbar">
        <button onClick={()=>setDirectoryHidden(!directoryHidden)}>切换目录</button>
        {[false, true].map(undo => <button key={String(undo)} disabled={undo && !canUndo}
          onClick={()=>window.dispatchEvent(new CustomEvent("thoughtrail:side-transfer", {detail:{libraryId:"fixture",documentId:ownerId,undo}}))}>
          {undo ? "撤回整稿转移" : "正文转为新侧稿"}</button>)}</header>
      <div className="side-draft-workspace"><div className="side-draft-primary"><main className="single-view" style={{padding:12}}>
        <MarkdownEditor documentId={ownerId} value={owner.body} ariaLabel="正文" onChange={body=>{
          dirty.current=true; latest.current=body; setOwner(old=>({...old,body}));
        }}/></main></div></div><output>{message}</output></section>
        <PanelToggle side="right" labels={{open:"打开侧稿",close:"收起侧稿"}} open={open} onToggle={()=>setOpen(old=>!old)}/>
        {open && <SidebarResizeHandle side="right" defaultWidth={DEFAULT_SIDE_DRAFT_WIDTH} width={layout.width}
          minWidth={layout.minWidth} maxWidth={layout.maxWidth} onChange={layout.setWidth} onCommit={layout.setWidth}/>}
        <SideDraftPanel owner={owner} ownerTitle={owner.title} libraryId="fixture" open={open} leaving={layout.leaving} setOpen={setOpen}
          initialQuickMode={false}
          displayPreferences={{...DEFAULT_EDITOR_DISPLAY_PREFERENCES, quickIdeaTitleVisible:false}} onTransferUndoChange={(_id,available)=>setCanUndo(available)}
          onTransferred={(_id,name)=>setMessage(`全文已移到《${name}》`)}
          onActivate={()=>{}} flushDocument={async()=>{
            if(dirty.current) {const state=read();state.body=latest.current;
              // A save moves the passages the library knows; it does not add any.
              const at=passagesOf(ownerId,latest.current);
              state.passages=state.passages.map((passage: Passage)=>at.find(other=>other.id===passage.id) ?? passage);write(state);dirty.current=false;}
            return true;
          }} applyDocument={stored=>{dirty.current=false;latest.current=stored.body;setOwner({...stored} as ReturnType<typeof doc>);}}
          readBody={()=>latest.current} onOwnerChange={(_id,body)=>{dirty.current=true;latest.current=body;setOwner(old=>({...old,body}));}}
          refreshDocument={async()=>{const {body,version,passages}=read();rememberPassages(ownerId,body,passages,version);latest.current=body;setOwner(doc(body));}}
          onToggleHiddenShown={()=>showPassages(!passagesShown())}
          onPosition={()=>{}} notice={setMessage} imageAssets={[]} onImportImage={async()=>{throw new Error("fixture");}}
          shortcuts={DEFAULT_SHORTCUT_PREFERENCES}/>
    </div>;
}
const view=(where:"main"|"side")=>EditorView.findFromDOM(document.querySelector<HTMLElement>(
  where==="main" ? ".workspace .single-view .cm-editor" : ".side-draft-content .cm-editor")!)!;
Object.assign(window,{sideFixture:{
  status:(where:"main"|"side")=>{
    const v=view(where);
    return {text:v.state.doc.toString(), selection:v.state.selection.toJSON(), undo:undoDepth(v.state),
      redo:redoDepth(v.state), folds:foldedRanges(v.state).size, focus:v.hasFocus};
  },
  reading:(where:"main"|"side")=>{
    const v=view(where);
    return captureEditorScrollAnchor(v.dom.closest<HTMLElement>(".single-view,.side-draft-content")!,v.dom.dataset.editorDocumentId);
  },
  seedSession:()=>{
    const v=view("main");
    for(const insert of ["版本甲","版本乙"]) v.dispatch({changes:{from:0,insert},annotations:isolateHistory.of("full"),userEvent:"input.type"});
    undo(v);
    const line=v.state.doc.line(3);
    v.dispatch({selection:{anchor:2, head:0},effects:foldEffect.of({from:line.from,to:line.to})});
    const root=v.dom.closest<HTMLElement>(".single-view")!; root.scrollTop=400;
    return v.state.doc.toString();
  },
  redo:(where:"main"|"side")=>redo(view(where)),
  /** The manuscript as it reads, and the text of what it hides. */
  visible:()=>{const {state}=view("main");return withoutRanges(state.doc.toString(),state.field(passagesField).map(extentOf));},
  hidden:()=>{const {state}=view("main");return state.field(passagesField).map(p=>state.sliceDoc(p.from,p.to));},
  range:(from:number,to:number)=>{const v=view("main");v.dispatch({selection:{anchor:from,head:to}});v.focus();},
  ranges:(pairs:[number,number][])=>{const v=view("main");v.dispatch({selection:EditorSelection.create(pairs.map(([a,b])=>EditorSelection.range(a,b)))});v.focus();return v.state.selection.ranges.length;},
  data:read,
  remote:()=>{const data=read();data.body="另一窗新正文";write(data);}
}});
createRoot(document.getElementById("root")!).render(<App/>);
