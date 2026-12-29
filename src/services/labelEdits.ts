/**
 * Labels being edited in place. Like a title being typed, they are settled before the
 * writer leaves the draft, the view or the window, and hold them there if they cannot be.
 */
export interface LabelDraft { tags: readonly string[]; text: string; base: readonly string[] }
interface LabelEdit {
  documentId: string;
  commit: () => Promise<boolean>;
  /** Brings what could not be saved back into view. */
  show?: () => void;
  /** What to open the next editor of this document with, should this one go before it could save. */
  draft?: () => LabelDraft;
}
const editors = new Set<LabelEdit>();
/** Edits whose editor is gone and which are still not saved. */
const left = new Set<LabelEdit>();

/** Returns what to call when the editor goes, with its last save if there is one to wait for. */
export function holdLabelEdit(edit: LabelEdit): (saving?: Promise<boolean> | null) => void {
  for (const other of left) if (other.documentId === edit.documentId) left.delete(other);
  editors.add(edit);
  return saving => void Promise.resolve(saving ?? true).then(saved => { if (!saved && edit.draft) left.add(edit); editors.delete(edit); });
}

export const leftLabels = (documentId: string) => [...left].find(edit => edit.documentId === documentId)?.draft?.();

/** Labels of a document that is no longer here have nothing to be saved to. */
export async function flushLabelEdits(here: (documentId: string) => boolean = () => true): Promise<boolean> {
  for (const edit of left) if (!here(edit.documentId)) left.delete(edit);
  const failed = (await Promise.all([...editors, ...left].map(async edit => {
    if (!await edit.commit()) return edit;
    left.delete(edit);
    return null;
  }))).filter(edit => edit !== null);
  failed[0]?.show?.();
  return !failed.length;
}

/** Drafts whose labels are being edited: a flow keeps their cards while it scrolls. */
export const labelsInEdit = () => new Set([...editors].map(edit => edit.documentId));

/** The labels as they are now, with only what was added and removed here applied to them. */
export function mergeTagEdit(now: readonly string[], base: readonly string[], edited: readonly string[]): string[] {
  const key = (tag: string) => tag.toLocaleLowerCase();
  const before = new Set(base.map(key)), after = new Set(edited.map(key)), kept = now.filter(tag => after.has(key(tag)) || !before.has(key(tag)));
  const present = new Set(kept.map(key));
  return [...kept, ...edited.filter(tag => !before.has(key(tag)) && !present.has(key(tag)))];
}
