import { underlineRanges } from "./utils/underline";
import { blockFormatRanges, maskBlockFormatMarkers } from "./utils/blockFormat";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { moveByWord } from "./utils/editorWordNavigation";
import { EDITOR_BOLD_STYLE } from "./utils/editorTypography";
import { isolateHistory, moveLineDown, moveLineUp, redo } from "@codemirror/commands";
import { markdown, markdownKeymap } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree, unfoldEffect } from "@codemirror/language";
import {
  Compartment,
  EditorSelection,
  EditorState,
  Prec,
  StateEffect,
  StateField,
  type Extension,
  type Transaction
} from "@codemirror/state";
import {
  type Command,
  Decoration,
  type DecorationSet,
  EditorView,
  hoverTooltip,
  type KeyBinding,
  keymap,
  ViewPlugin,
  type ViewUpdate,
  WidgetType
} from "@codemirror/view";
import { styleTags, tags } from "@lezer/highlight";
import {
  buildThoughtRailFootnoteInsertion,
  findThoughtRailFootnoteAt,
  findThoughtRailFootnoteDefinition,
  findThoughtRailFootnoteReference,
  markdownWithoutFootnoteStructure,
  parseThoughtRailFootnotes
} from "./utils/footnotes";
import { footnoteDocument, footnoteEditingExtensions } from "./footnoteExtensions";
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  shortcutToCodeMirrorKey,
  shortcutMatchesEvent,
  type ShortcutPreferences
} from "./utils/shortcutPreferences";
import { editorCommentRanges, markdownWithoutComments } from "./utils/editorComments";
import { resourceDecorations } from "./resourceDecorations";
import { bindResourceSourceClick } from "./resourceSourceClick";
import { resourceSourceVisible, resourceSelectionLayoutChanged } from "./resourceSourceSelection";
import { bindResourceObject } from "./resourceObject";
import { applyLinePrefix } from "./linePrefixExtensions";
import { onShownText } from "./passageExtensions";

const ordinaryMarkdownParser = markdown({
  extensions: {
    remove: ["SetextHeading"],
    // Inline code follows the body font. Keep monospace for code blocks.
    props: [styleTags({ InlineCode: [] })]
  }
}).language.parser;
export const thoughtRailMarkdownLanguage = markdown({
  addKeymap: false,
  extensions: {
    wrap: (_inner, input, _fragments, ranges) => ordinaryMarkdownParser.startParse(
      maskBlockFormatMarkers(markdownWithoutFootnoteStructure(markdownWithoutComments(input.read(0, input.length)))).replace(/_/g, "x"),
      // Marker edits can change comment membership far beyond the edited line.
      // Do not reuse fragments parsed from a different masked comment extent.
      [],
      ranges
    )
  }
});

const supportedBrackets = ["(", "[", "{"];

export const closingSymbolByOpening: Readonly<Record<string, string>> = {
  "(": ")",
  "[": "]",
  "{": "}",
  "'": "'",
  "*": "*",
  "_": "_",
  "~": "~",
  "`": "`"
};

export interface SelectionWrapChange {
  from: number;
  to: number;
  insert: string;
  selectionFrom: number;
  selectionTo: number;
}

export function buildSelectionWrapChange(
  selectedText: string,
  from: number,
  opening: string
): SelectionWrapChange | null {
  const closing = closingSymbolByOpening[opening];
  if (!selectedText || !closing) return null;
  return {
    from,
    to: from + selectedText.length,
    insert: `${opening}${selectedText}${closing}`,
    selectionFrom: from + opening.length,
    selectionTo: from + opening.length + selectedText.length
  };
}

export const thoughtRailSelectionWrapping = Prec.highest(
  EditorView.inputHandler.of((view, from, to, inserted) => {
    if (view.composing || view.compositionStarted || from === to) return false;
    const selectedText = view.state.sliceDoc(from, to);
    const change = buildSelectionWrapChange(selectedText, from, inserted);
    if (!change) return false;
    view.dispatch({
      changes: { from: change.from, to: change.to, insert: change.insert },
      selection: EditorSelection.range(change.selectionFrom, change.selectionTo),
      userEvent: "input.type"
    });
    return true;
  })
);

export const thoughtRailSelectionSafetyFilter = EditorState.transactionFilter.of(
  (transaction) => {
    if (!transaction.docChanged || !transaction.isUserEvent("input.type") || transaction.isUserEvent("input.type.compose")) return transaction;
    const selection = transaction.startState.selection.main;
    if (selection.empty) return transaction;

    let replacement:
      | { from: number; to: number; inserted: string }
      | undefined;
    let changeCount = 0;
    transaction.changes.iterChanges((from, to, _fromB, _toB, inserted) => {
      changeCount += 1;
      replacement = { from, to, inserted: inserted.toString() };
    }, true);
    if (
      changeCount !== 1 ||
      !replacement ||
      replacement.from !== selection.from ||
      replacement.to !== selection.to
    ) {
      return transaction;
    }
    const selectedText = transaction.startState.sliceDoc(selection.from, selection.to);
    const change = buildSelectionWrapChange(
      selectedText,
      selection.from,
      replacement.inserted
    );
    if (!change) return transaction;
    return {
      changes: { from: change.from, to: change.to, insert: change.insert },
      selection: EditorSelection.range(change.selectionFrom, change.selectionTo),
      scrollIntoView: transaction.scrollIntoView,
      userEvent: transaction.isUserEvent("input.type.compose") ? "input.type.compose" : "input.type"
    };
  }
);

export const thoughtRailSymbolCompletion = [
  EditorState.languageData.of(() => [
    {
      closeBrackets: {
        brackets: supportedBrackets
      }
    }
  ]),
  closeBrackets()
];

export const thoughtRailAutomaticCompletion = [
  thoughtRailSelectionWrapping, thoughtRailSelectionSafetyFilter, thoughtRailSymbolCompletion,
  Prec.high(keymap.of([...closeBracketsKeymap, ...markdownKeymap]))
];

const quietMarkdownStyle = HighlightStyle.define([
  { tag: tags.heading, ...EDITOR_BOLD_STYLE, color: "var(--body-color)" },
  { tag: tags.strong, ...EDITOR_BOLD_STYLE },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.monospace, fontFamily: '"Cascadia Mono", Consolas, monospace' },
  { tag: tags.quote, color: "var(--body-muted)" }
]);

export const thoughtRailMarkdownHighlight = syntaxHighlighting(quietMarkdownStyle);

/** Lezer deliberately emits Link for unresolved shortcut references such as [文字]. */
export function thoughtRailLinkRanges(state: EditorState): { from: number; to: number }[] {
  const tree = syntaxTree(state), definitions = new Set<string>();
  const label = (value: string) => value.replace(/^\[|\]$/g, "").replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1").trim().replace(/\s+/g, " ").toLocaleLowerCase();
  tree.iterate({ enter(node) {
    if (node.name !== "LinkReference") return;
    const name = node.node.getChild("LinkLabel");
    if (name && node.node.getChild("URL")) definitions.add(label(state.sliceDoc(name.from, name.to)));
  } });
  const ranges: { from: number; to: number }[] = [];
  tree.iterate({ enter(node) {
    if (node.name === "Autolink") ranges.push({ from: node.from, to: node.to });
    if (node.name === "LinkReference") {
      const url = node.node.getChild("URL");
      if (url) ranges.push({ from: url.from, to: url.to });
    }
    if (node.name !== "Link" && node.name !== "Image") return;
    const reference = node.node.getChild("LinkLabel");
    const source = state.sliceDoc(node.from, node.to).replace(/^!/, "");
    const name = reference ? state.sliceDoc(reference.from, reference.to) : source;
    const referenceName = name === "[]" ? source.slice(0, -2) : name;
    const inline = node.node.getChildren("LinkMark").some(mark => state.sliceDoc(mark.from, mark.to) === "(");
    if (inline || definitions.has(label(referenceName))) ranges.push({ from: node.from, to: node.to });
  } });
  return ranges;
}

export function thoughtRailHeadingLevel(line: string, from = 0, comments: readonly CommentRange[] = []): number | null {
  const match = /^(#{1,6})(?!#)/.exec(line);
  return match && !overlapsComment(from, from + line.length, comments) ? match[1].length : null;
}

import { insertDetails } from "./detailsExtensions";
import { pasteTextAttachment } from "./fileReferenceExtensions";
import { noteParagraphShortcut } from "./paragraphReferences";

export interface InlineStyleRange {
  from: number;
  to: number;
  className: "tr-emphasis" | "tr-strong" | "tr-strike" | "tr-underline";
}

export const legacyHiddenMarkup = /~\{(\*{1,3}|_{1,2}|~~)([^\n{}]+?)\1\}/g;

export function thoughtRailInlineStyleRanges(
  line: string,
  lineFrom = 0
): InlineStyleRange[] {
  const ranges = collectInlineStyleRanges(markdownWithoutComments(line), lineFrom);
  for (const comment of editorCommentRanges(line)) {
    const from = comment.from + 3;
    const to = line.slice(comment.to - 3, comment.to) === "```" && comment.to - comment.from >= 6
      ? comment.to - 3 : comment.to;
    ranges.push(...collectInlineStyleRanges(line.slice(from, to), lineFrom + from));
  }
  return ranges.sort((left, right) => left.from - right.from || right.to - left.to);
}

function collectInlineStyleRanges(line: string, lineFrom: number): InlineStyleRange[] {
  // The wrapper's leading tilde is never the start of a single-tilde strike.
  if (line.includes("~{")) line = line.replace(legacyHiddenMarkup, wrapper => "x" + wrapper.slice(1));
  const blocks = blockFormatRanges(line);
  line = maskBlockFormatMarkers(line);
  const ranges: InlineStyleRange[] = [
    ...blocks.map(range => ({ from: lineFrom + range.from, to: lineFrom + range.to, className: range.className })),
    ...underlineRanges(line).map(range => ({ from:lineFrom+range.from, to:lineFrom+range.to, className:"tr-underline" as const }))
  ];
  const excluded = [...line.matchAll(/`[^`\n]*`/g)]
    .map(match => ({from:match.index!,to:match.index!+match[0].length}));
  const opened = new Map<string,number>();
  // Work on document offsets, including paragraph breaks. The explicit format
  // commands wrap a selection once; line-by-line matching loses those pairs.
  for (const match of line.matchAll(/\*+|~+/g)) {
    const at=match.index!, run=match[0];
    if ((/\\+$/.exec(line.slice(0,at))?.[0].length ?? 0)%2 ||
        excluded.some(span=>at>=span.from&&at<span.to) || run.length>(run[0]==="*"?3:2)) continue;
    const parts=run==="***"?["**","*"]:[run];
    const closing=at>0 && /\S/.test(line[at-1]) && parts.every(marker=>opened.has(marker));
    const sequence=closing?[...parts].reverse():parts;
    let offset=at;
    for (const marker of sequence) {
      const from=opened.get(marker);
      if (closing && from!==undefined) {
        opened.delete(marker);
        if (line.slice(from+marker.length,offset).trim() && !excluded.some(span=>span.from<offset&&span.to>from)) {
          ranges.push({from:lineFrom+from,to:lineFrom+offset+marker.length,
            className:marker[0]==="~"?"tr-strike":marker.length===2?"tr-strong":"tr-emphasis"});
        }
      } else if (offset+marker.length<line.length && /\S/.test(line[at+run.length]??" ")) {
        opened.set(marker,offset);
      }
      offset+=marker.length;
    }
  }
  return ranges.sort((left, right) => left.from - right.from || left.to - right.to);
}

export function thoughtRailEmphasisRanges(line: string, lineFrom = 0): InlineStyleRange[] {
  return thoughtRailInlineStyleRanges(line, lineFrom).filter(
    (range) => range.className === "tr-emphasis"
  );
}

interface CommentRange {
  from: number;
  to: number;
}

function collectCommentRanges(text: string): CommentRange[] {
  return editorCommentRanges(text);
}

function overlapsComment(from: number, to: number, comments: readonly CommentRange[]): boolean {
  return comments.some((comment) => from < comment.to && to > comment.from);
}

function intersectsViewport(range: CommentRange, view: EditorView): boolean {
  return view.visibleRanges.some(({ from, to }) => range.from <= to && range.to >= from);
}

export function buildToggleThoughtRailCommentTransaction(state: EditorState): Transaction {
  const changes = state.changeByRange((range) => {
    if (range.empty) {
      const line = state.doc.lineAt(range.head);
      const relativeHead = range.head - line.from;
      const wrapped = line.text.startsWith("```") && line.text.endsWith("```") && line.length >= 6;
      const insert = wrapped ? line.text.slice(3, -3) : `\`\`\`${line.text}\`\`\``;
      const head = line.from + (wrapped
        ? Math.max(0, Math.min(insert.length, relativeHead - 3))
        : relativeHead + 3);
      return {
        changes: { from: line.from, to: line.to, insert },
        range: EditorSelection.cursor(head)
      };
    }

    const selected = state.sliceDoc(range.from, range.to);
    if (selected.startsWith("```") && selected.endsWith("```") && selected.length >= 6) {
      const inner = selected.slice(3, -3);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: EditorSelection.range(range.from, range.from + inner.length)
      };
    }
    const surrounded =
      range.from >= 3 &&
      state.sliceDoc(range.from - 3, range.from) === "```" &&
      state.sliceDoc(range.to, range.to + 3) === "```";
    if (surrounded) {
      return {
        changes: { from: range.from - 3, to: range.to + 3, insert: selected },
        range: EditorSelection.range(range.from - 3, range.to - 3)
      };
    }
    return {
      changes: { from: range.from, to: range.to, insert: `\`\`\`${selected}\`\`\`` },
      range: EditorSelection.range(range.from + 3, range.to + 3)
    };
  });
  return state.update(changes, { scrollIntoView: true, userEvent: "input" });
}

export const toggleThoughtRailComment: Command = ({ state, dispatch }) => {
  dispatch(buildToggleThoughtRailCommentTransaction(state));
  return true;
};

export function buildToggleInlineMarkerTransaction(
  state: EditorState,
  marker: "*" | "**" | "~~" | "_"
): Transaction {
  const body = state.doc.toString();
  const blockRanges = blockFormatRanges(markdownWithoutComments(body));
  for (const comment of editorCommentRanges(body)) {
    const from = comment.from + 3;
    const to = body.slice(comment.to - 3, comment.to) === "```" && comment.to - comment.from >= 6
      ? comment.to - 3 : comment.to;
    blockRanges.push(...blockFormatRanges(body.slice(from, to)).map(item => ({ ...item,
      from: item.from + from, to: item.to + from,
      contentFrom: item.contentFrom + from, contentTo: item.contentTo + from
    })));
  }
  const hasPair = (text: string): boolean => {
    if (text.length < marker.length * 2 || !text.startsWith(marker) || !text.endsWith(marker)) return false;
    if (marker !== "*") return true;
    const paired = Math.min(/^\*+/.exec(text)![0].length, /\*+$/.exec(text)![0].length, Math.floor(text.length / 2));
    return paired % 2 === 1;
  };
  const changes = state.changeByRange((range) => {
    const selected = state.sliceDoc(range.from, range.to);
    const select = (from:number,to:number) => range.anchor>range.head
      ?EditorSelection.range(to,from):EditorSelection.range(from,to);
    const block = blockRanges.find(item => item.marker === marker &&
      ((item.from === range.from && item.to === range.to) ||
       (item.contentFrom === range.from && item.contentTo === range.to) ||
       (range.empty && range.head >= item.from && range.head <= item.to)));
    if (block) {
      const size = marker.length + 1;
      return {
        changes: [{ from: block.from, to: block.contentFrom }, { from: block.contentTo, to: block.to }],
        range: range.empty ? EditorSelection.cursor(Math.max(block.from, Math.min(block.contentTo - size, range.head - size)))
          : select(block.from, block.contentTo - size)
      };
    }
    if (range.empty) {
      const line = state.doc.lineAt(range.head);
      const wrapped = hasPair(line.text);
      const insert = wrapped ? line.text.slice(marker.length, -marker.length) : `${marker}${line.text}${marker}`;
      const offset = range.head - line.from;
      return {
        changes: { from: line.from, to: line.to, insert },
        range: EditorSelection.cursor(line.from + (wrapped
          ? Math.max(0, Math.min(insert.length, offset - marker.length))
          : offset + marker.length))
      };
    }
    if (
      hasPair(selected)
    ) {
      const inner = selected.slice(marker.length, -marker.length);
      return {
        changes: { from: range.from, to: range.to, insert: inner },
        range: select(range.from, range.from + inner.length)
      };
    }
    const surrounded =
      range.from >= marker.length &&
      state.sliceDoc(range.from - marker.length, range.from) === marker &&
      state.sliceDoc(range.to, range.to + marker.length) === marker &&
      (marker !== "*" || (() => {
        const before = /\*+$/.exec(state.sliceDoc(0, range.from))?.[0].length ?? 0;
        const after = /^\*+/.exec(state.sliceDoc(range.to))?.[0].length ?? 0;
        return Math.min(before, after) % 2 === 1;
      })());
    if (surrounded) {
      return {
        changes: { from: range.from - marker.length, to: range.to + marker.length, insert: selected },
        range: select(range.from - marker.length, range.to - marker.length)
      };
    }
    const opening = selected.includes("\n") ? `/${marker}` : marker;
    const closing = selected.includes("\n") ? `${marker}/` : marker;
    return {
      changes: { from: range.from, to: range.to, insert: `${opening}${selected}${closing}` },
      range: select(range.from + opening.length, range.to + opening.length)
    };
  });
  return state.update(changes, { scrollIntoView: true, userEvent: "input", annotations: isolateHistory.of("full") });
}

export const toggleThoughtRailBold: Command = ({ state, dispatch }) => {
  dispatch(buildToggleInlineMarkerTransaction(state, "**"));
  return true;
};

export const toggleThoughtRailItalic: Command = ({ state, dispatch }) => {
  dispatch(buildToggleInlineMarkerTransaction(state, "*"));
  return true;
};

export const toggleThoughtRailStrike: Command = ({ state, dispatch }) => {
  dispatch(buildToggleInlineMarkerTransaction(state, "~~"));
  return true;
};

const moveThoughtRailLine = (direction: -1 | 1): Command => (view) => {
  if (view.composing || view.compositionStarted) return false;
  (direction < 0 ? moveLineUp : moveLineDown)(onShownText(view.state, transaction => {
      const range = transaction.newSelection.main;
      const footer = view.dom?.closest(".single-view")?.querySelector(".statusbar");
      // Scroll the whole selection, using the moving edge for an oversized range.
      // This target orientation does not change the author's actual selection.
      view.dispatch({
      changes: transaction.changes,
      selection: transaction.selection,
      effects: EditorView.scrollIntoView(EditorSelection.range(
        direction < 0 ? range.to : range.from, direction < 0 ? range.from : range.to
      ), { yMargin: 8 + (footer?.getBoundingClientRect().height ?? 0) }),
      userEvent: "move.line",
      annotations: isolateHistory.of("full")
      });
  }));
  // At the boundary, consume the key so a fallback cannot move the cursor.
  return true;
};
export const moveThoughtRailLineUp = moveThoughtRailLine(-1);
export const moveThoughtRailLineDown = moveThoughtRailLine(1);

export const thoughtRailCommentKeymap: Extension = Prec.highest(
  keymap.of([{ key: "Ctrl-`", run: toggleThoughtRailComment }])
);

export function buildInsertThoughtRailFootnoteTransaction(state: EditorState): Transaction {
  const selection = state.selection.main;
  const insertion = buildThoughtRailFootnoteInsertion(
    state.doc.toString(),
    selection.empty ? selection.head : selection.to
  );
  return state.update({
    changes: insertion.changes,
    selection: EditorSelection.cursor(insertion.cursor),
    scrollIntoView: true,
    userEvent: "input"
  });
}

export const insertThoughtRailFootnote: Command = ({ state, dispatch }) => {
  dispatch(buildInsertThoughtRailFootnoteTransaction(state));
  return true;
};

export const thoughtRailFootnoteKeymap: Extension = Prec.highest(
  keymap.of([{ key: "Ctrl-Alt-f", run: insertThoughtRailFootnote }])
);

export const thoughtRailFootnoteHover = hoverTooltip((view, position) => {
  const index = view.state.field(footnoteDocument).index;
  const occurrence = findThoughtRailFootnoteAt(index, position);
  if (!occurrence) return null;
  const definition =
    occurrence.kind === "definition"
      ? occurrence.value
      : findThoughtRailFootnoteDefinition(index, occurrence.value.normalizedId);
  const id = occurrence.value.id;
  const content = definition?.content || "尚未找到对应的脚注定义。";
  const from =
    occurrence.kind === "reference" ? occurrence.value.from : occurrence.value.markerFrom;
  const to = occurrence.kind === "reference" ? occurrence.value.to : occurrence.value.markerTo;

  return {
    pos: from,
    end: to,
    above: true,
    create: () => {
      const dom = document.createElement("div");
      dom.className = `tr-footnote-tooltip${definition ? "" : " is-unresolved"}`;
      const label = document.createElement("strong");
      label.textContent = `脚注 ${id}`;
      const body = document.createElement("div");
      body.textContent = content;
      dom.append(label, body);
      return { dom };
    }
  };
});

export const thoughtRailFootnoteNavigation: Extension = EditorView.domEventHandlers({
  mousedown: (event, view) => {
    if (event.button !== 0 || !(event.target instanceof Element)) return false;
    const marker = event.target.closest<HTMLElement>("[data-tr-footnote-id]");
    if (!marker) return false;
    const normalizedId = marker.dataset.trFootnoteId;
    const kind = marker.dataset.trFootnoteKind;
    if (!normalizedId || (kind !== "reference" && kind !== "definition")) return false;

    const index = view.state.field(footnoteDocument).index;
    const definition = findThoughtRailFootnoteDefinition(index, normalizedId);
    const destination =
      kind === "reference"
        ? definition?.markerFrom
        : findThoughtRailFootnoteReference(index, normalizedId)?.from;
    if (destination === undefined) return false;

    event.preventDefault();
    view.dispatch({
      selection: EditorSelection.cursor(destination),
      effects: [EditorView.scrollIntoView(destination, { y: "center" }),
        ...(kind === "reference" && definition ? [unfoldEffect.of({ from: definition.contentFrom, to: definition.to })] : [])],
      userEvent: "select.pointer"
    });
    view.focus();
    return true;
  }
});

export const thoughtRailFootnoteExtensions: Extension = [
  footnoteEditingExtensions,
  thoughtRailFootnoteHover,
  thoughtRailFootnoteNavigation
];

export function thoughtRailEditorShortcutBindings(
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES
): KeyBinding[] {
  return [
    { key: shortcutToCodeMirrorKey(preferences.redo), run: redo },
    { key: shortcutToCodeMirrorKey(preferences.alternateRedo), run: redo },
    { key: shortcutToCodeMirrorKey(preferences.insertFold), run: insertDetails },
    { key: shortcutToCodeMirrorKey(preferences.bold), run: toggleThoughtRailBold },
    { key: shortcutToCodeMirrorKey(preferences.italic), run: toggleThoughtRailItalic },
    { key: shortcutToCodeMirrorKey(preferences.underline), run: view => {
      view.dispatch(buildToggleInlineMarkerTransaction(view.state, "_")); return true;
    } },
    { key: shortcutToCodeMirrorKey(preferences.strike), run: toggleThoughtRailStrike },
    { key: shortcutToCodeMirrorKey(preferences.moveLineUp), run: moveThoughtRailLineUp },
    { key: shortcutToCodeMirrorKey(preferences.moveLineDown), run: moveThoughtRailLineDown },
    { key: shortcutToCodeMirrorKey(preferences.moveWordLeft), run: moveByWord(-1) },
    { key: shortcutToCodeMirrorKey(preferences.moveWordRight), run: moveByWord(1) },
    { key: shortcutToCodeMirrorKey(preferences.selectWordLeft), run: moveByWord(-1, true) },
    { key: shortcutToCodeMirrorKey(preferences.selectWordRight), run: moveByWord(1, true) },
    { key: shortcutToCodeMirrorKey(preferences.comment), run: toggleThoughtRailComment },
    { key: shortcutToCodeMirrorKey(preferences.footnote), run: insertThoughtRailFootnote },
    { key: shortcutToCodeMirrorKey(preferences.paragraphNote), run: noteParagraphShortcut },
    ...(preferences.linePrefixes??[]).filter(preset=>preset.shortcut).map(preset=>({
      key:shortcutToCodeMirrorKey(preset.shortcut),run:applyLinePrefix(preset,preferences.linePrefixes??[])
    }))
  ];
}

export function thoughtRailEditorShortcutKeymap(
  preferences: ShortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES
): Extension {
  return Prec.highest([
    EditorView.domEventHandlers({ keydown(event, view) {
      if (event.defaultPrevented || event.repeat || event.isComposing) return false;
      if (shortcutMatchesEvent(preferences.pasteMarkdown, event)) return pasteTextAttachment(view, "md");
      if (shortcutMatchesEvent(preferences.pasteTxt, event)) return pasteTextAttachment(view, "txt");
      return false;
    } }),
    keymap.of(thoughtRailEditorShortcutBindings(preferences))
  ]);
}

export function createThoughtRailShortcutCompartment(): Compartment {
  return new Compartment();
}

function buildThoughtRailMarkdownDecorations(view: EditorView): DecorationSet {
  const ranges = [];
  const text = view.state.doc.toString();
  const comments = collectCommentRanges(text);
  const footnotes = view.state.field(footnoteDocument, false)?.index ?? parseThoughtRailFootnotes(text);
  const definitionIds = new Set(footnotes.definitions.map((definition) => definition.normalizedId));
  const referenceIds = new Set(footnotes.references.map((reference) => reference.normalizedId));
  for (const comment of comments) {
    if (intersectsViewport(comment, view)) {
      ranges.push(Decoration.mark({ class: "tr-comment" }).range(comment.from, comment.to));
    }
  }
  for (const range of thoughtRailInlineStyleRanges(text)) {
    if (!intersectsViewport(range,view)) continue;
    ranges.push(Decoration.mark({class:range.className}).range(range.from,range.to));
    if (range.className === "tr-emphasis") {
      // Some writing fonts have upright digits and CJK even when italic is requested.
      // Tilt individual glyphs so long numbers can still wrap.
      for (const visible of view.visibleRanges) {
        const from = Math.max(visible.from,range.from), to = Math.min(visible.to,range.to);
        if (from >= to) continue;
        for (const c of text.slice(from,to).matchAll(/[\p{Nd}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]\p{M}*/gu)) {
          ranges.push(Decoration.mark({class:"tr-emphasis-glyph"}).range(from + c.index!, from + c.index! + c[0].length));
        }
      }
    }
  }
  for (const range of thoughtRailLinkRanges(view.state)) {
    if (intersectsViewport(range, view) && !overlapsComment(range.from, range.to, comments)) {
      ranges.push(Decoration.mark({ class: "tr-link" }).range(range.from, range.to));
    }
  }
  for (const { from, to } of view.visibleRanges) {
    let position = from;
    while (position <= to) {
      const line = view.state.doc.lineAt(position);
      const headingLevel = thoughtRailHeadingLevel(line.text, line.from, comments);
      if (headingLevel !== null) {
        ranges.push(
          Decoration.line({ attributes: { class: `tr-heading tr-heading-${headingLevel}` } }).range(
            line.from
          )
        );
      }
      if (line.to >= to || line.number === view.state.doc.lines) break;
      position = line.to + 1;
    }
  }
  for (const reference of footnotes.references) {
    if (overlapsComment(reference.from, reference.to, comments)) continue;
    if (!intersectsViewport(reference, view)) continue;
    ranges.push(
      Decoration.mark({
        class: `tr-footnote-reference${
          definitionIds.has(reference.normalizedId) ? "" : " is-unresolved"
        }`,
        attributes: {
          "data-tr-footnote-id": reference.normalizedId,
          "data-tr-footnote-kind": "reference",
          "aria-label": `跳转到脚注 ${reference.id}`,
          role: "link"
        }
      }).range(reference.from, reference.to)
    );
  }
  for (const definition of footnotes.definitions) {
    if (overlapsComment(definition.markerFrom, definition.markerTo, comments)) continue;
    if (!intersectsViewport({ from: definition.markerFrom, to: definition.markerTo }, view)) {
      continue;
    }
    ranges.push(
      Decoration.mark({
        class: `tr-footnote-definition${
          referenceIds.has(definition.normalizedId) ? "" : " is-unreferenced"
        }`,
        attributes: {
          "data-tr-footnote-id": definition.normalizedId,
          "data-tr-footnote-kind": "definition",
          "aria-label": `返回脚注引用 ${definition.id}`,
          role: "link"
        }
      }).range(definition.markerFrom, definition.markerTo)
    );
  }
  return Decoration.set(ranges, true);
}

export const thoughtRailMarkdownDecorations = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = buildThoughtRailMarkdownDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = buildThoughtRailMarkdownDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations }
);

class HorizontalRule extends WidgetType {
  constructor(readonly from: number, readonly to: number) { super(); }
  eq(other: HorizontalRule) { return this.from === other.from && this.to === other.to; }
  toDOM(view: EditorView) {
    const line=document.createElement("div"); line.className="tr-horizontal-rule";
    line.setAttribute("role","separator"); line.setAttribute("aria-label","分隔线");
    bindResourceSourceClick(line, view, this.from);
    bindResourceObject(line, view, { from: this.from, to: this.to, kind: "rule" });
    line.append(document.createElement("hr")); return line;
  }
}
function buildHorizontalRules(state:EditorState) {
  const comments=editorCommentRanges(state.doc.toString()), ranges=[];
  for (let number=1;number<=state.doc.lines;number++) {
    const line=state.doc.line(number);
    if (line.text.trim()==="---" && !overlapsComment(line.from,line.to,comments)) {
      if (!resourceSourceVisible(state, line.from, line.to)) ranges.push(...resourceDecorations(state,line.from,line.to,new HorizontalRule(line.from,line.to)));
    }
  }
  return Decoration.set(ranges,true);
}
export const thoughtRailHorizontalRules=StateField.define<DecorationSet>({
  create:buildHorizontalRules,
  update:(value,tr)=>tr.docChanged||resourceSelectionLayoutChanged(tr)
    ?buildHorizontalRules(tr.state):value,
  provide:field=>EditorView.decorations.from(field)
});

class PreviousCursorWidget extends WidgetType {
  toDOM(): HTMLElement {
    const marker = document.createElement("span");
    marker.className = "tr-previous-cursor";
    marker.setAttribute("aria-hidden", "true");
    return marker;
  }
}

export const setPreviousCursorFlash = StateEffect.define<number | null>();

export const previousCursorFlashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update: (decorations, transaction) => {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setPreviousCursorFlash)) continue;
      next =
        effect.value === null
          ? Decoration.none
          : Decoration.set([
              Decoration.widget({ widget: new PreviousCursorWidget(), side: 1 }).range(
                Math.min(effect.value, transaction.state.doc.length)
              )
            ]);
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field)
});
