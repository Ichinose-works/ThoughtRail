import { foldState } from "@codemirror/language";
import { historyField } from "@codemirror/commands";
import { EditorSelection, EditorState } from "@codemirror/state";
import type { Extension } from "@codemirror/state";

export interface CachedEditorHistory {
  documentText: string;
  serializedHistory: unknown;
  serializedFolds?: unknown;
  selection?: ReturnType<EditorSelection["toJSON"]>;
}

export class EditorHistoryCache {
  private readonly entries = new Map<string, CachedEditorHistory>();

  constructor(private readonly capacity = 64) {}

  get(documentId: string): CachedEditorHistory | null {
    const cached = this.entries.get(documentId);
    if (!cached) return null;
    this.entries.delete(documentId);
    this.entries.set(documentId, cached);
    return cached;
  }

  set(documentId: string, cached: CachedEditorHistory): void {
    this.entries.delete(documentId);
    this.entries.set(documentId, cached);
    while (this.entries.size > this.capacity) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
    }
  }

  has(documentId: string): boolean {
    return this.entries.has(documentId);
  }

  delete(documentId: string): void {
    this.entries.delete(documentId);
  }
}

export const editorHistoryCache = new EditorHistoryCache();

export function captureEditorHistory(state: EditorState, keepSelection = false): CachedEditorHistory {
  return {
    documentText: state.doc.toString(),
    ...(keepSelection ? { selection: state.selection.toJSON() } : {}),
    serializedHistory: state.toJSON({ history: historyField }).history,
    serializedFolds: state.field(foldState, false) ? state.toJSON({ folds: foldState }).folds : undefined
  };
}

export function createEditorStateWithHistory(
  documentId: string,
  documentText: string,
  extensions: Extension
): EditorState {
  const cached = editorHistoryCache.get(documentId);
  if (!cached || cached.documentText !== documentText) {
    return EditorState.create({ doc: documentText, extensions });
  }
  try {
    return EditorState.fromJSON(
      {
        doc: documentText,
        selection: cached.selection ?? EditorSelection.single(0).toJSON(),
        history: cached.serializedHistory,
        ...(cached.serializedFolds ? { folds: cached.serializedFolds } : {})
      },
      { extensions },
      { history: historyField, ...(cached.serializedFolds ? { folds: foldState } : {}) }
    );
  } catch {
    return EditorState.create({ doc: documentText, extensions });
  }
}
