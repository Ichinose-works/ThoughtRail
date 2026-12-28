import { EditorSelection, type EditorState, type StateCommand } from "@codemirror/state";
import { parseThoughtRailFootnotes, type ThoughtRailFootnoteDefinition } from "./utils/footnotes";

export function footnoteContentRange(state: EditorState) {
  if (state.selection.ranges.length !== 1) return undefined;
  const range = state.selection.main;
  return parseThoughtRailFootnotes(state.doc.toString()).definitions.find(def => range.from >= def.contentFrom && range.to <= def.to);
}

/** Only the Markdown structure (one tab, four spaces, or a legacy two spaces).
 * Additional indentation is authored content and must survive display/copy. */
export function footnoteIndentSpans(state: EditorState, def: ThoughtRailFootnoteDefinition) {
  const result: { from: number; to: number }[] = [];
  const first = state.doc.lineAt(def.from).number, last = state.doc.lineAt(def.to).number;
  for (let number = first + 1; number <= last; number++) {
    const line = state.doc.line(number), prefix = /^(?:\t| {4}| {2})/.exec(line.text)?.[0];
    if (prefix) result.push({ from: line.from, to: line.from + prefix.length });
  }
  return result;
}

export function pasteFootnoteContent(text: string, state: EditorState): string {
  return footnoteContentRange(state) ? text.replace(/\r\n?|\n/g, "\n    ") : text;
}

export function copyFootnoteContent(text: string, state: EditorState): string {
  const def = footnoteContentRange(state), range = state.selection.main;
  if (!def || range.empty) return text;
  let output = "", position = range.from;
  for (const span of footnoteIndentSpans(state, def)) {
    if (span.to <= range.from || span.from >= range.to) continue;
    output += state.sliceDoc(position, Math.max(position, span.from));
    position = Math.min(range.to, span.to);
  }
  return output + state.sliceDoc(position, range.to);
}

/** Backspace/Delete merge explanation lines, but stop at the note boundary.
 * An explicit range selection can still delete a whole note or cross to prose. */
export function deleteFootnoteContent(backward: boolean): StateCommand {
  return ({ state, dispatch }) => {
    if (state.readOnly || !state.selection.main.empty) return false;
    const def = footnoteContentRange(state);
    if (!def) return false;
    const at = state.selection.main.head, line = state.doc.lineAt(at);
    if (backward && at === def.contentFrom || !backward && at === def.to) return true;
    const spans = footnoteIndentSpans(state, def);
    let from: number, to: number, insert = "";
    if (backward) {
      const prefix = spans.find(span => span.from === line.from);
      if (at > (prefix?.to ?? line.from) || line.number === state.doc.lineAt(def.from).number) return false;
      const previous = state.doc.line(line.number - 1);
      from = previous.to; to = prefix?.to ?? line.from;
      if (previous.from > def.from && !previous.text.length) insert = "    ";
    } else {
      if (at !== line.to || line.number === state.doc.lines) return false;
      const next = state.doc.line(line.number + 1);
      if (next.from > def.to) return true;
      from = at; to = spans.find(span => span.from === next.from)?.to ?? next.from;
    }
    dispatch(state.update({ changes: { from, to, insert }, selection: EditorSelection.cursor(from + insert.length),
      userEvent: backward ? "delete.backward" : "delete.forward", scrollIntoView: true }));
    return true;
  };
}
