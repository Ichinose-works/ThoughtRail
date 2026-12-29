import { describe, expect, it, vi } from "vitest";
import { parseWindowSessionPayload, remapSessionDocuments, WindowSessionWriter, type WindowSessionPayload } from "./windowSessions";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES } from "../utils/editorDisplayPreferences";

const payload = (): WindowSessionPayload => ({ version:1,
  sidebar: { folders:["inbox"],aggregateRoot:false,aggregateFolders:[],tags:[],recent:false,documentGroups:[],
    workspace: { sidebarHidden:false,sidebarWidth:260,display:DEFAULT_EDITOR_DISPLAY_PREFERENCES,viewMode:"single",
      activeDocumentId:"a",activeFolderId:"inbox",pinnedIds:["a","b"],documentViews:[{documentId:"a",anchor:2,head:4,scrollTop:50,updatedAt:1}],flowAnchor:null } },
  bodies:[{id:"a",title:"标题",body:"未保存正文"}],temporaryIds:["a","b"],titleDrafts:[{id:"a",initialTitle:"标题",value:"未确认标题",inline:true}],
  sidebarNameDrafts:[],search:{query:"关键词",fields:"body",wholeLibrary:true},selection:{ids:["a"],mode:true,flowOnly:false},
  previewId:"a",dialogs:{settings:false,aiQueue:false,transfer:false}
});

describe("window session persistence",()=>{
  it("restores both combined documents and remaps the return destination to a recovered draft", () => {
    const session = payload();
    session.sidebar!.workspace!.viewMode = "flow";
    session.quickPair = { ids: ["b", "a"], origin: {
      viewMode: "single", activeId: "a", previewId: "b", folderId: "inbox",
      flowAnchor: { key: "inbox:manual::all", anchor: { documentId: "a", anchorOffset: 70 } },
      search: session.search, selection: { ids: ["b", "a"], mode: true, flowOnly: false }
    } };
    const restored = remapSessionDocuments(parseWindowSessionPayload(session)!, { a: "recovered-a" });
    expect(restored.quickPair?.ids).toEqual(["b", "recovered-a"]);
    expect(restored.quickPair?.origin).toMatchObject({ activeId: "recovered-a", selection: { ids: ["b", "recovered-a"] } });
    expect(restored.quickPair?.origin.flowAnchor?.anchor).toMatchObject({ documentId: "recovered-a", anchorOffset: 70 });
    expect(restored.sidebar?.workspace?.viewMode).toBe("flow");
    expect(parseWindowSessionPayload({ ...session, quickPair: { ...session.quickPair, ids: ["a", "a"] } })?.quickPair).toBeUndefined();
  });
  it("routes recovery copies through tabs, caret and drafts without changing original text",()=>{
    const original=payload();const restored=remapSessionDocuments(original,{a:"copy"});
    expect(restored.sidebar?.workspace?.pinnedIds).toEqual(["copy","b"]);
    expect(restored.sidebar?.workspace?.documentViews[0]).toMatchObject({documentId:"copy",anchor:2,head:4});
    expect(restored.titleDrafts[0]).toMatchObject({id:"copy",value:"未确认标题"});
    expect(restored.temporaryIds).toEqual(["b"]);expect(restored.bodies).toEqual([]);
    expect(restored.search).toEqual(original.search);expect(original.bodies[0].body).toBe("未保存正文");
  });
  it("rejects invalid envelopes and preserves valid search and selection",()=>{
    expect(parseWindowSessionPayload(payload())?.search.fields).toBe("body");
    expect(parseWindowSessionPayload({...payload(),bodies:[{}]})).toBeNull();
    expect(parseWindowSessionPayload({...payload(),version:9})).toBeNull();
    expect(parseWindowSessionPayload({...payload(),flowPlaces:["inbox","tag:夜班"]})?.flowPlaces).toEqual(["inbox","tag:夜班"]);
    expect(parseWindowSessionPayload({...payload(),flowPlaces:[1]})).toMatchObject({ version:1, flowPlaces:undefined });
  });
  it("serializes snapshots, freezes input, retries failed writes and skips unchanged snapshots",async()=>{
    let release!:()=>void; const values:string[]=[];
    const write=vi.fn(async(item:WindowSessionPayload)=>{values.push(item.search.query);if(values.length===1)await new Promise<void>(resolve=>{release=resolve;});});
    const writer=new WindowSessionWriter(write), first=payload();
    const a=writer.save(first);await Promise.resolve();await Promise.resolve();
    first.search.query="后输入";const b=writer.save(first);release();await Promise.all([a,b]);
    expect(values).toEqual(["关键词","后输入"]);await writer.save(first);expect(write).toHaveBeenCalledTimes(2);
    const retry=vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(undefined);
    const failed=new WindowSessionWriter(retry);await expect(failed.save(first)).rejects.toThrow("disk full");
    await failed.save(first);expect(retry).toHaveBeenCalledTimes(2);
  });
});
