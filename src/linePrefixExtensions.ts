import {ChangeSet,EditorState} from "@codemirror/state";
import {isolateHistory} from "@codemirror/commands";
import {type Command} from "@codemirror/view";
import {parseThoughtRailFootnotes} from "./utils/footnotes";
import {onShownText} from "./passageExtensions";
import type {LinePrefixPreset} from "./utils/shortcutPreferences";

const escape=(value:string)=>value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
function prefixPattern(template:string) {
  return new RegExp("^"+template.split("{n}").map(escape).join("[0-9]{1,7}"));
}
export function buildLinePrefixTransaction(state:EditorState,preset:LinePrefixPreset,known:readonly LinePrefixPreset[]) {
  const numbers=new Set<number>();
  for (const range of state.selection.ranges) {
    const first=state.doc.lineAt(range.from).number;
    const last=state.doc.lineAt(range.to>range.from&&state.doc.lineAt(range.to).from===range.to?range.to-1:range.to).number;
    for(let number=first;number<=last;number++) numbers.add(number);
  }
  const notes=parseThoughtRailFootnotes(state.doc.toString()).definitions;
  const lines=[...numbers].sort((a,b)=>a-b).flatMap(number=>{
    const line=state.doc.line(number), definition=notes.find(note=>note.from===line.from);
    const start=definition?.contentFrom??line.from;
    const source=state.sliceDoc(start,line.to), indent=/^[ \t]*/.exec(source)![0];
    const content=source.slice(indent.length);
    return content.trim()?[{from:start+indent.length,content}]:[];
  });
  const current=prefixPattern(preset.template);
  const remove=lines.length>0&&lines.every(line=>current.test(line.content));
  const patterns=[...known].sort((a,b)=>b.template.length-a.template.length).map(item=>prefixPattern(item.template));
  let number=preset.start;
  const changes=lines.map(line=>{
    const match=remove?current.exec(line.content):patterns.map(pattern=>pattern.exec(line.content)).find(Boolean)
      ?? /^(?:[-+*] |[0-9]{1,6}[.)] )/.exec(line.content);
    return {from:line.from,to:line.from+(match?.[0].length??0),insert:remove?"":preset.template.replace("{n}",String(number++))};
  });
  const set=ChangeSet.of(changes,state.doc.length);
  return state.update({changes:set,selection:state.selection.map(set),userEvent:"input.linePrefix",
    annotations:isolateHistory.of("full"),scrollIntoView:true});
}
export const applyLinePrefix=(preset:LinePrefixPreset,known:readonly LinePrefixPreset[]):Command=>view=>{
  if(view.state.readOnly||view.composing||view.compositionStarted) return false;
  const shown=onShownText(view.state,transaction=>view.dispatch(transaction));
  shown.dispatch(buildLinePrefixTransaction(shown.state,preset,known));return true;
};
