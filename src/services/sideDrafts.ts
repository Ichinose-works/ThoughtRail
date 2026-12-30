import { invoke } from "@tauri-apps/api/core";
import { signalSettingChange } from "./settingsSync";
import { toThoughtDocument, type StoredDocumentDto } from "./vault";

export interface SideScope { libraryId: string; documentId: string }
export interface SideDraft { id: string; name: string; body: string; revision: number; createdAt?: number; updatedAt?: number }
export type SideDraftEntry = Pick<SideDraft, "id" | "name" | "revision">;
export interface ArchivedSideDraft extends SideDraftEntry { archivedAt: number }
export interface SideDrafts { drafts: SideDraft[]; archived: ArchivedSideDraft[]; lastUsedId: string | null; separators: boolean }
/** A selected passage in UTF-16 offsets of the main body. */
export interface ExcerptRange { from: number; to: number }

/** Non-empty passages of a selection in document order. */
export function excerptRanges(ranges: readonly { from: number; to: number }[]): ExcerptRange[] {
  return ranges.filter(range => range.from < range.to).map(({ from, to }) => ({ from, to })).sort((a, b) => a.from - b.from);
}

export type SideAction =
  | { kind: "create"; name?: string; body?: string }
  | { kind: "rename"; sideId: string; name: string; expectedRevision: number }
  | { kind: "close" | "reopen" | "delete"; sideId: string; expectedRevision: number }
  | { kind: "separators"; enabled: boolean }
  | { kind: "transfer"; expectedBody: string }
  | { kind: "undoTransfer"; sideId: string; token: string; expectedRevision: number }
  | { kind: "previewRestore"; sideId: string; token: string }
  | { kind: "restoreKeepingMain"; sideId: string; token: string; expectedRevision: number; expectedBody: string; expectedMainVersion: number }
  /** Sets passages aside, or copies them when `moveText` is false. `ids` repeats an undone excerpt. */
  | { kind: "excerpt"; sideId?: string; expectedSideRevision?: number; expectedBody: string; ranges: ExcerptRange[]; moveText: boolean; ids?: string[] }
  /** Shows passages in the manuscript again, or removes them from it as well. */
  | { kind: "release" | "erase"; ids: string[] };

interface Receipt {
  state: SideDrafts;
  affectedId: string | null;
  transferToken: string | null;
  main: StoredDocumentDto | null;
  /** The passages an excerpt set aside. */
  passages: string[];
}

export const sideScopeKey = (scope: SideScope) => `thoughtrail.side-drafts.${scope.libraryId}.${scope.documentId}`;
function announce(scope: SideScope) {
  signalSettingChange(sideScopeKey(scope));
  window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
}
export const listSideDrafts = (scope: SideScope) => invoke<SideDrafts>("list_side_drafts", { ...scope });
export async function mutateSideDraft(scope: SideScope, action: SideAction) {
  const result = await invoke<Receipt>("mutate_side_draft", { ...scope, action });
  if (action.kind !== "previewRestore") announce(scope);
  return { ...result, main: result.main && toThoughtDocument(result.main) };
}

interface PendingWrite {
  scope: SideScope;
  saved: SideDraft;
  body: string;
  editPending: boolean;
  timer?: number;
  running?: Promise<boolean>;
  error?: string;
  suspended?: boolean;
}

const writes = new Map<string, PendingWrite>();
const operations = new Set<Promise<unknown>>();
let version = 0;
const listeners = new Set<() => void>();
function notify() {
  version++;
  listeners.forEach(fn => fn());
}
export const observeSideWrites = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const sideWriteVersion = () => version;
const keyFor = (scope: SideScope, sideId: string) => sideScopeKey(scope) + "." + sideId;

export function displaySide(scope: SideScope, side: SideDraft) {
  const write = writes.get(keyFor(scope, side.id));
  if (!write || (!write.running && !write.editPending && write.saved.revision < side.revision)) return side;
  const latest = write.saved.revision > side.revision ? write.saved : side;
  return { ...latest, body: write.body };
}

export function sideSaveError(scope: SideScope, id: string) {
  return writes.get(keyFor(scope,id))?.error;
}

export function savedSideRevision(scope: SideScope, id: string, observed?: number) {
  const local = writes.get(keyFor(scope,id))?.saved.revision;
  return local === undefined ? observed : Math.max(local,observed ?? 0);
}

export function displacedSideWrites(scope: SideScope, state: SideDrafts) {
  const visible = new Set(state.drafts.map(d => d.id));
  return [...writes.values()].filter(write => sideScopeKey(scope) === sideScopeKey(write.scope) &&
    !write.suspended && write.editPending && !visible.has(write.saved.id))
    .map(write => ({ id:write.saved.id, name:write.saved.name }));
}

export function editSide(scope: SideScope, side: SideDraft, body: string) {
  const key = keyFor(scope,side.id);
  const previous = writes.get(key);
  const keep = previous && (previous.running || previous.editPending || previous.saved.revision >= side.revision);
  const write: PendingWrite = keep ? previous : { scope, saved: side, body: side.body, editPending: false };
  if (body === write.body) return;
  write.body = body;
  write.editPending = true;
  writes.set(key,write);
  window.clearTimeout(write.timer);
  if (!write.error) write.timer = window.setTimeout(() => void flushOne(write), 280);
  notify();
}

function flushOne(write: PendingWrite): Promise<boolean> {
  window.clearTimeout(write.timer);
  if (write.running) return write.running;
  if (write.suspended || !write.editPending) return Promise.resolve(!write.editPending);
  const run = async () => {
    try {
      while (!write.suspended && write.editPending) {
        const body = write.body;
        // Persist that this draft was edited even if the first edit was undone before autosave.
        write.saved = await invoke<SideDraft>("save_side_draft", { ...write.scope, sideId: write.saved.id,
          expectedRevision: write.saved.revision, body });
        write.editPending = body !== write.body;
        write.error = undefined;
        announce(write.scope);
      }
      return true;
    } catch (error) {
      write.error = String(error);
      return false;
    } finally {
      write.running = undefined;
      notify();
    }
  };
  write.running = run();
  return write.running;
}

export function trackSideOperation<T>(task: Promise<T>): Promise<T> {
  operations.add(task);
  return task.finally(() => { operations.delete(task); });
}

export async function flushSideDraftWrites(scope?: SideScope): Promise<boolean> {
  const targets = [...writes.values()].filter(w => !scope || sideScopeKey(w.scope) === sideScopeKey(scope));
  return (await Promise.all(targets.map(flushOne))).every(Boolean);
}

export function flushSideDraftWrite(scope: SideScope, sideId: string): Promise<boolean> {
  const pending = writes.get(keyFor(scope, sideId));
  return pending ? flushOne(pending) : Promise.resolve(true);
}

export async function settleSideDrafts(scope?: SideScope) {
  while (operations.size) await Promise.allSettled([...operations]);
  return flushSideDraftWrites(scope);
}

/** `readable` puts the text of passages in place; they stay with the draft that has them. */
export async function saveSideConflictAsCopy(scope: SideScope, id: string, readable: (body: string) => string) {
  const key = keyFor(scope,id);
  const write = writes.get(key);
  if (!write) throw new Error("当前侧稿没有待恢复输入");
  const body = write.body;
  const name = Array.from(write.saved.name).slice(0,154).join("") + "（本窗副本）";
  const receipt = await mutateSideDraft(scope, {kind: "create", name, body: readable(body)});
  if (writes.get(key) === write && write.body === body) writes.delete(key);
  notify();
  return receipt;
}

export function forgetCleanSideWrites(scope: SideScope) {
  for (const [key,write] of writes) {
    if (sideScopeKey(write.scope) === sideScopeKey(scope) && !write.running && !write.editPending) writes.delete(key);
  }
}

export function setSideOwnerHidden(scope: SideScope, hidden: boolean) {
  for (const write of writes.values()) {
    if (sideScopeKey(write.scope) !== sideScopeKey(scope)) continue;
    write.suspended = hidden;
    if (hidden) window.clearTimeout(write.timer);
    else void flushOne(write);
  }
  forgetCleanSideWrites(scope);
  notify();
}
