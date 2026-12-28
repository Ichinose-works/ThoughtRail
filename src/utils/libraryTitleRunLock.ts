/** Held for the whole lifetime of a library-wide title run, pauses included. */
const LOCK_PREFIX = "thoughtrail.library-titles:";

export const libraryTitleRunLockName = (libraryId: string) => LOCK_PREFIX + libraryId;

// Runs started in this window, also covering environments without Web Locks.
const localRuns = new Set<string>();

export function markLocalLibraryTitleRun(libraryId: string, active: boolean) {
  if (active) localRuns.add(libraryId);
  else localRuns.delete(libraryId);
}

/** Whether a library-wide title run is active in this or another window (any library when none is given). */
export async function libraryTitleRunActive(libraryId?: string): Promise<boolean> {
  const matches = (name?: string) => !!name && (libraryId ? name === libraryTitleRunLockName(libraryId) : name.startsWith(LOCK_PREFIX));
  if ([...localRuns].some(id => matches(libraryTitleRunLockName(id)))) return true;
  if (typeof navigator === "undefined" || !navigator.locks?.query) return false;
  try {
    const { held = [] } = await navigator.locks.query();
    return held.some(lock => matches(lock.name));
  } catch {
    return false;
  }
}
