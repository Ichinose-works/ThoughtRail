import { ChangeSet, EditorState, StateEffect, StateField, type TransactionSpec } from "@codemirror/state";
import { getSearchQuery, searchPanelOpen, SearchQuery, setSearchQuery } from "@codemirror/search";
import { EditorView } from "@codemirror/view";
import { passagesField, touchesHidden } from "./passageExtensions";

export interface SearchSelectionRange { from: number; to: number }
export interface SelectionSearchState { enabled: boolean; range: SearchSelectionRange | null }
export const captureSearchSelection = StateEffect.define<null>();
export const enableSelectionSearch = StateEffect.define<boolean>();
export const invalidateSearchSelection = StateEffect.define<null>();
const empty: SelectionSearchState = { enabled: false, range: null };

// With several selected passages, the search scope is the main (last) one.
function selectionRange(state: EditorState): SearchSelectionRange | null {
  const { main } = state.selection;
  return main.empty ? null : { from: main.from, to: main.to };
}

export const selectionSearchState = StateField.define<SelectionSearchState>({
  create: () => empty,
  update(value, tr) {
    let next = value;
    if (tr.docChanged && next.range) {
      const from = tr.changes.mapPos(next.range.from, -1), to = tr.changes.mapPos(next.range.to, 1);
      next = { ...next, range: from < to ? { from, to } : null };
    }
    if (!searchPanelOpen(tr.startState) && searchPanelOpen(tr.state)) {
      next = { enabled: false, range: selectionRange(tr.startState) };
    } else if (searchPanelOpen(tr.startState) && !searchPanelOpen(tr.state)) next = empty;
    // A passage the author selects while the panel is open becomes the range; stepping through matches does not.
    if (tr.selection && searchPanelOpen(tr.state) && tr.isUserEvent("select") && !tr.isUserEvent("select.search") && (!next.enabled || !next.range)) {
      const range = selectionRange(tr.state);
      if (range) next = { ...next, range };
    }
    for (const effect of tr.effects) {
      if (effect.is(captureSearchSelection)) next = { enabled: false, range: selectionRange(tr.startState) };
      if (effect.is(enableSelectionSearch)) next = { ...next, enabled: effect.value };
      if (effect.is(invalidateSearchSelection)) next = { ...next, range: null };
    }
    return next;
  }
});

// Apply the scope to CodeMirror's own query, including its navigation and replacement commands.
// Text a manuscript hides is neither found nor replaced.
export const selectionSearchExtension = [selectionSearchState, EditorState.transactionExtender.of(tr => {
  const scope = tr.state.field(selectionSearchState), before = tr.startState.field(selectionSearchState);
  const query = getSearchQuery(tr.state);
  const hides = Boolean(tr.state.field(passagesField, false)?.length), hid = Boolean(tr.startState.field(passagesField, false)?.length);
  if (!tr.effects.some(effect => effect.is(setSearchQuery)) && scope.enabled === before.enabled &&
      scope.range === before.range && hides === hid) return null;
  if (!scope.enabled && !before.enabled && !hides && !hid) return null;
  return { effects: setSearchQuery.of(new SearchQuery({ ...query,
    test: scope.enabled || hides ? (_match, state, from, to) => {
      const current = state.field(selectionSearchState).range;
      return !touchesHidden(state, from, to) && (!scope.enabled || Boolean(current && from >= current.from && to <= current.to));
    } : undefined
  })) };
})];

// Window-local adapter for the existing flow panel; editor state owns all range mapping.
const editors = new Map<string, EditorView>();
const listeners = new Set<(id: string, scope: SelectionSearchState) => void>();
const pendingReplacements = new WeakMap<EditorView, { before: string; after: string; changes: ChangeSet }>();
export function registerSelectionSearchEditor(id: string, view: EditorView) {
  editors.set(id, view);
  return () => {
    if (editors.get(id) !== view) return;
    editors.delete(id);
    publishSelectionSearch(id, { enabled: true, range: null });
  };
}
export function publishSelectionSearch(id: string, scope: SelectionSearchState) {
  for (const listener of listeners) listener(id, scope);
}
export function listenSelectionSearch(listener: (id: string, scope: SelectionSearchState) => void) {
  listeners.add(listener); return () => { listeners.delete(listener); };
}
export function captureDocumentSearchSelection(id: string): SelectionSearchState {
  const view = editors.get(id);
  view?.dispatch({ effects: captureSearchSelection.of(null) });
  return view?.state.field(selectionSearchState) ?? empty;
}
export function setDocumentSelectionSearch(id: string, enabled: boolean) {
  const view = editors.get(id);
  view?.dispatch({ effects: enableSelectionSearch.of(enabled) });
}
const editorText = (stored: string) => stored.replace(/\r\n?/g, "\n");
/** `before` and `after` are stored bodies; `changes` are editor positions, where a line break is one character. */
export function expectSelectionSearchReplacement(id: string, before: string, after: string,
  changes: readonly { from: number; to: number; insert: string }[]) {
  const view = editors.get(id);
  const shown = editorText(before);
  if (view?.state.doc.toString() === shown) pendingReplacements.set(view,
    { before: shown, after: editorText(after), changes: ChangeSet.of(changes, shown.length) });
}
export function clearExpectedSearchReplacement(id: string) {
  const view = editors.get(id); if (view) pendingReplacements.delete(view);
}
export function externalSearchDocumentUpdate(view: EditorView, value: string): TransactionSpec {
  const pending = pendingReplacements.get(view);
  pendingReplacements.delete(view);
  if (pending?.before === view.state.doc.toString() && pending.after === value) return { changes: pending.changes };
  return { changes: { from: 0, to: view.state.doc.length, insert: value }, effects: invalidateSearchSelection.of(null) };
}
