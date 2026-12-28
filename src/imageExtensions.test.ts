import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  beginThoughtRailImageImport,
  removeThoughtRailImageImport,
  thoughtRailImageExtensions,
  thoughtRailImageImportPosition,
  thoughtRailImageImportRange
} from "./imageExtensions";

describe("ThoughtRail pending image imports", () => {
  it("keeps the eventual insertion point aligned while the author continues typing", () => {
    let state = EditorState.create({ doc: "正文", extensions: thoughtRailImageExtensions });
    state = state.update({
      effects: beginThoughtRailImageImport.of({
        id: "pending-image",
        position: 2,
        status: "pending",
        label: "正在导入图片…"
      })
    }).state;
    state = state.update({ changes: { from: 0, insert: "开头" } }).state;
    expect(thoughtRailImageImportPosition(state, "pending-image")).toBe(4);
    state = state.update({ effects: removeThoughtRailImageImport.of("pending-image") }).state;
    expect(thoughtRailImageImportPosition(state, "pending-image")).toBeNull();
  });
  it("keeps text typed at either edge outside a replaced passage and forgets a passage deleted meanwhile", () => {
    let state = EditorState.create({ doc: "甲乙丙丁", extensions: thoughtRailImageExtensions });
    state = state.update({
      effects: beginThoughtRailImageImport.of({ id: "replace", position: 1, replaceTo: 3, status: "pending", label: "正在导入图片…" })
    }).state;
    state = state.update({ changes: [{ from: 1, insert: "前" }, { from: 3, insert: "后" }] }).state;
    expect(state.doc.toString()).toBe("甲前乙丙后丁");
    expect(thoughtRailImageImportRange(state, "replace")).toEqual({ from: 2, to: 4 });
    state = state.update({ changes: { from: 2, to: 4 } }).state;
    expect(thoughtRailImageImportRange(state, "replace")).toEqual({ from: 2, to: 2 });
  });
});
