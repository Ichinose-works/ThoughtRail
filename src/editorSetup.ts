import { lineNumbers, highlightActiveLineGutter, highlightSpecialChars, drawSelection,
  dropCursor, highlightActiveLine, keymap } from "@codemirror/view";
import { foldGutter, indentOnInput, syntaxHighlighting, defaultHighlightStyle, bracketMatching,
  foldKeymap } from "@codemirror/language";
import { history, defaultKeymap, historyKeymap } from "@codemirror/commands";
import { searchKeymap } from "@codemirror/search";
import { autocompletion, completionKeymap } from "@codemirror/autocomplete";
import { lintKeymap } from "@codemirror/lint";
import { thoughtRailSelectionPolicy } from "./editorSelectionPolicy";

// Commands that only add carets or select every occurrence. Ctrl+Shift+L is the polish shortcut.
const multipleCaretKeys = new Set(["Mod-Alt-ArrowUp", "Mod-Alt-ArrowDown", "Mod-d", "Mod-Shift-l"]);
const withoutMultipleCarets = <T extends { key?: string }>(bindings: readonly T[]) =>
  bindings.filter(binding => !binding.key || !multipleCaretKeys.has(binding.key));

// CodeMirror basicSetup, with selection-match highlighting owned by a compartment.
// Keep the existing history, search, bracket matching and ordinary input bindings.
export const thoughtRailEditorSetup = [
  lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(),
  drawSelection(), dropCursor(), thoughtRailSelectionPolicy, indentOnInput(),
  syntaxHighlighting(defaultHighlightStyle, { fallback: true }), bracketMatching(),
  autocompletion(), highlightActiveLine(),
  keymap.of(withoutMultipleCarets([...defaultKeymap, ...searchKeymap, ...historyKeymap,
    ...foldKeymap, ...completionKeymap, ...lintKeymap]))
];
