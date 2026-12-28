// @vitest-environment jsdom
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fileReferenceExtensions } from "./fileReferenceExtensions";
import { installResourceDropHandlers, resourceDropPosition } from "./resourceDrop";
import { importDroppedFiles } from "./services/fileDrop";
import type { ImageAsset } from "./types";
vi.mock("./services/fileDrop", () => ({ importDroppedFiles: vi.fn() }));
vi.mock("./services/fileSnapshots", () => ({ runFileReferenceOperation: (run: () => unknown) => run(), getFileSnapshot: vi.fn().mockRejectedValue(new Error("test")), hasSnapshotContent: () => true }));
let view: EditorView, surface: HTMLElement, release: () => void;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver",class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(window,"requestAnimationFrame").mockReturnValue(1);
  vi.spyOn(window,"cancelAnimationFrame").mockReturnValue(undefined);
});
afterEach(() => { release?.(); view?.destroy(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
function editor(body: string, className = "single-view", importer?: (file: File) => Promise<ImageAsset>) {
  surface = document.createElement("main"); surface.className = className; document.body.append(surface);
  view = new EditorView({ parent:surface, state:EditorState.create({ doc:body, extensions:fileReferenceExtensions }) });
  vi.spyOn(view.contentDOM,"getBoundingClientRect").mockReturnValue({ top:100,bottom:150,left:40,right:400 } as DOMRect);
  vi.spyOn(view,"posAtCoords").mockReturnValue(1);
  release = installResourceDropHandlers(view,() => importer);
}
function drop(target:HTMLElement,y=200,types=["Files"]) {
  const event = new Event("drop",{bubbles:true,cancelable:true});
  Object.assign(event,{clientX:100,clientY:y,dataTransfer:{types,files:[new File(["file"],"sample.txt")]}});
  target.dispatchEvent(event); return event;
}
const snapshot = { id:"018e76da-531e-7df7-94d8-3c50ac415e08",fileName:"sample.txt" };
it.each(["", "正文"])("inserts on the blank body/end, not the prior cursor (%s)",async body => {
  editor(body);
  vi.mocked(importDroppedFiles).mockResolvedValue({snapshots:[snapshot] as never,indices:[0],errors:[]});
  expect(drop(surface).defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(view.state.doc.toString()).toContain(`thoughtrail-file://${snapshot.id}`));
  expect(view.state.doc.toString().startsWith(body)).toBe(true);
});
it("keeps the exact content drop position mapped while ordinary imports are pending",async () => {
  editor("甲乙丙");
  let complete!: (value: Awaited<ReturnType<typeof importDroppedFiles>>) => void;
  vi.mocked(importDroppedFiles).mockImplementation(() => new Promise(resolve => { complete=resolve; }));
  drop(view.contentDOM,120);
  view.dispatch({changes:{from:0,insert:"前"}});
  complete({snapshots:[snapshot] as never,indices:[0],errors:[]});
  await vi.waitFor(() => expect(view.state.doc.toString()).toContain("thoughtrail-file://"));
  expect(view.state.doc.toString()).toMatch(/^前甲\n\[sample/);
  expect(view.state.doc.toString()).toMatch(/乙丙$/);
});
it("does not capture controls, scrollbars, text drags or space between flow cards",() => {
  editor("正文","flow-card");
  const button=document.createElement("button");surface.append(button);
  expect(drop(button).defaultPrevented).toBe(false);
  expect(drop(surface,200,["text/plain"]).defaultPrevented).toBe(false);
  const gap=document.createElement("div");gap.className="flow-scroll";document.body.append(gap);
  expect(drop(gap).defaultPrevented).toBe(false);
  Object.defineProperties(surface,{offsetWidth:{value:220},clientWidth:{value:200}});
  vi.spyOn(surface,"getBoundingClientRect").mockReturnValue({left:0,top:0} as DOMRect);
  expect(resourceDropPosition(view,{target:surface,clientX:210,clientY:200})).toBeNull();
  expect(importDroppedFiles).not.toHaveBeenCalled();
});
it("does not write a delayed import into a newly opened editor",async () => {
  editor("原文");
  let complete!: (value: Awaited<ReturnType<typeof importDroppedFiles>>) => void;
  vi.mocked(importDroppedFiles).mockImplementation(() => new Promise(resolve => { complete=resolve; }));
  const error=vi.fn();window.addEventListener("thoughtrail-file-import-error",error);
  drop(surface);release();view.destroy();surface.remove();
  editor("另篇");
  complete({snapshots:[snapshot] as never,indices:[0],errors:[]});
  await vi.waitFor(() => expect(error).toHaveBeenCalledOnce());
  expect(view.state.doc.toString()).toBe("另篇");
  window.removeEventListener("thoughtrail-file-import-error",error);
});
