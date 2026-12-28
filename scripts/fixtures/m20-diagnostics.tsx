import { createRoot } from "react-dom/client";
import { DiagnosticsDialog } from "../../src/components/DiagnosticsDialog";
import { THEME_PRESETS, themeCssVariables } from "../../src/utils/themePreferences";
import "../../src/workspace.css";
const events = Array.from({length:512},(_,i)=>({id:`synthetic-${i}`,operation:`synthetic.operation.${i}`,kind:i%2?'slow':'failure',count:i+1,firstMs:1791150000000,lastMs:1791150100000+i,sessionId:'synthetic-session',appVersion:'0.1.4',build:'synthetic',libraryKey:'fixture-library',windowKey:'fixture-window',omittedSamples:0}));
Object.assign(window,{__TAURI_INTERNALS__:{invoke:async(command:string,args?:{eventId:string})=>{
  if(command==='diagnostics_index')return {currentSession:{appVersion:'0.1.4',sessionId:'synthetic-session',build:'synthetic'},events,directory:'Synthetic diagnostics; not an actual incident',health:{},measurement:{}};
  if(command==='diagnostics_event'){
    await new Promise(resolve=>setTimeout(resolve,200));
    if(args?.eventId==='synthetic-1')throw new Error('事件已淘汰或不可读（受控测试）');
    return {id:args?.eventId,synthetic:true,first:{records:Array.from({length:120},(_,i)=>({stage:'test.stage',elapsedMs:i,requestId:args?.eventId,caller:'synthetic.rs:1',threadKey:'synthetic-worker'}))}};
  }
  throw new Error('unsupported fixture operation');
}}});
for(const[key,value]of Object.entries(themeCssVariables(THEME_PRESETS.find(t=>t.id==='warm-paper')!.colors)))document.documentElement.style.setProperty(key,String(value));
createRoot(document.getElementById('root')!).render(<DiagnosticsDialog onClose={()=>location.reload()}/>);
