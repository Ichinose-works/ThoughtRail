import { useState } from "react";
import { createRoot } from "react-dom/client";
import { FlowView } from "../../src/components/FlowView";
import { DocumentTabs } from "../../src/components/DocumentTabs";
import { ResourceMaintenanceDialog } from "../../src/components/ResourceMaintenanceDialog";
import { clearVaultImagePreviewUrls } from "../../src/services/vault";
import type { ImageAsset, ThoughtDocument } from "../../src/types";
import type { FlowOverviewMode } from "../../src/utils/editorDisplayPreferences";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";
const canvas = document.createElement("canvas"); canvas.width=400; canvas.height=900;
const ctx=canvas.getContext("2d")!; ctx.fillStyle="#a3bfd0"; ctx.fillRect(0,0,400,900);
const bytes=Uint8Array.from(atob(canvas.toDataURL().split(',')[1]), c=>c.charCodeAt(0));
let delayed=false, releases:(()=>void)[]=[];
Object.assign(window,{__TAURI_INTERNALS__:{invoke:async(command:string)=>{
  if(command==='read_image_asset') { if(delayed) await new Promise<void>(r=>releases.push(r)); return bytes; }
  if(command==='scan_resources') return { databaseBytes:524288,imageBytes:0,fileBytes:7200,backupLogicalBytes:14400,
    items:Array.from({length:6},(_,i)=>({id:`resource-${i}`,kind:'file',name:`共享文件 ${i}.txt`,sourcePath:`C:\\samples\\sample-${i}.txt`,relativePath:`assets/files/${i}.bin`,sizeBytes:1200,storedBytes:1200,contentState:'snapshot',
      references:{current:24,history:2,trash:0,candidates:0},pendingImport:false,issue:null,referenceToken:`review-${i}`,originalStatus:'原件可访问',
      documents:[...Array.from({length:24},(_,n)=>({documentId:`d${n}`,title:`共享文档 ${n}`,source:'current',count:1})),{documentId:'d0',title:'共享文档 0',source:'history',count:2}]})) };
  throw new Error('fixture: '+command);
}}});
const asset:ImageAsset={id:'00000000-0000-4000-8000-000000000011',sha256:'flow-tall',relativePath:'assets/test.png',mimeType:'image/png',sizeBytes:bytes.length,createdAt:1};
const image=`![测试图片](thoughtrail-asset://${asset.id})`;
const file='[测试文件.txt](thoughtrail-file://00000000-0000-4000-8000-000000000012)';
const bodies=['文字 ABCDE\n'.repeat(80),`${image}\n资源之间的正文\n${image}`,`${file}\n文件之间正文\n${file}`,
  `脚注引用[^1]\n\n[^1]: 说明\n    多行说明\n    ${image}`,`混合段落\n${image}\n中间的文字\n${file}\n脚注[^1]\n\n[^1]: 说明`];
const make=(kind='mixed')=>Array.from({length:60},(_,i):ThoughtDocument=>({id:`doc-${i}`,title:`文档 ${i}`,body:kind==='mixed'?bodies[i%5]:bodies[0],folderId:'inbox',tags:[],kind:'未分类',sequence:i,updatedLabel:'今天',viewState:{documentId:`doc-${i}`,anchor:0,head:0,scrollTop:0,updatedAt:0}}));
function Fixture(){
  const [docs,setDocs]=useState(()=>make()),[active,setActive]=useState<string|null>('doc-0');
  const [reveal,setReveal]=useState<{documentId:string;anchor:number;head:number;requestId:number}|null>(null);
  const [overviewMode,setOverviewMode]=useState<FlowOverviewMode>('compressed');
  const [resources,setResources]=useState(false),[tabs,setTabs]=useState(false);
  Object.assign(window,{flowProbe:{docs:()=>docs,delay:()=>{delayed=true;clearVaultImagePreviewUrls();},
    release:()=>{delayed=false;for(const r of releases)r();releases=[];},
    reset:(kind:string)=>setDocs(make(kind)),active:()=>active,
    reveal:(index:number)=>{const doc=docs[index];setReveal({documentId:doc.id,anchor:doc.body.length-10,head:doc.body.length-2,requestId:Date.now()});},
    showResources:()=>setResources(true),showTabs:()=>setTabs(true),
    theme:(id:string)=>{for(const [key,value] of Object.entries(themeCssVariables(THEME_PRESETS.find(theme=>theme.id===id)!.colors)))
      (document.querySelector('.app-shell') as HTMLElement).style.setProperty(key,value);}}});
  return <div className="app-shell app-shell--sidebar-hidden"><section className="workspace">
    {tabs && <DocumentTabs documentMap={new Map(docs.slice(0,2).map((d,i)=>[d.id,{...d,temporaryDraft:i===1,body:i===1?"":d.body}]))}
      previewId="doc-0" pinnedIds={["doc-1"]} activeId="doc-1" onActivate={()=>{}} onClosePinned={()=>{}} />}
    <FlowView searchRevealRequest={reveal} documents={docs} viewKey="m18" activeDocumentId={active} imageAssets={[asset]} onActivate={setActive}
      overviewMode={overviewMode} onOverviewModeChange={setOverviewMode}
      onChange={(id,body)=>setDocs(old=>old.map(d=>d.id===id?{...d,body}:d))}/>
  </section>{resources && <ResourceMaintenanceDialog onClose={()=>setResources(false)}/>}</div>;
}
createRoot(document.getElementById('root')!).render(<Fixture/>);
