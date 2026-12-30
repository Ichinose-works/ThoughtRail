import { EditorSelection, findClusterBreak, type EditorState } from "@codemirror/state";
import type { Command } from "@codemirror/view";
import { onShownText } from "../passageExtensions";

let segmenter: Intl.Segmenter | null | undefined;
function wordSegments(text: string): Array<{ from: number; to: number; whitespace: boolean }> {
  if (segmenter === undefined) segmenter = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
  if (segmenter) return Array.from(segmenter.segment(text), part => ({
    from: part.index, to: part.index + part.segment.length, whitespace: /^\s+$/u.test(part.segment)
  }));
  // Old runtimes retain safe grapheme movement, with Latin words grouped together.
  const result: ReturnType<typeof wordSegments> = [];
  for (let from = 0; from < text.length;) {
    let to = findClusterBreak(text, from);
    const latin = /^[\p{Script=Latin}\p{Number}_][\p{Mark}]*$/u.test(text.slice(from, to));
    while (latin && to < text.length) {
      const next = findClusterBreak(text, to);
      if (!/^[\p{Script=Latin}\p{Number}_][\p{Mark}]*$/u.test(text.slice(to, next))) break;
      to = next;
    }
    result.push({ from, to, whitespace: /^\s+$/u.test(text.slice(from, to)) });
    from = to;
  }
  return result;
}

export function wordBoundary(state: EditorState, position: number, direction: -1 | 1): number {
  const line = state.doc.lineAt(position);
  if (direction === 1 && position === line.to) return Math.min(state.doc.length, position + 1);
  if (direction === -1 && position === line.from) return Math.max(0, position - 1);
  const offset = position - line.from;
  const segments = wordSegments(line.text);
  if (direction === 1) {
    const next = segments.find(part => part.to > offset && !part.whitespace);
    return next ? line.from + next.to : line.to;
  }
  for (let index = segments.length - 1; index >= 0; index--) {
    const part = segments[index];
    if (part.from < offset && !part.whitespace) return line.from + part.from;
  }
  return line.from;
}

export function moveByWord(direction: -1 | 1, extend = false): Command {
  return view => {
    if (view.composing) return false;
    // Words are those that can be seen: a hidden passage does not stop the caret.
    const { state, dispatch } = onShownText(view.state, transaction => view.dispatch(transaction));
    const selection = EditorSelection.create(state.selection.ranges.map(range => {
      const position = !extend && !range.empty
        ? (direction === 1 ? range.to : range.from)
        : wordBoundary(state, range.head, direction);
      return extend ? EditorSelection.range(range.anchor, position) : EditorSelection.cursor(position);
    }), state.selection.mainIndex);
    dispatch(state.update({ selection, scrollIntoView: true, userEvent: "select" }));
    return true;
  };
}
