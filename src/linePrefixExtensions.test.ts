import {it,expect} from "vitest";
import {EditorState} from "@codemirror/state";
import {history,undo,redo} from "@codemirror/commands";
import {buildLinePrefixTransaction} from "./linePrefixExtensions";
import {DEFAULT_LINE_PREFIX_PRESETS,DEFAULT_SHORTCUT_PREFERENCES,validateShortcutPreferences,validateFolderMoveShortcutBindings,loadShortcutPreferences} from "./utils/shortcutPreferences";
const presets=DEFAULT_LINE_PREFIX_PRESETS;
it.each([false,true])("prefixes actual selected lines, skipping blanks and terminal line (reverse=%s)",reverse=>{
  const body="  甲\n\n\t乙\n尾",end=body.indexOf("尾");
  let state=EditorState.create({doc:body,selection:reverse?{anchor:end,head:0}:{anchor:0,head:end},extensions:history()});
  state=buildLinePrefixTransaction(state,presets[1],presets).state;
  expect(state.doc.toString()).toBe("  1. 甲\n\n\t2. 乙\n尾");expect(state.selection.main.anchor>state.selection.main.head).toBe(reverse);
  state=buildLinePrefixTransaction(state,presets[0],presets).state;
  expect(state.doc.toString()).toBe("  - 甲\n\n\t- 乙\n尾");
  state=buildLinePrefixTransaction(state,presets[0],presets).state;expect(state.doc.toString()).toBe(body);
  const dispatch=(tr:ReturnType<EditorState["update"]>)=>{state=tr.state;};
  expect(undo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe("  - 甲\n\n\t- 乙\n尾");
  expect(redo({state,dispatch})).toBe(true);expect(state.doc.toString()).toBe(body);
});
it("preserves dates, negatives, indentation and note structures",()=>{
  const body="日期2026-09-20\n-123\n\n[^1]: 说明\n    下一段\n        内缩进";
  let state=EditorState.create({doc:body,selection:{anchor:0,head:body.length}});
  state=buildLinePrefixTransaction(state,presets[0],presets).state;
  expect(state.doc.toString()).toBe("- 日期2026-09-20\n- -123\n\n[^1]: - 说明\n    - 下一段\n        - 内缩进");
});
it("only rewrites supported old list prefixes and renumbers a changed preset",()=>{
  const body="3. 甲\n+ 乙\n2026-09-20\n10正文",preset={...presets[1],template:"({n}) ",start:7};
  const state=EditorState.create({doc:body,selection:{anchor:0,head:body.length}});
  expect(buildLinePrefixTransaction(state,preset,[...presets,preset]).newDoc.toString()).toBe("(7) 甲\n(8) 乙\n(9) 2026-09-20\n(10) 10正文");
});
it("persists with existing shortcuts and detects action, preset and folder conflicts",()=>{
  const preset={...presets[0],shortcut:"Ctrl+B"};
  expect(validateShortcutPreferences({...DEFAULT_SHORTCUT_PREFERENCES,linePrefixes:[preset]}).bold).toContain("冲突");
  const preferences={...DEFAULT_SHORTCUT_PREFERENCES,linePrefixes:[{...preset,shortcut:"Ctrl+Alt+1"}]};
  expect(validateShortcutPreferences(preferences)).toEqual({});
  expect(loadShortcutPreferences({getItem:()=>JSON.stringify(preferences)})).toEqual(preferences);
  expect(validateFolderMoveShortcutBindings([{libraryId:"a",folderId:"b",operation:"library",shortcut:"Ctrl+Alt+1"}],preferences)["library:b"]).toContain("冲突");
});
