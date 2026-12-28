import {describe,it,expect} from "vitest";
import {EditorSelection,EditorState} from "@codemirror/state";
import {history,undo,redo} from "@codemirror/commands";
import {foldEffect,foldedRanges} from "@codemirror/language";
import {buildToggleInlineMarkerTransaction,thoughtRailInlineStyleRanges,thoughtRailMarkdownLanguage} from "./editorExtensions";
import {footnoteDocument,footnoteEditingExtensions} from "./footnoteExtensions";

describe("M15 editor behavior",()=>{
  it.each(["*","**","~~"] as const)("formats multiple paragraphs once and toggles with history: %s",marker=>{
    const body="甲\n\n乙与中文\n尾";
    let state=EditorState.create({doc:body,selection:{anchor:body.length,head:0},extensions:history()});
    state=buildToggleInlineMarkerTransaction(state,marker).state;
    expect(state.doc.toString()).toBe("/"+marker+body+marker+"/");
    expect(thoughtRailInlineStyleRanges(state.doc.toString())).toContainEqual({from:0,to:state.doc.length,className:marker==="*"?"tr-emphasis":marker==="**"?"tr-strong":"tr-strike"});
    state=buildToggleInlineMarkerTransaction(state,marker).state; expect(state.doc.toString()).toBe(body);
    const dispatch=(tr:ReturnType<EditorState["update"]>)=>{state=tr.state;};
    expect(undo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe("/"+marker+body+marker+"/");
    expect(redo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe(body);
  });
  it("keeps nested paired formats across paragraphs and excludes escapes and code",()=>{
    const body="**甲\n\n*乙*与~~丙~~**";
    expect(thoughtRailInlineStyleRanges(body).map(x=>x.className)).toEqual(["tr-strong","tr-emphasis","tr-strike"]);
    for(const source of ["\\*甲\n乙*","`*甲*`","*未闭合\n乙"])
      expect(thoughtRailInlineStyleRanges(source)).toEqual([]);
  });
  it("parses a rule without a preceding blank line, never setext headings",()=>{
    const tree=thoughtRailMarkdownLanguage.language.parser.parse("正文\n---\n下一行\n===\n# 标题").toString();
    expect(tree).toContain("HorizontalRule");expect(tree).not.toContain("SetextHeading");expect(tree).toContain("ATXHeading1");
  });
  it.each([false,true])("folding relocates the covered selection without modifying body/history (reverse=%s)",reverse=>{
    const body="正文[^1]\n\n[^1]: 说明\n    后续内容";
    let state=EditorState.create({doc:body,extensions:[history(),footnoteEditingExtensions]});
    const def=state.field(footnoteDocument).index.definitions[0];
    state=state.update({selection:reverse?EditorSelection.range(def.to,0):EditorSelection.range(0,def.to)}).state;
    state=state.update({effects:foldEffect.of({from:def.contentFrom,to:def.to})}).state;
    expect(state.doc.toString()).toBe(body);expect(foldedRanges(state).size).toBe(1);
    expect(state.selection.main.to).toBe(state.field(footnoteDocument).index.references[0].to);
    expect(undo({state,dispatch:()=>{}})).toBe(false);
    state=state.update({selection:{anchor:def.to-2}}).state;
    expect(foldedRanges(state).size).toBe(0);
  });
  it("typing after folding keeps the definition intact and never hides invalidated definitions",()=>{
    let state=EditorState.create({doc:"正文[^1]\n\n[^1]: 说明",extensions:footnoteEditingExtensions});
    let def=state.field(footnoteDocument).index.definitions[0];
    state=state.update({selection:{anchor:def.to}}).state;
    state=state.update({effects:foldEffect.of({from:def.contentFrom,to:def.to})}).state;
    state=state.update({changes:{from:state.selection.main.head,insert:"输入"},userEvent:"input"}).state;
    expect(state.doc.toString()).toBe("正文[^1]输入\n\n[^1]: 说明");
    expect(foldedRanges(state).size).toBe(1);
    def=state.field(footnoteDocument).index.definitions[0];
    state=state.update({changes:{from:def.from,insert:"破坏标记"},userEvent:"input"}).state;
    expect(foldedRanges(state).size).toBe(0);
  });
});
