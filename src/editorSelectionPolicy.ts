import {
  ChangeSet,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  Text,
  Transaction,
  type Extension,
  type TransactionSpec
} from "@codemirror/state";
import { EditorView, keymap, ViewPlugin, type MouseSelectionStyle, type ViewUpdate } from "@codemirror/view";

/*
 * ThoughtRail allows several selected passages, but never several carets.
 * Ctrl+drag appends a passage; a Ctrl click is an ordinary click. Copy, cut,
 * deletion and format commands keep CodeMirror's per-range behavior, while text
 * input (typing, IME, paste, completion) replaces only the main passage.
 */

/** Removes carets from a multi-range selection, or returns null when nothing changes. */
export function selectionWithoutExtraCarets(selection: EditorSelection): EditorSelection | null {
  if (selection.ranges.length < 2 || selection.ranges.every(range => !range.empty)) return null;
  if (selection.main.empty) return EditorSelection.create([selection.main]);
  const ranges = selection.ranges.filter(range => !range.empty);
  return EditorSelection.create(ranges, ranges.indexOf(selection.main));
}

/** Text input events that must not be repeated in every selected passage. */
const SINGLE_TARGET_INPUT = ["input.type", "input.paste", "input.complete", "input.drop"];

function touches(from: number, to: number, range: { from: number; to: number }) {
  return from <= range.to && to >= range.from;
}

/**
 * When an input transaction still edits several selected passages, keeps the
 * edit made to the main passage and drops its copies in the other passages.
 * Changes elsewhere (for example a generated footnote definition) are kept.
 */
export function restrictInputToMainRange(tr: Transaction): TransactionSpec | null {
  const start = tr.startState.selection;
  if (!tr.docChanged || start.ranges.length < 2 || !SINGLE_TARGET_INPUT.some(event => tr.isUserEvent(event))) return null;
  const main = start.main;
  const others = start.ranges.filter((_range, index) => index !== start.mainIndex);
  const kept: { from: number; to: number; insert: string }[] = [];
  const dropped: { from: number; to: number; insert: string }[] = [];
  let mainTouched = false;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    const change = { from: fromA, to: toA, insert: inserted.toString() };
    const atMain = touches(fromA, toA, main);
    mainTouched ||= atMain;
    (!atMain && others.some(range => touches(fromA, toA, range)) ? dropped : kept).push(change);
  }, true);
  if (!mainTouched || !dropped.length) return null;
  const length = tr.startState.doc.length;
  const keep = ChangeSet.of(kept, length);
  // Map positions from the full result back to the document with only the kept edits.
  const back = ChangeSet.of(dropped, length).map(keep).invert(keep.apply(tr.startState.doc));
  const head = tr.newSelection.main;
  const userEvent = tr.annotation(Transaction.userEvent);
  const addToHistory = tr.annotation(Transaction.addToHistory);
  return {
    changes: keep,
    selection: EditorSelection.create([EditorSelection.range(back.mapPos(head.anchor), back.mapPos(head.head))]),
    effects: StateEffect.mapEffects(tr.effects, back),
    scrollIntoView: tr.scrollIntoView,
    annotations: [
      ...(userEvent ? [Transaction.userEvent.of(userEvent)] : []),
      ...(addToHistory === undefined ? [] : [Transaction.addToHistory.of(addToHistory)])
    ]
  };
}

const selectionPolicyFilter = Prec.highest(EditorState.transactionFilter.of(tr => {
  const restricted = restrictInputToMainRange(tr);
  if (restricted) return restricted;
  const sanitized = selectionWithoutExtraCarets(tr.newSelection);
  return sanitized ? [tr, { selection: sanitized, sequential: true }] : tr;
}));

/** Drops the other selected passages before text is inserted. */
export function keepMainSelectionOnly(view: EditorView): false {
  const { selection } = view.state;
  if (selection.ranges.length > 1) {
    view.dispatch({ selection: EditorSelection.create([selection.main]), userEvent: "select" });
  }
  return false;
}

// WebView2 can keep preedit outside the editable DOM. The selection then stays
// painted, and CodeMirror, undo and autosave only see the accepted candidate.
interface SelectionEditContext {
  readonly text: string;
  oncompositionstart: (() => void) | null;
  oncompositionend: ((event: CompositionEvent) => void) | null;
  ontextupdate: ((event: { text: string }) => void) | null;
  oncharacterboundsupdate: ((event: { rangeStart: number; rangeEnd: number }) => void) | null;
  updateControlBounds(rect: DOMRect): void;
  updateSelectionBounds(rect: DOMRect): void;
  updateCharacterBounds(start: number, rects: DOMRect[]): void;
}

const selectedTextInput = ViewPlugin.fromClass(class {
  context: SelectionEditContext | null = null;
  preedit: HTMLSpanElement | null = null;
  get dom() { return this.view.contentDOM as HTMLElement & { editContext?: SelectionEditContext | null }; }
  constructor(readonly view: EditorView) { this.sync(); }
  update(update: ViewUpdate) {
    // Even ordinary typing can leave a selection, e.g. wrapping it in parentheses.
    if (update.docChanged || (this.preedit && !update.startState.selection.main.eq(update.state.selection.main))) this.destroy();
    this.sync();
  }
  sync() {
    const { view, dom } = this;
    const { state } = view;
    const EditContext = (window as Window & { EditContext?: new () => SelectionEditContext }).EditContext;
    if (!EditContext || state.selection.main.empty || state.readOnly || !state.facet(EditorView.editable)) {
      this.destroy();
      return;
    }
    if (this.context || dom.editContext) return;
    const context = new EditContext();
    this.context = context;
    const insert = (text: string, userEvent: string) => {
      if (!text || this.context !== context) return;
      keepMainSelectionOnly(view);
      view.dispatch(view.state.replaceSelection(text), { userEvent, scrollIntoView: true });
    };
    context.oncompositionstart = () => {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { yMargin: 32 }) });
      this.preedit = document.createElement("span");
      this.preedit.className = "tr-ime-preedit";
      view.dom.append(this.preedit);
      // EditContext events don't bubble to CodeMirror or the app's composition guards.
      dom.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    };
    context.ontextupdate = event => {
      if (this.preedit) this.preedit.textContent = context.text;
      else insert(event.text, "input.type");
    };
    context.oncharacterboundsupdate = ({ rangeStart, rangeEnd }) => {
      const label = this.preedit;
      const { head, anchor } = view.state.selection.main;
      const pos = view.coordsAtPos(head, head > anchor ? -1 : 1);
      if (!label || !pos) return;
      const editor = view.dom.getBoundingClientRect();
      const top = pos.bottom + label.offsetHeight > innerHeight ? pos.top - label.offsetHeight : pos.bottom;
      label.style.left = Math.max(0, Math.min(pos.left - editor.left, editor.width - label.offsetWidth)) + "px";
      label.style.top = top - editor.top + "px";
      // Anchor the native candidate window to the preview, outside the selected text.
      const rect = label.getBoundingClientRect();
      context.updateControlBounds(editor);
      context.updateSelectionBounds(rect);
      context.updateCharacterBounds(rangeStart, Array(rangeEnd - rangeStart).fill(rect));
    };
    context.oncompositionend = event => {
      this.endComposition(event.data);
      insert(event.data, "input.type.compose.start");
    };
    dom.editContext = context;
  }
  endComposition(data: string) {
    if (!this.preedit) return;
    this.preedit.remove();
    this.preedit = null;
    this.dom.dispatchEvent(new CompositionEvent("compositionend", { data, bubbles: true }));
  }
  destroy() {
    const context = this.context;
    if (!context) return;
    // Detaching can itself fire compositionend with uncommitted text.
    context.oncompositionstart = context.oncompositionend = context.ontextupdate = context.oncharacterboundsupdate = null;
    this.context = null;
    this.dom.editContext = null;
    this.endComposition("");
  }
});

// CodeMirror's own composing flag requires a DOM edit. Include our external
// preedit so the same shortcut, side draft and folding guards stay in force.
export class ThoughtRailEditorView extends EditorView {
  override get composing() { return super.composing || !!this.plugin(selectedTextInput)?.preedit; }
}

// Fallback for contenteditable hosts without EditContext. Clearing the last
// letter leaves a deletion even though the IME committed nothing.
const preserveCompositionSelection = ViewPlugin.fromClass(class {
  start: EditorState | null = null;
  destroy() { this.start = null; }
  update(update: ViewUpdate) {
    if (this.start && update.transactions.some(tr => tr.docChanged && !tr.isUserEvent("input.type.compose"))) {
      this.start = null;
    }
  }
}, {
  eventHandlers: {
    compositionstart(_event, view) {
      keepMainSelectionOnly(view);
      this.start = view.state.selection.main.empty || view.plugin(selectedTextInput)?.context ? null : view.state;
    },
    compositionend(event, view) {
      if (event.data !== "") this.start = null;
      const start = this.start;
      if (!start) return;
      // CodeMirror may have queued the final DOM change in its compositionend observer.
      queueMicrotask(() => {
        if (this.start !== start || view.compositionStarted) return;
        this.start = null;
        const { from, to } = start.selection.main;
        // Never replace a partial commit or duplicate text restored by the IME.
        if (!view.state.doc.eq(start.doc.replace(from, to, Text.empty))) return;
        view.dispatch({
          changes: { from, insert: start.doc.slice(from, to) },
          selection: start.selection,
          userEvent: "input.type.compose",
          filter: false
        });
      });
    }
  }
});

const appendsRange = (event: MouseEvent) =>
  /Mac|iPhone|iPad/.test(navigator.platform) ? event.metaKey : event.ctrlKey;

/**
 * Ctrl+drag appends a passage. Without dragging, the click places one caret
 * on mouse up. Existing passages stay visible while the button is held.
 */
const appendRangeByPointer = EditorView.mouseSelectionStyle.of((view, event): MouseSelectionStyle | null => {
  if (event.button !== 0 || event.detail > 1 || event.shiftKey || event.altKey || !appendsRange(event)) return null;
  const owner = view.dom.ownerDocument;
  const at = (input: MouseEvent) => view.posAtCoords({ x: input.clientX, y: input.clientY }, false);
  let start = at(event);
  let original = view.state.selection;
  let appended = false, released = false;
  const caret = () => EditorSelection.create([EditorSelection.cursor(start)]);
  const stop = () => {
    owner.removeEventListener("mouseup", up, true);
    owner.removeEventListener("mousemove", move, true);
    owner.removeEventListener("dragstart", stop, true);
  };
  // Runs before CodeMirror's own mouseup, which may ask get() once more.
  const finish = () => {
    stop();
    released = true;
    if (!appended && view.dom.isConnected) view.dispatch({ selection: caret(), userEvent: "select.pointer" });
  };
  const up = (input: MouseEvent) => { if (input.button === 0) finish(); };
  // A button released outside the window never sends mouseup here.
  const move = (input: MouseEvent) => { if (input.buttons === 0) finish(); };
  owner.addEventListener("mouseup", up, true);
  owner.addEventListener("mousemove", move, true);
  // Dragging a selected passage is a text drag; the drop sets the selection.
  owner.addEventListener("dragstart", stop, true);
  return {
    update(update) {
      if (update.docChanged) {
        start = update.changes.mapPos(start);
        original = original.map(update.changes);
      }
      return false;
    },
    get(current) {
      const passages = original.ranges.filter(range => !range.empty);
      const pos = at(current);
      if (!released) appended = pos !== start;
      if (!appended) return released || !passages.length ? caret() : original;
      return EditorSelection.create([...passages, EditorSelection.range(start, pos)], passages.length);
    }
  };
});

export const thoughtRailSelectionPolicy: Extension = [
  EditorState.allowMultipleSelections.of(true),
  selectionPolicyFilter,
  appendRangeByPointer,
  Prec.highest([
    selectedTextInput,
    preserveCompositionSelection,
    EditorView.domEventHandlers({
      keydown(event, view) {
        // IME keys (keyCode 229) start a composition in the main passage only.
        return event.keyCode === 229 || event.key === "Process" ? keepMainSelectionOnly(view) : false;
      },
      beforeinput(event, view) {
        return event.inputType.startsWith("insert") ? keepMainSelectionOnly(view) : false;
      },
      paste: (_event, view) => keepMainSelectionOnly(view),
      drop: (_event, view) => keepMainSelectionOnly(view)
    }),
    // Enter and its variants run commands that would otherwise edit every passage.
    keymap.of(["Enter", "Shift-Enter", "Mod-Enter"].map(key => ({ key, run: keepMainSelectionOnly })))
  ]),
  // Only the main passage receives input, so only it shows a caret. The focused
  // selector outranks CodeMirror's own rule that shows every cursor.
  EditorView.baseTheme({
    ".tr-ime-preedit": {
      position: "absolute", zIndex: "5", pointerEvents: "none", whiteSpace: "pre", maxWidth: "100%", overflow: "hidden",
      padding: "1px 6px", background: "var(--paper)", border: "1px solid var(--line)",
      borderRadius: "4px", textDecoration: "underline", lineHeight: "1.4"
    },
    ".cm-cursor-secondary, &.cm-focused > .cm-scroller > .cm-cursorLayer .cm-cursor-secondary": { display: "none" }
  })
];
