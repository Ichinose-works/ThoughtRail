import { thoughtRailDetails } from "../detailsExtensions";
import { installResourceDropHandlers } from "../resourceDrop";
import { runFileReferenceOperation } from "../services/fileSnapshots";
import { copiedImageForPaste } from "../services/vault";
import { editorSearchFeedback } from "../utils/searchFeedback";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { closeSearchPanel, openSearchPanel, search, searchPanelOpen, highlightSelectionMatches, getSearchQuery, replaceAll, replaceNext } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, Prec, Transaction } from "@codemirror/state";
import { dispatchBesidePassages, passageExtensions, passagesField, requestPassageAction, resetPassages, showHidden, touchesHidden } from "../passageExtensions";
import { extentOf, observePassagesShown, passagesOf, passagesShown, samePassages, textChange } from "../services/passages";
import { hiddenFormat } from "../hiddenFormat";
import { EditorView, keymap, panels } from "@codemirror/view";
import { FloatingSearchPanel } from "./FloatingSearchPanel";
import { Icon } from "./Icon";
import { enableSelectionSearch, externalSearchDocumentUpdate, publishSelectionSearch,
  registerSelectionSearchEditor, selectionSearchExtension, selectionSearchState,
  type SelectionSearchState } from "../selectionSearch";
import { thoughtRailEditorSetup } from "../editorSetup";
import { ThoughtRailEditorView } from "../editorSelectionPolicy";
import { fileReferenceExtensions } from "../fileReferenceExtensions";
import { paragraphReferenceExtension } from "../paragraphReferences";
import { EDITOR_BOLD_STYLE, EDITOR_HEADING_SCALES, editorHeadingStyle } from "../utils/editorTypography";
import {
  thoughtRailMarkdownHighlight,
  thoughtRailMarkdownLanguage,
  thoughtRailMarkdownDecorations,
  thoughtRailHorizontalRules,
  thoughtRailAutomaticCompletion,
  thoughtRailFootnoteExtensions,
  createThoughtRailShortcutCompartment,
  thoughtRailEditorShortcutKeymap,
  previousCursorFlashField,
  setPreviousCursorFlash
} from "../editorExtensions";
import {
  captureEditorHistory,
  createEditorStateWithHistory,
  editorHistoryCache
} from "../utils/editorHistoryCache";
import {
  beginThoughtRailImageImport,
  failThoughtRailImageImport,
  removeThoughtRailImageImport,
  setThoughtRailImageAssets,
  thoughtRailImageExtensions,
  thoughtRailImageImportRange
} from "../imageExtensions";
import type { EditorRevealRequest, ImageAsset } from "../types";
import { resolveEditorReveal } from "../utils/library";
import { searchHitExtension } from "../searchHit";
import { buildImageMarkdownInsertion, isSupportedImageFile, type ImageInsertionItem } from "../utils/images";
import {
  EDITOR_SEARCH_EVENT,
  dispatchEditorSearchRequest,
  editorSearchRequestDetail
} from "../utils/editorSearch";
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  type ShortcutPreferences
} from "../utils/shortcutPreferences";

export interface EditorSelectionState {
  anchor: number;
  head: number;
  updatedAt?: number;
}

interface MarkdownEditorProps {
  value: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  compact?: boolean;
  ariaLabel: string;
  documentId: string;
  selection?: EditorSelectionState;
  revealSelection?: EditorRevealRequest | null;
  onSelectionChange?: (selection: EditorSelectionState) => void;
  imageAssets?: readonly ImageAsset[];
  onImportImage?: (file: File) => Promise<ImageAsset>;
  shortcuts?: ShortcutPreferences;
  onFontScaleStep?: (direction: -1 | 1) => void;
  activeForSearch?: boolean;
  highlightMatchingSelection?: boolean;
  autoCompletion?: boolean;
}

// A fresh array on each render dispatches asset updates during IME composition.
const EMPTY_IMAGE_ASSETS: readonly ImageAsset[] = [];

const searchPhrases = EditorState.phrases.of({
  Find: "搜索",
  Replace: "替换为",
  next: "下一个",
  previous: "上一个",
  all: "全选命中",
  "match case": "区分大小写",
  regexp: "正则表达式",
  "by word": "全词匹配",
  replace: "替换",
  "replace all": "全部替换",
  close: "关闭搜索"
});


function imageFilesFromTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  const directFiles = [...dataTransfer.files];
  const files = directFiles.length > 0
    ? directFiles
    : [...dataTransfer.items]
        .filter((item) => item.kind === "file")
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
  return files.filter(isSupportedImageFile);
}

const proseTheme = EditorView.theme({
  "&": {
    color: "var(--body-color)",
    backgroundColor: "transparent",
    fontSize: "var(--editor-font-size, 16px)"
  },
  ".cm-content": {
    fontFamily: 'var(--editor-font-family, "Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif)',
    lineHeight: "calc(1.9 * var(--editor-line-height-scale, 1))",
    letterSpacing: "var(--editor-letter-spacing, 0em)",
    padding: "2px 0 36px",
    caretColor: "var(--accent)"
  },
  // CodeMirror draws the caret itself, in black unless told otherwise.
  ".cm-cursor, .cm-dropCursor": {
    borderLeftColor: "var(--caret, #000000)"
  },
  ".cm-line": {
    padding: "0"
  },
  ...Object.fromEntries(EDITOR_HEADING_SCALES.map((_scale, index) => [
    `.cm-line.tr-heading-${index + 1}`, editorHeadingStyle(index + 1)
  ])),
  ".tr-emphasis": {
    display: "inline",
    color: "inherit",
    fontStyle: "italic",
    fontSynthesisStyle: "auto"
  },
  ".tr-emphasis-glyph": { display: "inline-block", transform: "skewX(-14deg)", textDecoration: "inherit" },
  ".tr-emphasis-glyph, .tr-emphasis-glyph *": { fontStyle: "normal" },
  ".tr-strong": {
    color: "inherit",
    ...EDITOR_BOLD_STYLE
  },
  ".tr-underline": { textDecoration: "underline", textDecorationThickness: "1px", textUnderlineOffset: ".2em" },
  ".tr-strike": {
    color: "inherit",
    textDecoration: "line-through",
    textDecorationColor: "currentColor",
    textDecorationThickness: "1px"
  },
  // Keep combined decorations visible on the same inline text run.
  ".tr-strike .tr-emphasis": { textDecorationLine: "line-through" },
  ".tr-underline .tr-emphasis": { textDecorationLine: "underline" },
  ".tr-strike .tr-underline .tr-emphasis, .tr-underline .tr-strike .tr-emphasis": {
    textDecorationLine: "underline line-through"
  },
  ".tr-comment": {
    color: "var(--comment, #2f8a55)"
  },
  ".tr-footnote-reference": {
    color: "var(--accent)",
    fontSize: "0.78em",
    fontWeight: "650",
    verticalAlign: "super",
    lineHeight: "0",
    cursor: "pointer",
    textDecoration: "none"
  },
  ".tr-footnote-reference.is-unresolved": {
    textDecoration: "underline dotted",
    textUnderlineOffset: "2px"
  },
  ".tr-footnote-definition": {
    color: "inherit",
    fontWeight: "650",
    cursor: "pointer",
    textDecoration: "none"
  },
  ".tr-footnote-definition.is-unreferenced": {
    opacity: "0.68"
  },
  ".cm-tooltip.tr-footnote-tooltip": {
    maxWidth: "min(420px, calc(100vw - 32px))",
    padding: "9px 11px",
    border: "1px solid var(--line)",
    borderRadius: "7px",
    backgroundColor: "var(--paper)",
    color: "var(--ink)",
    boxShadow: "0 8px 24px rgb(28 31 40 / 14%)",
    fontFamily: '"Segoe UI", "Microsoft YaHei UI", system-ui, sans-serif',
    fontSize: "13px",
    lineHeight: "1.55"
  },
  ".tr-footnote-tooltip strong": {
    display: "block",
    marginBottom: "3px",
    color: "var(--accent)",
    fontSize: "11px"
  },
  ".tr-footnote-tooltip div": {
    whiteSpace: "pre-wrap"
  },
  ".tr-footnote-tooltip.is-unresolved div": {
    color: "var(--muted)"
  },
  ".tr-previous-cursor": {
    display: "inline-block",
    width: "2px",
    height: "1.25em",
    margin: "0 -1px",
    verticalAlign: "-0.24em",
    backgroundColor: "var(--accent)",
    pointerEvents: "none",
    animation: "tr-cursor-once 760ms ease-out 1 forwards"
  },
  ".cm-gutters": {
    display: "none"
  },
  ".cm-activeLine": {
    backgroundColor: "transparent"
  },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection) !important"
  },
  "&.cm-focused": {
    outline: "none"
  }
});

export function MarkdownEditor({
  value: storedValue,
  onChange,
  onFocus,
  compact = false,
  ariaLabel,
  documentId,
  selection,
  revealSelection,
  onSelectionChange,
  imageAssets = EMPTY_IMAGE_ASSETS,
  onImportImage,
  shortcuts = DEFAULT_SHORTCUT_PREFERENCES,
  onFontScaleStep,
  activeForSearch = true,
  highlightMatchingSelection = false,
  autoCompletion = true
}: MarkdownEditorProps) {
  const value = storedValue.includes("\r") ? storedValue.replace(/\r\n?/g, "\n") : storedValue;
  const passages = passagesOf(documentId, value);
  const hiddenShown = useSyncExternalStore(observePassagesShown, passagesShown, passagesShown);
  const [searchFeedback, setSearchFeedback] = useState("");
  const [replacementFeedback, setReplacementFeedback] = useState("");
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const [searchContainer, setSearchContainer] = useState<HTMLElement | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectionScope, setSelectionScope] = useState<SelectionSearchState>({ enabled: false, range: null });
  const [replaceExpanded, setReplaceExpanded] = useState(false);
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const searchFocusActionRef = useRef<"find" | "replace">("find");
  const onChangeRef = useRef(onChange);
  const onFocusRef = useRef(onFocus);
  const onSelectionChangeRef = useRef(onSelectionChange);
  const onImportImageRef = useRef(onImportImage);
  const currentImageAssets = useRef(imageAssets);
  currentImageAssets.current = imageAssets;
  const onFontScaleStepRef = useRef(onFontScaleStep);
  const imageStatusTimersRef = useRef(new Set<number>());
  const applyingExternalValueRef = useRef(false);
  const shortcutCompartmentRef = useRef(createThoughtRailShortcutCompartment());
  const selectionHighlightCompartmentRef = useRef(new Compartment());
  const completionCompartmentRef = useRef(new Compartment());

  useEffect(() => {
    onChangeRef.current = onChange;
    onFocusRef.current = onFocus;
    onSelectionChangeRef.current = onSelectionChange;
    onImportImageRef.current = onImportImage;
    onFontScaleStepRef.current = onFontScaleStep;
  }, [onChange, onFocus, onFontScaleStep, onImportImage, onSelectionChange]);

  /** Inserts imported images at `position`; text up to `replaceTo` is replaced only once an image arrives. */
  async function importImagesAt(view: EditorView, files: File[], position: number, replaceTo = position, fromClipboard = false) {
    const importer = onImportImageRef.current;
    if (!importer || files.length === 0) return;
    const importId = crypto.randomUUID();
    const persistBody = onChangeRef.current;
    view.dispatch({
      effects: beginThoughtRailImageImport.of({
        id: importId,
        position,
        replaceTo: replaceTo > position ? replaceTo : undefined,
        status: "pending",
        label: `正在导入 ${files.length} 张图片…`
      })
    });

    const imported: ImageInsertionItem[] = [];
    const errors: string[] = [];
    // A picture copied with 「复制图片」 in this library reuses the original and its width (M37).
    const reused = fromClipboard && files.length === 1 ? await copiedImageForPaste().catch(() => null) : null;
    if (reused) imported.push({ assetId: reused.assetId, fileName: "", alt: reused.alt, width: reused.width });
    else for (const file of files) {
      try {
        const asset = await importer(file);
        imported.push({ assetId: asset.id, fileName: file.name || "剪贴板图片" });
      } catch (error) {
        errors.push(String(error).replace(/^Error:\s*/, ""));
      }
    }

    const range = thoughtRailImageImportRange(view.state, importId);
    if (range === null) return;
    const currentBody = view.state.doc.toString();
    // The selected text leaves only when an image replaces it; a failed import keeps it.
    const replacing = imported.length > 0 && range.to > range.from;
    const remaining = replacing ? currentBody.slice(0, range.from) + currentBody.slice(range.to) : currentBody;
    const insertion = buildImageMarkdownInsertion(remaining, range.from, imported);
    const errorLabel = errors.length > 0
      ? `图片导入失败${errors.length > 1 ? `（${errors.length} 张）` : ""}：${errors[0]}`
      : null;

    if (viewRef.current !== view) {
      if (insertion) {
        persistBody(
          remaining.slice(0, insertion.from) +
            insertion.insert +
            remaining.slice(insertion.from)
        );
      }
      return;
    }

    if (insertion) {
      view.dispatch({
        changes: { from: insertion.from, to: replacing ? range.to : insertion.from, insert: insertion.insert },
        selection: { anchor: insertion.cursor },
        effects: errorLabel
          ? failThoughtRailImageImport.of({ id: importId, label: errorLabel })
          : removeThoughtRailImageImport.of(importId),
        userEvent: "input.paste"
      });
    } else if (errorLabel) {
      view.dispatch({
        effects: failThoughtRailImageImport.of({ id: importId, label: errorLabel })
      });
    } else {
      view.dispatch({ effects: removeThoughtRailImageImport.of(importId) });
    }

    if (errorLabel) {
      const timer = window.setTimeout(() => {
        imageStatusTimersRef.current.delete(timer);
        if (viewRef.current === view) {
          view.dispatch({ effects: removeThoughtRailImageImport.of(importId) });
        }
      }, 7000);
      imageStatusTimersRef.current.add(timer);
    }
  }

  useEffect(() => {
    if (!hostRef.current) return;

    const panelContainer = document.createElement("div");
    panelContainer.className = "single-search-content";
    setSearchContainer(panelContainer);
    const extensions = [
        thoughtRailEditorSetup,
        selectionHighlightCompartmentRef.current.of(highlightMatchingSelection ? highlightSelectionMatches() : []),
        thoughtRailMarkdownLanguage,
        search({ top: true }),
        selectionSearchExtension,
        ...(activeForSearch ? [panels({ topContainer: panelContainer })] : []),
        // A virtual flow card must route native search-opening keys to the range panel.
        ...(!activeForSearch ? [Prec.highest(keymap.of(["Mod-f", "Mod-g", "F3"].map((key) => ({
          key, run: () => { dispatchEditorSearchRequest("find"); return true; },
          shift: () => { dispatchEditorSearchRequest("find"); return true; }
        }))))] : []),
        searchPhrases,
        thoughtRailMarkdownHighlight,
        thoughtRailMarkdownDecorations,
        thoughtRailHorizontalRules,
        completionCompartmentRef.current.of(autoCompletion ? thoughtRailAutomaticCompletion : []),
        shortcutCompartmentRef.current.of(thoughtRailEditorShortcutKeymap(shortcuts)),
        thoughtRailFootnoteExtensions,
        thoughtRailDetails,
        hiddenFormat,
        thoughtRailImageExtensions,
        fileReferenceExtensions,
        paragraphReferenceExtension,
        previousCursorFlashField,
        searchHitExtension,
        passageExtensions(documentId),
        EditorView.lineWrapping,
        EditorView.scrollMargins.of(view => {
          const footer = view.dom.closest(".single-view")?.querySelector(".statusbar");
          const style = getComputedStyle(view.contentDOM);
          const leading = Math.max(0, (parseFloat(style.lineHeight) - parseFloat(style.fontSize)) / 2);
          return { top: leading, bottom: leading + (footer?.getBoundingClientRect().height ?? 0) };
        }),
        proseTheme,
        EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
        EditorView.editorAttributes.of({ "data-editor-document-id": documentId }),
        EditorView.domEventHandlers({
          wheel: (event) => {
            if (!event.ctrlKey || event.deltaY === 0 || !onFontScaleStepRef.current) return false;
            event.preventDefault();
            onFontScaleStepRef.current(event.deltaY < 0 ? 1 : -1);
            return true;
          },
          focus: () => {
            onFocusRef.current?.();
            return false;
          },
          paste: (event, view) => {
            const files = imageFilesFromTransfer((event as ClipboardEvent).clipboardData);
            if (files.length === 0 || !onImportImageRef.current) return false;
            event.preventDefault();
            // Like pasted text, the images replace the last selected passage and the others are let go.
            const main = view.state.selection.main;
            if (view.state.selection.ranges.length > 1) view.dispatch({ selection: EditorSelection.create([main]) });
            void runFileReferenceOperation(async () => { await importImagesAt(view, files, main.from, main.to, true); return true; });
            return true;
          }
        }),
        EditorView.updateListener.of((update) => {
          const scope = update.state.field(selectionSearchState);
          if (scope !== update.startState.field(selectionSearchState)) {
            setSelectionScope(scope);
            publishSelectionSearch(documentId, scope);
          }
          if (activeForSearch) {
            setSearchOpen(searchPanelOpen(update.state));
            if (searchPanelOpen(update.state)) {
              try { setSearchFeedback(editorSearchFeedback(update.state)); }
              catch { setSearchFeedback("查询执行失败，请检查查询内容"); }
              // The result of a replacement stands until the author searches, moves on or edits.
              if ((update.docChanged || update.selectionSet) && !update.transactions.some(transaction => transaction.isUserEvent("input.replace")))
                setReplacementFeedback("");
              for (const transaction of update.transactions) {
                if (!transaction.isUserEvent("input.replace")) continue;
                let count = 0;
                transaction.changes.iterChanges(() => ++count, true);
                setReplacementFeedback(count ? `已替换 ${count} 处` : "已定位，再按一次替换");
              }
            }
          }
          if (update.docChanged && !applyingExternalValueRef.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet) {
            const { anchor: nextAnchor, head: nextHead } = update.state.selection.main;
            onSelectionChangeRef.current?.({ anchor: nextAnchor, head: nextHead });
          }
        })
      ];
    const state = createEditorStateWithHistory(documentId, value, extensions);

    const view = new ThoughtRailEditorView({ state, parent: hostRef.current, dispatchTransactions: dispatchBesidePassages });
    viewRef.current = view;
    const releaseDrop = installResourceDropHandlers(view, () => onImportImageRef.current);
    const unregisterSearch = registerSelectionSearchEditor(documentId, view);
    // A whole-draft handoff starts the same mounted main editor with the
    // history owned by its new contents. A text transaction would retain undo.
    const resetSession = (event: Event) => {
      const { text } = (event as CustomEvent<{ text: string }>).detail;
      const compartments = [shortcutCompartmentRef.current, completionCompartmentRef.current, selectionHighlightCompartmentRef.current];
      const configured = compartments.map(c => c.reconfigure(c.get(view.state) ?? []));
      view.setState(createEditorStateWithHistory(documentId, text.replace(/\r\n?/g, "\n"), extensions));
      view.dispatch({ effects: [...configured, setThoughtRailImageAssets.of(currentImageAssets.current)] });
    };
    view.dom.addEventListener("thoughtrail:reset-editor-session", resetSession);
    view.dispatch({ effects: setThoughtRailImageAssets.of(imageAssets) });
    let flashTimer: number | null = null;
    if (selection && (selection.updatedAt ?? 0) > 0) {
      view.dispatch({ effects: setPreviousCursorFlash.of(selection.head) });
      flashTimer = window.setTimeout(() => {
        if (viewRef.current === view) {
          view.dispatch({ effects: setPreviousCursorFlash.of(null) });
        }
      }, 800);
    }

    return () => {
      if (flashTimer !== null) window.clearTimeout(flashTimer);
      view.dom.removeEventListener("thoughtrail:reset-editor-session", resetSession);
      editorHistoryCache.set(documentId, captureEditorHistory(view.state, documentId.startsWith("side:")));
      unregisterSearch();
      releaseDrop();
      view.destroy();
      viewRef.current = null;
      setSearchOpen(false);
    };
  }, [documentId]);

  useEffect(() => {
    viewRef.current?.contentDOM.setAttribute("aria-label", ariaLabel);
  }, [ariaLabel]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: selectionHighlightCompartmentRef.current.reconfigure(
      highlightMatchingSelection ? highlightSelectionMatches() : []
    ) });
  }, [highlightMatchingSelection]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: completionCompartmentRef.current.reconfigure(
      autoCompletion ? thoughtRailAutomaticCompletion : []
    ) });
  }, [autoCompletion]);

  // At once when the page takes a value in: put off, it would find keys typed since and take them back.
  useLayoutEffect(() => {
    const view = viewRef.current;
    // While the document changes, the editor of the one before is still here.
    if (!view || view.dom.dataset.editorDocumentId !== documentId) return;
    const before = view.state.doc.toString(), held = view.state.field(passagesField);
    if (before === value && samePassages(held, passages)) return;
    applyingExternalValueRef.current = true;
    try {
      if (!held.length && !passages.length) view.dispatch(externalSearchDocumentUpdate(view, value));
      // Only what differs changes, so that the caret and earlier undo steps keep their place. An undo in a
      // side draft must not take back a passage the manuscript gave it.
      else view.dispatch({
        ...before === value ? {} : { changes: textChange(before, value) }, effects: resetPassages.of(passages), filter: false,
        annotations: Transaction.addToHistory.of(before !== value && !documentId.startsWith("side:"))
      });
    } finally {
      applyingExternalValueRef.current = false;
    }
  }, [value, passages, documentId]);

  useEffect(() => { viewRef.current?.dispatch({ effects: showHidden.of(hiddenShown) }); }, [hiddenShown]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({ effects: setThoughtRailImageAssets.of(imageAssets) });
  }, [imageAssets]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: shortcutCompartmentRef.current.reconfigure(
        thoughtRailEditorShortcutKeymap(shortcuts)
      )
    });
  }, [shortcuts]);

  useEffect(() => {
    function handleEditorSearch(event: Event) {
      if (!activeForSearch) return;
      const request = editorSearchRequestDetail(event);
      const view = viewRef.current;
      if (!request || !view) return;
      if (request.documentId ? request.documentId !== documentId : documentId.startsWith("side:")) {
        if (searchPanelOpen(view.state)) closeSearchPanel(view);
        return;
      }
      searchFocusActionRef.current = request.action;
      openSearchPanel(view);
      setReplaceExpanded(request.action === "replace");
      setSearchFocusRequest(current => current + 1);
    }
    window.addEventListener(EDITOR_SEARCH_EVENT, handleEditorSearch);
    return () => window.removeEventListener(EDITOR_SEARCH_EVENT, handleEditorSearch);
  }, [activeForSearch, searchContainer, documentId]);

  useEffect(() => {
    if (!searchContainer) return;
    const handleReplace = (event: MouseEvent) => {
      const button = (event.target as HTMLElement).closest<HTMLButtonElement>('button[name="replace"],button[name="replaceAll"]');
      const view = viewRef.current;
      if (!button || !view) return;
      event.preventDefault(); event.stopPropagation();
      const query = getSearchQuery(view.state), scope = view.state.field(selectionSearchState);
      if (!query.search || !query.valid || (scope.enabled && !scope.range)) {
        setReplacementFeedback(editorSearchFeedback(view.state)); return;
      }
      try {
        const before = view.state.doc;
        (button.name === "replaceAll" ? replaceAll : replaceNext)(view);
        if (view.state.doc === before) setReplacementFeedback("已替换 0 处");
      } catch { setReplacementFeedback("替换执行失败，正文请以当前显示为准"); }
    };
    // CodeMirror reads its fields on keyup, which pasting and some input methods never send.
    const commit = (event: Event) => {
      if (!(event as InputEvent).isComposing) event.target?.dispatchEvent(new KeyboardEvent("keyup"));
    };
    searchContainer.addEventListener("click", handleReplace, true);
    searchContainer.addEventListener("input", commit);
    searchContainer.addEventListener("compositionend", commit);
    return () => {
      searchContainer.removeEventListener("click", handleReplace, true);
      searchContainer.removeEventListener("input", commit);
      searchContainer.removeEventListener("compositionend", commit);
    };
  }, [searchContainer]);

  function focusSearchField() {
    if (!searchContainer?.isConnected || !viewRef.current || !searchPanelOpen(viewRef.current.state)) return;
    // Nothing to replace yet: start with what to look for, or the replacement gets typed first.
    const name = searchFocusActionRef.current === "replace" && getSearchQuery(viewRef.current.state).search ? "replace" : "search";
    for (const input of searchContainer.querySelectorAll<HTMLInputElement>("input")) input.autocomplete = "off";
    // The controls are drawn as symbols; their names move into tooltips.
    for (const control of searchContainer.querySelectorAll<HTMLElement>("label, .cm-button")) control.title ||= control.textContent ?? "";
    const field = searchContainer.querySelector<HTMLInputElement>(`input[name='${name}']`);
    field?.focus();
    field?.select();
  }
  useLayoutEffect(focusSearchField, [searchFocusRequest]);

  useEffect(() => {
    // Without a query none of these can do anything.
    const empty = !viewRef.current || !getSearchQuery(viewRef.current.state).search;
    for (const button of searchContainer?.querySelectorAll<HTMLButtonElement>(".cm-search button:not([name=close])") ?? []) button.disabled = empty;
  }, [searchContainer, searchFeedback, searchOpen, replaceExpanded]);

  useEffect(
    () => () => {
      for (const timer of imageStatusTimersRef.current) window.clearTimeout(timer);
      imageStatusTimersRef.current.clear();
    },
    []
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !revealSelection || revealSelection.documentId !== documentId) return;
    const range = resolveEditorReveal(revealSelection, view.state.doc.toString());
    if (!range) { revealSelection.onStale?.(); return; }
    const { anchor, head } = range, from = Math.min(anchor, head), to = Math.max(anchor, head);
    if (touchesHidden(view.state, from, to)) {
      // What was found is out of sight here, so it is shown where it can be read.
      const passage = view.state.field(passagesField).find(passage => from < extentOf(passage).to && to > extentOf(passage).from);
      if (passage) requestPassageAction({ documentId, action: "open", ids: [passage.id],
        from: Math.max(0, from - passage.from), to: Math.min(to, passage.to) - passage.from });
    }
    view.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(Math.min(anchor, head), { y: "center" })
    });
    view.focus();
  }, [documentId, revealSelection?.requestId]);

  return (
    <>
    <div
      ref={hostRef}
      className={`markdown-editor${compact ? " markdown-editor--compact" : ""}`}
    />
    {activeForSearch && <FloatingSearchPanel
      open={searchOpen}
      title={documentId.startsWith("side:") ? "侧稿搜索替换" : "单篇搜索替换"}
      sideId={documentId.startsWith("side:") ? documentId : undefined}
      replaceExpanded={replaceExpanded}
      onReplaceExpandedChange={(expanded) => {
        searchFocusActionRef.current = expanded ? "replace" : "find";
        setReplaceExpanded(expanded);
        setSearchFocusRequest(current => current + 1);
      }}
      contentElement={searchContainer}
      onReady={focusSearchField}
      onClose={() => {
        const view = viewRef.current;
        if (!view) return;
        closeSearchPanel(view);
        view.focus();
      }}
    >
      <label className="search-toggle selection-search-option" title="仅选区"><input type="checkbox" checked={selectionScope.enabled}
        disabled={!selectionScope.enabled && !selectionScope.range}
        onChange={event => viewRef.current?.dispatch({ effects: enableSelectionSearch.of(event.target.checked) })} /><Icon name="selection" /><span>仅选区</span></label>
      <span className="search-break" />
      <p className={`search-feedback${/^\d|^$/u.test(searchFeedback) || searchFeedback === "没有匹配" ? " is-count" : ""}`} role="status">{searchFeedback}</p>
      <p className="search-feedback" role="status">{replacementFeedback}</p>
    </FloatingSearchPanel>}
    </>
  );
}
