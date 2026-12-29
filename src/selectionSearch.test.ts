// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { getSearchQuery, replaceAll, search, SearchQuery, setSearchQuery, findNext, openSearchPanel } from "@codemirror/search";
import { captureSearchSelection, enableSelectionSearch, expectSelectionSearchReplacement, externalSearchDocumentUpdate,
  invalidateSearchSelection, registerSelectionSearchEditor, selectionSearchExtension, selectionSearchState } from "./selectionSearch";

const views: EditorView[] = [];
afterEach(() => { views.splice(0).forEach(view => view.destroy()); document.body.replaceChildren(); });
function sample(selected = true) {
  const state = EditorState.create({ doc: "cat xx cat cat yy cat", selection: selected ? { anchor: 14, head: 7 } : { anchor: 7 },
    extensions: [search(), selectionSearchExtension] });
  const view = new EditorView({ state, parent: document.body }); views.push(view);
  openSearchPanel(view);
  view.dispatch({ effects: [captureSearchSelection.of(null), enableSelectionSearch.of(true),
    setSearchQuery.of(new SearchQuery({ search: "cat", replace: "dogs" }))] });
  return view;
}
function matches(state: EditorState) {
  const cursor = getSearchQuery(state).getCursor(state), result: number[][] = [];
  for (let item = cursor.next(); !item.done; item = cursor.next()) result.push([item.value.from, item.value.to]);
  return result;
}
describe("selection-only uses the existing CodeMirror search engine", () => {
  it("freezes one continuous reverse selection and ignores find navigation", () => {
    const view = sample();
    expect(matches(view.state)).toEqual([[7, 10], [11, 14]]);
    findNext(view);
    expect(view.state.field(selectionSearchState).range).toEqual({ from: 7, to: 14 });
    view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: "cat", replace: "$&" })) });
    expect(matches(view.state)).toEqual([[7, 10], [11, 14]]);
  });
  it("takes a passage selected after the panel opened, but keeps an active range when the author merely selects elsewhere", () => {
    const view = sample(false);
    const range = () => view.state.field(selectionSearchState).range;
    expect(range()).toBeNull();
    const select = (anchor: number, head: number, userEvent?: string) => view.dispatch({ selection: { anchor, head }, userEvent });
    select(7, 10); expect(range()).toBeNull();
    select(7, 7, "select.pointer"); expect(range()).toBeNull();
    select(7, 14, "select.pointer"); expect(range()).toEqual({ from: 7, to: 14 });
    expect(matches(view.state)).toEqual([[7, 10], [11, 14]]);
    select(0, 3, "select.pointer"); expect(range()).toEqual({ from: 7, to: 14 });
    view.dispatch({ effects: enableSelectionSearch.of(false) });
    select(0, 3, "select.pointer"); expect(range()).toEqual({ from: 0, to: 3 });
  });
  it("replaces only inside the frozen scope and maps a change at each end", () => {
    const view = sample(); replaceAll(view);
    expect(view.state.doc.toString()).toBe("cat xx dogs dogs yy cat");
    expect(view.state.field(selectionSearchState).range).toEqual({ from: 7, to: 16 });
    view.dispatch({ changes: { from: 0, insert: "前" } });
    expect(view.state.field(selectionSearchState).range).toEqual({ from: 8, to: 17 });
  });
  it("keeps the scope after a planned replacement in a body stored with Windows line breaks", () => {
    const view = new EditorView({ parent: document.body, state: EditorState.create({ doc: "甲\n船乙\n丙船丁",
      selection: { anchor: 2, head: 4 }, extensions: [search(), selectionSearchExtension] }) });
    views.push(view);
    const release = registerSelectionSearchEditor("win", view);
    view.dispatch({ effects: captureSearchSelection.of(null) });
    expectSelectionSearchReplacement("win", "甲\r\n船乙\r\n丙船丁", "甲\r\n小舟乙\r\n丙船丁", [{ from: 2, to: 3, insert: "小舟" }]);
    view.dispatch(externalSearchDocumentUpdate(view, "甲\n小舟乙\n丙船丁"));
    release();
    expect(view.state.doc.toString()).toBe("甲\n小舟乙\n丙船丁");
    expect(view.state.field(selectionSearchState).range).toEqual({ from: 2, to: 5 });
  });
  it("never falls back to full text for empty or invalidated scopes", () => {
    expect(matches(sample(false).state)).toEqual([]);
    const view = sample();
    view.dispatch({ effects: invalidateSearchSelection.of(null) });
    expect(view.state.field(selectionSearchState)).toEqual({ enabled: true, range: null });
    expect(matches(view.state)).toEqual([]);
    expect(view.state.field(selectionSearchState).enabled).toBe(true);
    view.dispatch({ effects: enableSelectionSearch.of(false) });
    expect(matches(view.state)).toHaveLength(4);
  });
});
