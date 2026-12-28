import { type EditorState, type Range } from "@codemirror/state";
import { Decoration, type WidgetType } from "@codemirror/view";
import { resourceSourceVisible } from "./resourceSourceSelection";

/** Replace an entire dedicated source line, but never its author's newline or inline prose. */
export function resourceDecorations(state: EditorState, from: number, to: number, widget: WidgetType): Range<Decoration>[] {
  const line = state.doc.lineAt(from);
  const sourceVisible = resourceSourceVisible(state, from, to);
  if (!sourceVisible && line.number === state.doc.lineAt(to).number &&
      !state.sliceDoc(line.from, from).trim() && !state.sliceDoc(to, line.to).trim()) {
    // Inclusive block boundaries let CodeMirror replace the whole visual line.
    // Excluding them leaves an empty text block on each side of the widget.
    return [Decoration.replace({ widget, block: true, inclusive: true,
      thoughtRailResourceSource: { from, to } }).range(line.from, line.to)];
  }
  return [
    ...(!sourceVisible ? [Decoration.replace({}).range(from, to)] : []),
    Decoration.widget({ widget, block: true, side: 1 }).range(state.doc.lineAt(to).to)
  ];
}
