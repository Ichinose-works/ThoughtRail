// @vitest-environment jsdom
import {act} from "react";
import {createRoot, type Root} from "react-dom/client";
import {beforeEach,afterEach,it,expect,vi} from "vitest";
import {AggregateMergeDialog} from "./AggregateMergeDialog";
import {getFolderCreationDefaults} from "../services/folderCreation";
import type {AggregateFolder} from "../types";
vi.mock("../services/folderCreation",()=>({getFolderCreationDefaults:vi.fn()}));
let root:Root, host:HTMLDivElement;
const folders:AggregateFolder[] = [
  {id:"b",name:"同时间乙",parentId:null,sortMode:"manual",treeRank:0,directDocumentCount:2,createdAt:1,updatedAt:10},
  {id:"a",name:"同时间甲",parentId:null,sortMode:"manual",treeRank:1,directDocumentCount:3,createdAt:1,updatedAt:20},
  {id:"c",name:"父文件夹",parentId:null,sortMode:"manual",treeRank:2,directDocumentCount:0,createdAt:0,updatedAt:30},
  {id:"d",name:"子文件夹",parentId:"c",sortMode:"manual",treeRank:0,directDocumentCount:0,createdAt:2,updatedAt:40}
];
beforeEach(()=>{vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);host=document.createElement("div");document.body.append(host);root=createRoot(host);vi.mocked(getFolderCreationDefaults).mockResolvedValue({ordinaryDocumentSort:"manual",aggregateDocumentSort:"title"});});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();vi.resetAllMocks();vi.unstubAllGlobals();});
const button=(text:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent===text)!;
const toggle=async(index:number)=>{await act(async()=>host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[index].click());};
it("freezes reviewed folder versions, resolves ties deterministically, and keeps review on failure",async()=>{
  const onMerge=vi.fn().mockRejectedValue(new Error("版本已变化")),onClose=vi.fn();
  const render=(data:AggregateFolder[])=>root.render(<AggregateMergeDialog folders={data} initialId="b" onMerge={onMerge} onClose={onClose}/>);
  await act(async()=>render(folders));expect(button("确认合并").disabled).toBe(true);
  await toggle(1);expect(host.textContent).toContain("合并目标：同时间甲");expect(host.textContent).toContain("目标文档排序：标题");
  await act(async()=>render(folders.map(f=>({...f,updatedAt:99}))));
  await act(async()=>button("确认合并").click());
  expect(onMerge).toHaveBeenCalledExactlyOnceWith({folders:[{id:"a",updatedAt:20},{id:"b",updatedAt:10}],targetId:"a",sortMode:"title"});
  expect(host.textContent).toContain("版本已变化");expect(onClose).not.toHaveBeenCalled();
});
it("rejects nested participants, allows cancel, and prevents repeated submission while busy",async()=>{
  let finish!:()=>void;const onMerge=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;})),onClose=vi.fn();
  await act(async()=>root.render(<AggregateMergeDialog folders={folders} initialId="b" onMerge={onMerge} onClose={onClose}/>));
  await toggle(2);expect(button("确认合并").disabled).toBe(true);expect(host.querySelector('[role="alert"]')?.textContent).toContain("嵌套");
  await toggle(2);await toggle(1);
  await act(async()=>{button("确认合并").click();button("确认合并").click();});
  expect(onMerge).toHaveBeenCalledTimes(1);expect(button("取消").disabled).toBe(true);
  await act(async()=>finish());expect(onClose).toHaveBeenCalledOnce();
});
