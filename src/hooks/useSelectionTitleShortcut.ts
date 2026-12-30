import { useCallback, useEffect, useRef, useState } from "react";
import type { Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { validateInlineTitle } from "../components/InlineTitleEditor";
import { shortcutMatchesEvent } from "../utils/shortcutPreferences";
import { shownSelection } from "../passageExtensions";
import {
  ADD_TITLE_SELECTION, TITLE_SOURCE_CHANGED, markTitleFragments, mergeTitleFragments,
  titleFromFragments, titleOutsideViewport, type TitleFragment
} from "../utils/selectionTitle";

interface FragmentCollection {
  id: string;
  view: EditorView;
  source: Text;
  ranges: TitleFragment[];
}

export function useSelectionTitleShortcut(options: {
  shortcut: string;
  addShortcut?: string;
  activeId?: string | null;
  available?: (documentId: string) => boolean;
  blocked: () => boolean;
  onEdit?: (view: EditorView, documentId: string, candidate?: string) => boolean;
  onSave: (documentId: string, title: string) => Promise<void>;
  onError: (message: string) => void;
}) {
  const current = useRef(options);
  current.current = options;
  const [collection, setCollection] = useState<FragmentCollection | null>(null);
  const collected = useRef(collection);

  const clear = useCallback((removeMarks = true) => {
    const target = collected.current;
    if (removeMarks && target) markTitleFragments(target.view, []);
    collected.current = null;
    setCollection(null);
  }, []);

  const preview = useCallback(() => {
    const target = collected.current;
    if (!target || current.current.blocked() || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    if (!target.view.dom.isConnected || target.view.state.doc !== target.source ||
        current.current.available?.(target.id) === false) { clear(); return; }
    const candidate = titleFromFragments(target.source, target.ranges);
    if (current.current.onEdit?.(target.view, target.id, candidate)) clear();
  }, [clear]);

  useEffect(() => {
    const target = collected.current;
    if (target && options.activeId !== undefined && options.activeId !== target.id) clear();
  }, [options.activeId, clear]);

  useEffect(() => {
    let saving = false;
    function add(view: EditorView) {
      const id = view.dom.dataset.editorDocumentId;
      if (!id || !view.dom.isConnected || view.composing || current.current.blocked() ||
          current.current.available?.(id) === false) return;
      const selected = shownSelection(view.state);
      if (!selected.length) return;
      const meaningful = selected.filter(range => titleFromFragments(view.state.doc, [range]));
      if (!meaningful.length) { current.current.onError("请选择含有文字的片段。"); return; }
      let previous = collected.current;
      if (previous && (previous.view !== view || previous.source !== view.state.doc)) {
        clear();
        previous = null;
      }
      const ranges = mergeTitleFragments([...(previous?.ranges ?? []), ...meaningful]);
      markTitleFragments(view, ranges);
      const next = { id, view, ranges, source: view.state.doc };
      collected.current = next;
      setCollection(next);
    }
    const fromMenu = (event: Event) => add((event as CustomEvent<EditorView>).detail);
    const sourceChanged = (event: Event) => {
      if (collected.current?.view === (event as CustomEvent<EditorView>).detail) {
        // The field already erased its decorations in this transaction.
        clear(false);
      }
    };
    function handleKey(event: KeyboardEvent) {
      const state = current.current;
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const host = event.target instanceof Element ? event.target.closest<HTMLElement>(".cm-editor") : null;
      const view = host && EditorView.findFromDOM(host);
      const id = host?.dataset.editorDocumentId;
      if (!view?.hasFocus || !id || view.composing || state.available?.(id) === false) return;
      const target = collected.current?.view === view ? collected.current : null;
      const addKey = state.addShortcut && shortcutMatchesEvent(state.addShortcut, event);
      const editKey = shortcutMatchesEvent(state.shortcut, event);
      const cancelKey = target && event.key === "Escape";
      if (!addKey && !editKey && !cancelKey) return;
      const ranges = mergeTitleFragments(shownSelection(view.state));
      const atCaret = editKey && !target && !ranges.length && state.onEdit && titleOutsideViewport(view);
      if (!target && !ranges.length && !atCaret) return;
      event.preventDefault();
      event.stopPropagation();
      if (saving || event.repeat || state.blocked()) return;
      if (cancelKey) { clear(); return; }
      if (addKey) { add(view); return; }
      if (target) { preview(); return; }
      if (atCaret) { state.onEdit?.(view, id); return; }
      const title = titleFromFragments(view.state.doc, ranges);
      const error = validateInlineTitle(title);
      if (state.onEdit && title && (ranges.length > 1 || error)) { state.onEdit(view, id, title); return; }
      if (error) { state.onError(error); return; }
      saving = true;
      Promise.resolve().then(() => state.onSave(id, title)).catch((failure: unknown) => {
        state.onError(`标题没有保存：${String(failure).replace(/^Error:\s*/, "")}`);
      }).finally(() => { saving = false; });
    }
    window.addEventListener(ADD_TITLE_SELECTION, fromMenu);
    window.addEventListener(TITLE_SOURCE_CHANGED, sourceChanged);
    window.addEventListener("keydown", handleKey, true);
    return () => {
      window.removeEventListener(ADD_TITLE_SELECTION, fromMenu);
      window.removeEventListener(TITLE_SOURCE_CHANGED, sourceChanged);
      window.removeEventListener("keydown", handleKey, true);
      if (collected.current) markTitleFragments(collected.current.view, []);
    };
  }, [clear, preview]);
  return { collection, preview, clear };
}
