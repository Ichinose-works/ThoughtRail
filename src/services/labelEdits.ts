/**
 * Labels being edited in place. Like a title being typed, they are settled before the
 * writer leaves the draft, the view or the window, and hold them there if they cannot be.
 */
const editors = new Set<() => Promise<boolean>>();

/** Returns what to call when the editor goes; a save still running is waited for all the same. */
export function holdLabelEdit(commit: () => Promise<boolean>): (running?: Promise<boolean> | null) => void {
  editors.add(commit);
  return running => { if (running) void running.finally(() => editors.delete(commit)); else editors.delete(commit); };
}

export async function flushLabelEdits(): Promise<boolean> {
  return (await Promise.all([...editors].map(commit => commit()))).every(Boolean);
}

/** The labels as they are now, with only what was added and removed here applied to them. */
export function mergeTagEdit(now: readonly string[], base: readonly string[], edited: readonly string[]): string[] {
  const key = (tag: string) => tag.toLocaleLowerCase();
  const before = new Set(base.map(key)), after = new Set(edited.map(key)), kept = now.filter(tag => after.has(key(tag)) || !before.has(key(tag)));
  const present = new Set(kept.map(key));
  return [...kept, ...edited.filter(tag => !before.has(key(tag)) && !present.has(key(tag)))];
}
