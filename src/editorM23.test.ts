import { expect, it } from "vitest";
import { EditorState, type Transaction } from "@codemirror/state";
import { history, undo, redo } from "@codemirror/commands";
import { foldedRanges, foldEffect, syntaxTree } from "@codemirror/language";
import { thoughtRailDetails, parseDetailsBlocks } from "./detailsExtensions";
import { thoughtRailFootnoteExtensions, thoughtRailMarkdownLanguage, thoughtRailInlineStyleRanges, buildToggleInlineMarkerTransaction } from "./editorExtensions";
import { underlineRanges } from "./utils/underline";
import { captureEditorHistory, createEditorStateWithHistory, editorHistoryCache } from "./utils/editorHistoryCache";
import { editorSearchFeedback } from "./utils/searchFeedback";
import { search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { selectionSearchExtension, enableSelectionSearch, captureSearchSelection } from "./selectionSearch";

it("folds an explicit block without editing text, protects selection and expands when search enters", () => {
  const text = "前文\n<details>\n<summary>标题</summary>\n\n正文与资源\n第二行\n</details>\n后文";
  const block = parseDetailsBlocks(text)[0];
  const extensions = [history(), thoughtRailMarkdownLanguage, thoughtRailFootnoteExtensions, thoughtRailDetails];
  let state = EditorState.create({doc:text,selection:{anchor:text.indexOf("资源"),head:text.indexOf("第二行")+2},extensions});
  state = state.update({effects:foldEffect.of({from:block.summaryTo,to:block.to})}).state;
  expect(state.doc.toString()).toBe(text);
  expect(state.selection.main.to).toBeLessThan(block.summaryTo);
  expect(foldedRanges(state).size).toBe(1);
  const broken = state.update({changes:{from:text.indexOf("</details>"),to:text.indexOf("</details>")+10}}).state;
  expect(foldedRanges(broken).size).toBe(0);
  editorHistoryCache.set("m23-fold",captureEditorHistory(state));
  state = createEditorStateWithHistory("m23-fold",text,extensions);
  expect(foldedRanges(state).size).toBe(1);
  state = state.update({selection:{anchor:text.indexOf("正文与资源")}}).state;
  expect(foldedRanges(state).size).toBe(0);
  state = state.update({changes:{from:state.selection.main.head,insert:"新"},userEvent:"input.type"}).state;
  const dispatch = (tr:Transaction) => {state=tr.state;};
  expect(undo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe(text);
  expect(redo({state,dispatch})).toBe(true);expect(state.doc.toString()).toContain("新正文");
  expect(parseDetailsBlocks("```\n"+text+"\n```")).toEqual([]);
  expect(parseDetailsBlocks(text.replace("</details>",""))).toEqual([]);
});

it("keeps footnotes inside their details block when typing outside it", () => {
 const source="<details>\n<summary>标题</summary>\n引用[^1]\n\n[^1]: 说明\n    第二行\n</details>\n后文";
 const block=parseDetailsBlocks(source)[0];
 let state=EditorState.create({doc:source,selection:{anchor:source.length},extensions:[history(),thoughtRailMarkdownLanguage,thoughtRailFootnoteExtensions,thoughtRailDetails]});
 state=state.update({effects:foldEffect.of({from:block.summaryTo,to:block.to})}).state;
 state=state.update({changes:{from:source.length,insert:"新"},userEvent:"input.type"}).state;
 expect(state.doc.toString()).toBe(source+"新");expect(foldedRanges(state).size).toBe(1);
 const dispatch=(tr:Transaction)=>{state=tr.state;};expect(undo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe(source);
});

it("uses both underscore delimiters for underline without formatting paths, destinations or code", () => {
  const text = "_文字_ __双线__ _跨行\n\n内容_ file_name_a [链接](https://x/_url_/a) `__code__` \\_转义_ _未闭合";
  expect(underlineRanges(text).map(r=>text.slice(r.from,r.to))).toEqual(["_文字_","__双线__","_跨行\n\n内容_"]);
  const mixed="```_**绿色粗体**_ __*斜体*__ ~~删除~~``` 后文";
  const styles=thoughtRailInlineStyleRanges(mixed);
  expect(styles.filter(r=>r.className==='tr-underline')).toHaveLength(2);
  expect(styles.some(r=>r.className==='tr-strong')).toBe(true);
  expect(styles.some(r=>r.className==='tr-emphasis')).toBe(true);
  const state=EditorState.create({doc:'__下划线__',extensions:[thoughtRailMarkdownLanguage]});
  expect(syntaxTree(state).toString()).not.toContain('StrongEmphasis');
  let edit=EditorState.create({doc:'甲\n乙',selection:{anchor:0,head:3},extensions:[history()]});
  edit=buildToggleInlineMarkerTransaction(edit,'**').state;expect(edit.doc.toString()).toBe('/**甲\n乙**/');
  edit=buildToggleInlineMarkerTransaction(edit,'**').state;expect(edit.doc.toString()).toBe('甲\n乙');
});

it("reports empty, invalid, scoped and actual selected search matches separately", () => {
  let state=EditorState.create({doc:'cat cat cat',selection:{anchor:4,head:7},extensions:[search(),selectionSearchExtension]});
  state=state.update({effects:setSearchQuery.of(new SearchQuery({search:''}))}).state;
  expect(editorSearchFeedback(state)).toBe('请输入查找内容');
  state=state.update({effects:[captureSearchSelection.of(null),enableSelectionSearch.of(true),setSearchQuery.of(new SearchQuery({search:'cat'}))]}).state;
  expect(editorSearchFeedback(state)).toBe('第 1 处 · 共 1 处');
  state=state.update({effects:setSearchQuery.of(new SearchQuery({search:'dog'}))}).state;
  expect(editorSearchFeedback(state)).toBe('没有匹配');
  state=state.update({effects:setSearchQuery.of(new SearchQuery({search:'[',regexp:true}))}).state;
  expect(editorSearchFeedback(state)).toContain('查询无效');
});
