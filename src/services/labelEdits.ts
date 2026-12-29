/**
 * Labels being edited in place. Like a title being typed, they are settled before the
 * writer leaves the draft, the view or the window, and hold them there if they cannot be.
 */
interface LabelEdit { documentId: string; commit: () => Promise<boolean>; /** Brings what could not be saved back into view. */ show?: () => void }
const editors = new Set<LabelEdit>();

/** Returns what to call when the editor goes; a save still running is waited for all the same. */
export function holdLabelEdit(edit: LabelEdit): (running?: Promise<boolean> | null) => void {
  editors.add(edit);
  return running => { if (running) void running.finally(() => editors.delete(edit)); else editors.delete(edit); };
}

export async function flushLabelEdits(): Promise<boolean> {
  const failed = (await Promise.all([...editors].map(async edit => await edit.commit() ? null : edit))).filter(edit => edit !== null);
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
