// @vitest-environment jsdom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {afterEach,expect,it,vi} from "vitest";
import {AskHost} from "./AskDialog";
import {TrashDialog} from "./TrashDialog";
import type {ThoughtDocument} from "../types";
let dispose: (()=>Promise<void>) | undefined;
afterEach(async()=>{await dispose?.();vi.unstubAllGlobals();});
it("freezes clear targets before confirmation and preserves selection when cancelled",async()=>{
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const host=document.createElement("div");document.body.append(host);const root=createRoot(host);
  dispose=async()=>{await act(async()=>root.unmount());host.remove();};
  const onDelete=vi.fn();
  const doc=(id:string)=>({id,title:id,body:"正文",updatedLabel:"今天"}) as ThoughtDocument;
  const render=async(ids:string[])=>act(async()=>root.render(<><TrashDialog documents={ids.map(doc)} restoringId={null} deletingId={null}
    error={null} notice={null} onClose={vi.fn()} onRestore={vi.fn()} onPermanentlyDelete={onDelete}/><AskHost/></>));
  const button=(text:string)=>[...host.querySelectorAll("button")].find(x=>x.textContent===text)!;
  const click=async(element:HTMLElement)=>act(async()=>element.click());
  await render(["甲","乙"]);
  await click(button("选择"));
  await click(host.querySelector('input[aria-label="选择 甲"]')!);
  await click(button("彻底删除 1 篇…"));
  expect(host.querySelector('.ask-dialog')?.textContent).toContain("彻底删除《甲》？");
  await click(button("取消"));
  expect((host.querySelector('input[aria-label="选择 甲"]') as HTMLInputElement).checked).toBe(true);
  expect(onDelete).not.toHaveBeenCalled();
  await click(button("完成"));
  await click(button("清空…"));
  await render(["乙","丙"]); // Another window restores 甲 and trashes 丙 while confirmation is open.
  expect(host.querySelector('.ask-dialog')?.textContent).toContain("《甲》《乙》");
  await click(button("彻底删除"));
  expect(onDelete).toHaveBeenCalledExactlyOnceWith(["甲","乙"]);
});
