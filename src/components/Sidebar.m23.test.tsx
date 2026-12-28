// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Sidebar } from "./Sidebar";
import { buildMockDocuments } from "../data/mock";
let root: Root;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true); vi.stubGlobal("ResizeObserver",class {observe(){} disconnect(){} unobserve(){}}); });
afterEach(async()=>{await act(async()=>root?.unmount());document.body.replaceChildren();vi.unstubAllGlobals();vi.restoreAllMocks();});
it.each(["single","tabs","flow"])("explicit opens once in %s with ordinary clicking disabled",async mode=>{
 const host=document.createElement("div");host.className="app-shell";document.body.append(host);root=createRoot(host);
 const doc={...buildMockDocuments(1)[0],folderId:"inbox"}; const preview=vi.fn(),pin=vi.fn(),select=vi.fn(),peek=vi.fn(),create=vi.fn();
 await act(async()=>root.render(<Sidebar documents={[doc]} folders={[{id:"inbox",name:"未整理",rank:"a0",parentId:null,accent:"#888",sortMode:"manual"}]} activeFolderId="inbox" activeDocumentId={doc.id} previewGuideHeld={false} multiTabEnabled={mode==="tabs"} flowMode={mode==="flow"} singleClickOpens={false} onFolderChange={()=>{}} onPreview={preview} onPin={pin} onPeek={peek} onToggleDocumentSelection={select} onCreateDocumentInFolder={create}/>));
 await act(async()=>host.querySelector<HTMLButtonElement>(".sidebar-recent > button")!.click());
 const row=host.querySelector<HTMLElement>('.sidebar-recent .document-row')!;
 const click=async(options:MouseEventInit)=>act(async()=>{row.querySelector(".document-row__main")!.dispatchEvent(new MouseEvent("click",{bubbles:true,...options}));});
 await click({});expect(preview).not.toHaveBeenCalled();expect(select).not.toHaveBeenCalled();
 await click({ctrlKey:true,shiftKey:true});expect(mode==="tabs"?pin:preview).toHaveBeenCalledExactlyOnceWith(doc.id);expect(select).not.toHaveBeenCalled();
 await click({ctrlKey:true});expect(select).toHaveBeenCalledExactlyOnceWith(doc.id);
 await click({altKey:true});expect(select).toHaveBeenCalledTimes(1);
 await act(async()=>{row.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,cancelable:true}));});
 const menu=[...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
 expect(menu.some(el=>el.textContent===(mode==="flow"?"定位该文档":"打开文档"))).toBe(true);
 await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
});
