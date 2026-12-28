import { describe, expect, it } from "vitest";
import { EditorState, type Transaction } from "@codemirror/state";
import { history, historyField, isolateHistory, redo, undo } from "@codemirror/commands";
import { changeSignature, cutSignatures } from "./sideCutHistory";

describe("side cut history signatures", () => {
  it("match the editor's own undo and redo of a cut, also after the history cache round trip", () => {
    const before = "甲乙丙\n丁戊🚆己\n庚";
    const ranges = [{ from: 1, to: 2 }, { from: 6, to: 9 }];
    let state = EditorState.create({ doc: "甲乙丙\n丁戊🚆己", extensions: history() });
    const steps: Transaction[] = [];
    const dispatch = (tr: Transaction) => { state = tr.state; steps.push(tr); };
    // Typing right before the cut must not share its undo step.
    dispatch(state.update({ changes: { from: state.doc.length, insert: "\n庚" }, userEvent: "input.type" }));
    expect(state.doc.toString()).toBe(before);
    dispatch(state.update({ changes: ranges.map(({ from, to }) => ({ from, to, insert: "" })), userEvent: "delete.cut",
      annotations: isolateHistory.of("full") }));
    const expected = cutSignatures(before, ranges);
    expect(changeSignature(steps[1].changes)).toBe(expected.cut);

    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.toString()).toBe(before);
    expect(steps[2].isUserEvent("undo")).toBe(true);
    expect(changeSignature(steps[2].changes)).toBe(expected.restore);

    // Switching tabs serializes the history and rebuilds the editor from it.
    const cached = state.toJSON({ history: historyField });
    state = EditorState.fromJSON(cached, { extensions: history() }, { history: historyField });
    expect(redo({ state, dispatch })).toBe(true);
    expect(steps[3].isUserEvent("redo")).toBe(true);
    expect(changeSignature(steps[3].changes)).toBe(expected.cut);
    expect(undo({ state, dispatch })).toBe(true);
    expect(changeSignature(steps[4].changes)).toBe(expected.restore);
    // Undoing the typing is not mistaken for the cut.
    expect(undo({ state, dispatch })).toBe(true);
    expect(changeSignature(steps[5].changes)).not.toBe(expected.restore);
  });
});
