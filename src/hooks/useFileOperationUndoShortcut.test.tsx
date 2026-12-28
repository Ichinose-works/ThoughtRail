// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useFileOperationUndoShortcut } from "./useFileOperationUndoShortcut";

it("undoes file operations only while undo is offered, without repeats or input interception", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host=document.createElement("div"); document.body.append(host);
  const root=createRoot(host), undo=vi.fn(async()=>{}), redo=vi.fn();
  const listener=()=>redo(); window.addEventListener("keydown",listener);
  function Probe({enabled}:{enabled:boolean}) {useFileOperationUndoShortcut(enabled,undo); return <><div className="cm-content" contentEditable /><input /></>;}
  const render=async(enabled:boolean)=>act(async()=>root.render(<Probe enabled={enabled}/>));
  const press=async(target:Element,repeat=false,isComposing=false)=>{
    const e=new KeyboardEvent("keydown",{code:"KeyZ",key:"Z",ctrlKey:true,altKey:true,bubbles:true,cancelable:true,repeat,isComposing});
    await act(async()=>{target.dispatchEvent(e);}); return e;
  };
  try {
    await render(true); const editor=host.querySelector(".cm-content")!;
    expect((await press(editor)).defaultPrevented).toBe(true); expect(undo).toHaveBeenCalledTimes(1); expect(redo).not.toHaveBeenCalled();
    await render(false); await press(editor,true); expect(redo).not.toHaveBeenCalled();
    window.dispatchEvent(new KeyboardEvent("keyup",{key:"Z"}));
    expect((await press(editor)).defaultPrevented).toBe(false); expect(redo).toHaveBeenCalledTimes(1);
    await render(true); await press(host.querySelector("input")!); await press(editor,false,true);
    expect(undo).toHaveBeenCalledTimes(1);
  } finally {window.removeEventListener("keydown",listener); await act(async()=>root.unmount()); host.remove(); vi.unstubAllGlobals();}
});
