import { useState, type CSSProperties } from "react";
import { createRoot } from "react-dom/client";
import { EditorView } from "@codemirror/view";
import { MarkdownEditor } from "../../src/components/MarkdownEditor";
import { ImageViewer } from "../../src/components/ImageViewer";
import { FileReferenceDialog } from "../../src/components/FileReferenceDialog";
import { ResourceObjectMenu } from "../../src/components/ResourceObjectMenu";
import { EditorDisplayDialog } from "../../src/components/EditorDisplayDialog";
import { editorDisplayCssVariables, loadEditorDisplayPreferences, persistEditorDisplayPreferences } from "../../src/utils/editorDisplayPreferences";
import { DEFAULT_THEME_PREFERENCES } from "../../src/utils/themePreferences";
import { fileReferenceMarkdown } from "../../src/fileReferenceExtensions";
import type { ImageAsset } from "../../src/types";

const canvas=document.createElement("canvas");canvas.width=240;canvas.height=100;
const context=canvas.getContext("2d")!;context.fillStyle="#a1b6df";context.fillRect(0,0,240,100);
const bytes=Uint8Array.from(atob(canvas.toDataURL().split(",")[1]),c=>c.charCodeAt(0));
const asset:ImageAsset={id:"00000000-0000-4000-8000-000000000001",sha256:"fixture",relativePath:"assets/test.png",mimeType:"image/png",sizeBytes:bytes.length,createdAt:1};
canvas.width = 200; canvas.height = 1200;
context.fillStyle = "#777799"; context.fillRect(0, 0, canvas.width, canvas.height);
const portraitBytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
const portrait: ImageAsset = { ...asset, id: "00000000-0000-4000-8000-000000000003", sha256: "portrait", sizeBytes: portraitBytes.length };
canvas.width = 1176; canvas.height = 540;
context.fillStyle = "#406886"; context.fillRect(0, 0, canvas.width, canvas.height);
const landscapeBytes = Uint8Array.from(atob(canvas.toDataURL().split(",")[1]), c => c.charCodeAt(0));
const landscape: ImageAsset = { ...asset, id: "00000000-0000-4000-8000-000000000004", sha256: "landscape", sizeBytes: landscapeBytes.length };
const assets = [asset, portrait, landscape];
const file={id:"00000000-0000-4000-8000-000000000002",fileName:"测试文档.txt",sourcePath:"C:\\Synthetic\\测试文档.txt",relativePath:"assets/test.bin",sha256:"fixture",sizeBytes:11,createdAt:1};
let opens=0;
Object.assign(window,{__TAURI_INTERNALS__:{invoke:async(command:string,args?:{input?:{id?:string}})=>{
  if(command==="read_image_asset")return args?.input?.id === portrait.id ? portraitBytes : args?.input?.id === landscape.id ? landscapeBytes : bytes;
  if(command==="get_file_snapshot")return file;
  if(command==="compare_file_snapshot")return{status:"equal"};
  if(command==="open_file_snapshot"){opens++;return null;}
  return null;
}}});
const secondary = new URLSearchParams(location.search).has("height");
const source = secondary ? ["前文", "![横向截图](thoughtrail-asset://" + landscape.id + ")", "正文",
  // An unsized 1:6 portrait follows the default rule; the same picture with a stored width does not.
  "![竖图](thoughtrail-asset://" + portrait.id + ")",
  "正文", "![小图](thoughtrail-asset://" + asset.id + ")",
  "正文", '![宽度竖图](thoughtrail-asset://' + portrait.id + ' "tr-width=600")', "后文\n".repeat(24)].join("\n") :
  `前文\n${fileReferenceMarkdown(file)}\n中间\n---\n![测试图片](thoughtrail-asset://${asset.id})\n后文`;
function Fixture(){
 const [body,setBody]=useState(source);
 const [preferences, setPreferences] = useState(() => loadEditorDisplayPreferences());
 const [settings, setSettings] = useState(false);
 Object.assign(window,{resourceProbe:{source,body:()=>body,opens:()=>opens,view:()=>EditorView.findFromDOM(document.querySelector<HTMLElement>(".cm-editor")!)}});
 return <div className="app-shell app-shell--sidebar-hidden" style={editorDisplayCssVariables(preferences) as CSSProperties}><section className="workspace">
   {secondary && <button onClick={() => setSettings(true)}>正文显示</button>}
   <div data-editor-viewport="" style={{height: secondary ? 690 : "100%", overflow: "auto"}}>
     <MarkdownEditor documentId="resources" value={body} imageAssets={assets} onChange={setBody} ariaLabel="正文"/>
   </div><ImageViewer/><FileReferenceDialog/><ResourceObjectMenu/>
   {settings && <EditorDisplayDialog preferences={preferences} themePreferences={DEFAULT_THEME_PREFERENCES}
     onChange={next => {setPreferences(next); persistEditorDisplayPreferences(next);}} onThemeChange={() => {}} onClose={() => setSettings(false)}/>}
 </section></div>;
}
createRoot(document.getElementById("root")!).render(<Fixture/>);
