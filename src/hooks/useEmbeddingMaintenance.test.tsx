// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEmbeddingMaintenance } from "./useEmbeddingMaintenance";
import type { WindowLibraryContext } from "../services/windowing";
vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn().mockResolvedValue(undefined)}));
vi.mock("@tauri-apps/api/event",()=>({listen:vi.fn()}));
const context: WindowLibraryContext = { windowId:"window-a",libraryId:"library-a",libraryName:"库 A",libraryPath:"C:\\test",bindingGeneration:1 };
let root:Root,host:HTMLDivElement;
const report = vi.fn(),error = vi.fn(),release = vi.fn();
let receive: (event: { payload: unknown }) => void;
function Fixture({ library = context, endpoint="http://localhost:11434" }: { library?:WindowLibraryContext;endpoint?:string }) {
  useEmbeddingMaintenance({enabled:true,context:library,baseUrl:endpoint,model:"model",onReport:report,onError:error});
  return <div className="cm-content" contentEditable suppressContentEditableWarning />;
}
beforeEach(()=>{
  vi.clearAllMocks();Object.assign(globalThis,{IS_REACT_ACT_ENVIRONMENT:true});
  vi.mocked(listen).mockImplementation(async (_name,callback)=>{receive=callback as typeof receive;return release;});
  host=document.createElement("div");document.body.append(host);root=createRoot(host);
});
afterEach(async()=>{await act(async()=>root.unmount());host.remove();});
it("registers under StrictMode without per-window polling, ignores other libraries and keeps scheduling on blur",async()=>{
  await act(async()=>root.render(<StrictMode><Fixture/></StrictMode>));
  const registrations = vi.mocked(invoke).mock.calls.filter(([name,args])=>name==="configure_embedding_maintenance" && (args as {input:{enabled:boolean}}).input.enabled);
  expect(registrations).toHaveLength(1);
  const input=(registrations[0][1] as {input:Record<string,unknown>}).input;
  const value={...input,report:{outcome:"failed",notice:"one result"},error:null};
  await act(async()=>receive({payload:{...value,libraryId:"library-b"}}));
  expect(report).not.toHaveBeenCalled();
  await act(async()=>receive({payload:value}));
  expect(report).toHaveBeenCalledTimes(1);
  const count=vi.mocked(invoke).mock.calls.length;
  await act(async()=>window.dispatchEvent(new Event("blur")));
  expect(invoke).toHaveBeenCalledTimes(count);
  expect(vi.mocked(invoke).mock.calls.some(([name])=>name==="run_daily_embedding_maintenance")).toBe(false);
});
it("notifies edit activity without input contents and coalesces consecutive events",async()=>{
  await act(async()=>root.render(<Fixture/>));
  await act(async()=>{
    host.querySelector(".cm-content")!.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,data:"不得发送的正文"}));
    host.querySelector(".cm-content")!.dispatchEvent(new InputEvent("beforeinput",{bubbles:true,data:"后续正文"}));
  });
  const calls=vi.mocked(invoke).mock.calls.filter(([name])=>name==="notify_embedding_activity");
  expect(calls).toEqual([["notify_embedding_activity"]]);
});
it("does not enable automatic requests for remote models",async()=>{
  await act(async()=>root.render(<Fixture endpoint="https://example.com"/>));
  expect(invoke).not.toHaveBeenCalled();expect(listen).not.toHaveBeenCalled();
});
