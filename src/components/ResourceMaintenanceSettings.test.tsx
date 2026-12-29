// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceMaintenanceSettings } from "./ResourceMaintenanceSettings";
import { getResourcePreferences, setResourcePreferences, scanResources, cleanResources, type ResourceInventory } from "../services/fileSnapshots";
vi.mock("../services/fileSnapshots", () => ({ getResourcePreferences:vi.fn(),setResourcePreferences:vi.fn(),scanResources:vi.fn(),cleanResources:vi.fn() }));
vi.mock("../services/windowing", () => ({ broadcastVaultChange:vi.fn().mockResolvedValue(undefined) }));
let root: Root, host: HTMLDivElement;
const inventory: ResourceInventory = { databaseBytes:100,imageBytes:0,fileBytes:900,backupLogicalBytes:1800,
  items:[{id:"chosen",kind:"file",name:"测试文件.bin",sourcePath:"C:\\test.bin",relativePath:"assets/files/chosen.bin",sizeBytes:900,storedBytes:900,contentState:"snapshot",references:{current:0,history:2,trash:0,candidates:0},pendingImport:false,issue:null,referenceToken:"reviewed",originalStatus:"原件可访问",documents:[{documentId:"a",title:"共享文档 A",source:"history",count:2}]}] };
const button = (name:string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find(node=>node.textContent===name)!;
beforeEach(async () => {
  vi.clearAllMocks(); Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  vi.mocked(getResourcePreferences).mockResolvedValue({snapshotLimitBytes:67108864});
  vi.mocked(setResourcePreferences).mockImplementation(async bytes=>({snapshotLimitBytes:bytes}));
  vi.mocked(scanResources).mockResolvedValue(inventory);
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
  await act(async()=>root.render(<ResourceMaintenanceSettings/>));
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
it("loads the library threshold and explicitly restores its default without cleaning existing files",async()=>{
  expect(host.querySelector<HTMLInputElement>('input[type="number"]')!.value).toBe("64");
  expect(button("恢复默认").disabled).toBe(true);
  const limit=host.querySelector<HTMLInputElement>('input[type="number"]')!;
  const enter=(value:string)=>act(async()=>{
    limit.focus();Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(limit,value);
    limit.dispatchEvent(new Event("input",{bubbles:true}));
  });
  await enter("0");await act(async()=>limit.blur());
  expect(setResourcePreferences).not.toHaveBeenCalled();expect(host.textContent).toContain("1 到 4096");
  vi.mocked(setResourcePreferences).mockResolvedValueOnce({snapshotLimitBytes:134217728});
  await enter("128");await act(async()=>limit.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true})));
  expect(setResourcePreferences).toHaveBeenCalledExactlyOnceWith(134217728);
  await act(async()=>button("恢复默认").click());
  expect(setResourcePreferences).toHaveBeenLastCalledWith(67108864);
  expect(cleanResources).not.toHaveBeenCalled();
  expect(host.textContent).toContain("用于以后引用的文件");
});

it("uses the advanced review for referenced files, defaults to current library, and keeps results outside the list",async()=>{
  await act(async()=>button("查看与清理…").click());
  const panel=document.querySelector('[aria-labelledby="resource-title"]')!;
  expect(panel.textContent).toContain("共享文档 A");
  await act(async()=>panel.querySelector<HTMLInputElement>('[aria-label="选择 测试文件.bin"]')!.click());
  expect(button("释放文件快照内容…").disabled).toBe(true);
  await act(async()=>button("高级：释放有引用文件快照…").click());
  await act(async()=>button("释放文件快照内容…").click());
  expect(cleanResources).not.toHaveBeenCalled();
  expect(panel.textContent).toContain("未选择处理旧备份");
  const reviewedReferences = panel.querySelector('.resource-release-confirm .resource-references')!;
  expect(reviewedReferences.textContent).toContain("共享文档 A · 历史 2 条");
  expect(reviewedReferences.closest('details')).toBeNull();
  expect(document.activeElement).toBe(button("确认释放文件内容"));
  await act(async()=>document.activeElement!.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));
  expect(panel.querySelector('.resource-release-confirm')).toBeNull();
  expect(cleanResources).not.toHaveBeenCalled();
  await act(async()=>button("释放文件快照内容…").click());
  vi.mocked(cleanResources).mockResolvedValue({processed:["chosen"],removedLogicalBytes:900,freedBytes:4096,failures:["样本失败"]});
  await act(async()=>button("确认释放文件内容").click());
  expect(cleanResources).toHaveBeenCalledWith({ids:["chosen"],releaseSnapshots:true,includeBackups:false,referenceTokens:{chosen:"reviewed"}});
  expect(panel.querySelector('.resource-dialog__result')!.textContent).toContain("失败 1 项");
  expect(panel.querySelector('.resource-dialog__list .resource-dialog__result')).toBeNull();
  await act(async()=>button("重新扫描").click());
  expect(panel.textContent).toContain("样本失败");
});
it("cleans unreferenced resources without checkbox selection",async()=>{
  await act(async()=>button("查看与清理…").click());
  vi.mocked(cleanResources).mockResolvedValue({processed:[],removedLogicalBytes:0,freedBytes:0,failures:[]});
  await act(async()=>button("立即清理无引用资源").click());
  expect(cleanResources).toHaveBeenCalledWith({ids:[],releaseSnapshots:false,includeBackups:false});
});

it("drops previously scanned filenames and reference details when a document is hidden", async () => {
  await act(async () => button("查看与清理…").click());
  expect(document.querySelector(".resource-dialog")?.textContent).toContain("测试文件.bin");
  await act(async () => window.dispatchEvent(new CustomEvent("thoughtrail:privacy-changed", {
    detail: { documentId: "a", hidden: true }
  })));
  expect(document.querySelector(".resource-dialog")).toBeNull();
  expect(document.body.textContent).not.toContain("测试文件.bin");
});

it("collapses per-resource references and counts shared documents once across sources",async()=>{
  vi.mocked(scanResources).mockResolvedValue({...inventory,items:[{...inventory.items[0],
    references:{current:1,history:2,trash:1,candidates:1},documents:[
      {documentId:"a",title:"共享文档 A",source:"current",count:1},
      {documentId:"a",title:"共享文档 A",source:"history",count:2},
      {documentId:"b",title:"回收文档 B",source:"trash",count:1},
      {documentId:"a",title:"共享文档 A",source:"candidates",count:1}
    ]} ]});
  await act(async()=>button("查看与清理…").click());
  const details=document.querySelector<HTMLDetailsElement>('.resource-dialog__list details')!;
  expect(details.open).toBe(false);
  expect(details.querySelector('summary')!.textContent).toBe("引用来源 · 2 篇文档（当前正文、历史、回收站、候选）");
  await act(async()=>details.querySelector('summary')!.click());
  expect(details.open).toBe(true);
  expect(details.querySelectorAll('li')).toHaveLength(4);
  expect(details.textContent).toContain("共享文档 A · 历史 2 条");
  await act(async()=>details.querySelector('summary')!.click());
  expect(details.open).toBe(false);
  expect(cleanResources).not.toHaveBeenCalled();
});
