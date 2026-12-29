import { aggregateFolderViewId } from "./aggregate";
import { tagViewId } from "./library";
import type { AggregateSnapshot, ThoughtDocument, ThoughtFolder } from "../types";

export interface SidebarExpansionSnapshot {
  workspace?: WorkspaceRecovery;
  folders: string[];
  aggregateRoot: boolean;
  aggregateFolders: string[];
  tags: string[];
  recent: boolean;
  documentGroups: string[];
}

export interface SidebarExpansionViews {
  folders: readonly ThoughtFolder[];
  documents: readonly ThoughtDocument[];
  aggregate: AggregateSnapshot | null;
}

const PREFIX = "thoughtrail.sidebar.expansion.v1:";
const MAX_LENGTH = 512 * 1024;
const MAX_IDS = 10_000;
const SEED_PREFIX = "thoughtrail.sidebar.initial.v1:";
const SEED_LIFETIME_MS = 120_000;
const initialSnapshots = new Map<string, { libraryId: string | null; state: SidebarExpansionSnapshot }>();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ARRAY_KEYS = ["folders", "aggregateFolders", "tags", "documentGroups"] as const;

export function sidebarExpansionKey(libraryId: string): string | null {
  return UUID.test(libraryId) ? `${PREFIX}${libraryId.toLowerCase()}` : null;
}

export function parseSidebarExpansion(value: unknown): SidebarExpansionSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const source = value as Record<string, unknown>;
  if (typeof source.aggregateRoot !== "boolean" || typeof source.recent !== "boolean") return null;
  let count = 0;
  let length = 0;
  for (const key of ARRAY_KEYS) {
    const ids = source[key];
    if (!Array.isArray(ids) || (count += ids.length) > MAX_IDS) return null;
    for (const id of ids) {
      if (typeof id !== "string" || !id.length || id.length > 2048 || /[\u0000-\u001f]/.test(id)) return null;
      length += id.length;
      if (length > MAX_LENGTH) return null;
    }
  }
  return {
    ...(parseWorkspaceRecovery(source.workspace) ? { workspace: parseWorkspaceRecovery(source.workspace) } : {}),
    folders: [...new Set(source.folders as string[])],
    aggregateRoot: source.aggregateRoot,
    aggregateFolders: [...new Set(source.aggregateFolders as string[])],
    tags: [...new Set(source.tags as string[])],
    recent: source.recent,
    documentGroups: [...new Set(source.documentGroups as string[])]
  };
}

function browserStorage(): Storage | null {
  try { return typeof window === "undefined" ? null : window.localStorage; }
  catch { return null; }
}

export function loadSidebarExpansion(libraryId: string, storage = browserStorage()): SidebarExpansionSnapshot | null {
  const key = sidebarExpansionKey(libraryId);
  if (!key) return null;
  try {
    const raw = storage?.getItem(key);
    if (!raw || raw.length > MAX_LENGTH) return null;
    const envelope = JSON.parse(raw);
    if (envelope?.version !== 1 || envelope.libraryId !== libraryId.toLowerCase()) return null;
    return parseSidebarExpansion(envelope.state);
  } catch { return null; }
}

export function persistSidebarExpansion(libraryId: string, state: SidebarExpansionSnapshot, storage = browserStorage()): boolean {
  const key = sidebarExpansionKey(libraryId);
  const validated = parseSidebarExpansion(state);
  if (!key || !storage || !validated) return false;
  try {
    const writeId = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${Math.random()}`;
    const raw = JSON.stringify({ version: 1, libraryId: libraryId.toLowerCase(), writeId, state: validated });
    if (raw.length > MAX_LENGTH) return false;
    storage.setItem(key, raw);
    return true;
  } catch { return false; }
}

export function defaultSidebarExpansion(views: SidebarExpansionViews, activeFolderId: string): SidebarExpansionSnapshot {
  return {
    folders: views.folders.map(({ id }) => id),
    // A second listing of the same drafts; open it when it is wanted.
    aggregateRoot: activeFolderId.startsWith("aggregate"),
    aggregateFolders: views.aggregate?.folders.map(({ id }) => id) ?? [],
    tags: activeFolderId.startsWith("tag:") ? [activeFolderId] : [],
    recent: activeFolderId === "recent",
    documentGroups: []
  };
}

export function pruneSidebarExpansion(state: SidebarExpansionSnapshot, views: SidebarExpansionViews): SidebarExpansionSnapshot {
  const folders = new Set(views.folders.map(({ id }) => id));
  const aggregateFolders = new Set(views.aggregate?.folders.map(({ id }) => id) ?? []);
  const tags = new Set(views.documents.flatMap(({ tags }) => tags.map(tagViewId)));
  const groups = new Set([...folders, ...[...aggregateFolders].map(aggregateFolderViewId), ...tags, "__recent__"]);
  return {
    ...state,
    folders: state.folders.filter((id) => folders.has(id)),
    aggregateFolders: state.aggregateFolders.filter((id) => aggregateFolders.has(id)),
    tags: state.tags.filter((id) => tags.has(id)),
    documentGroups: state.documentGroups.filter((id) => groups.has(id))
  };
}

/** A window-local store. Only a successful library exit writes the recovery snapshot. */
export class SidebarExpansionSession {
  private state: SidebarExpansionSnapshot | null;
  private listeners = new Set<() => void>();
  private views: SidebarExpansionViews | null = null;
  private interacted = false;
  private receivedInitial = false;
  private workspace: WorkspaceRecovery | undefined;

  constructor(readonly libraryId: string | null, private storage = browserStorage(), initialWindowId?: string | null) {
    this.state = libraryId ? loadSidebarExpansion(libraryId, storage) : null;
    const cached = initialWindowId ? initialSnapshots.get(initialWindowId) : null;
    if (cached?.libraryId === libraryId) this.offerInitial(cached.state);
    if (initialWindowId && storage) {
      try {
        const key = `${SEED_PREFIX}${initialWindowId}`;
        const raw = storage.getItem(key);
        if (raw && raw.length <= MAX_LENGTH) {
          const record = JSON.parse(raw);
          const age = Date.now() - record.createdAt;
          if (record.version === 1 && record.libraryId === libraryId && age >= 0 && age <= SEED_LIFETIME_MS) {
            this.offerInitial(record.state);
            if (this.state) initialSnapshots.set(initialWindowId, { libraryId, state: this.state });
            storage.removeItem(key);
          }
        }
      } catch { /* Corrupt presentation seeds never block the editor. */ }
    }
    this.workspace = this.state?.workspace;
  }

  initialWorkspace = () => this.workspace;
  captureWorkspace = (value: WorkspaceRecovery) => { this.workspace = value; };
  rememberScrollTop = (sidebarScrollTop: number) => { if (this.workspace && this.workspace.sidebarScrollTop !== sidebarScrollTop) this.workspace = { ...this.workspace, sidebarScrollTop }; };
  getScrollTop = () => this.workspace?.sidebarScrollTop ?? 0;
  exportSnapshot = () => this.state ? { ...this.state, workspace: this.workspace } : null;

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private replace(state: SidebarExpansionSnapshot) {
    if (JSON.stringify(this.state) === JSON.stringify(state)) return;
    this.state = state;
    this.listeners.forEach((listener) => listener());
  }

  reconcile(views: SidebarExpansionViews, activeFolderId: string) {
    const previousViews = this.views;
    this.views = views;
    const next = pruneSidebarExpansion(this.state ?? defaultSidebarExpansion(views, activeFolderId), views);
    // Newly created folders retain the established expanded-by-default behavior.
    // The first successful load must not reopen folders from a saved collapsed snapshot.
    if (previousViews) {
      const previousFolders = new Set(previousViews.folders.map(({ id }) => id));
      const previousAggregate = new Set(previousViews.aggregate?.folders.map(({ id }) => id) ?? []);
      next.folders = [...new Set([...next.folders, ...views.folders.filter(({ id }) => !previousFolders.has(id)).map(({ id }) => id)])];
      next.aggregateFolders = [...new Set([...next.aggregateFolders, ...(views.aggregate?.folders.filter(({ id }) => !previousAggregate.has(id)).map(({ id }) => id) ?? [])])];
    }
    this.replace(next);
  }

  update(change: (state: SidebarExpansionSnapshot) => SidebarExpansionSnapshot) {
    if (!this.state) return;
    this.interacted = true;
    this.replace(change(this.state));
  }

  offerInitial(value: unknown): boolean {
    const state = parseSidebarExpansion(value);
    if (!state || this.interacted || this.receivedInitial) return false;
    this.receivedInitial = true;
    this.workspace = state.workspace;
    this.replace(this.views ? pruneSidebarExpansion(state, this.views) : state);
    return true;
  }

  remember() {
    return Boolean(this.libraryId && this.views && this.state &&
      persistSidebarExpansion(this.libraryId, { ...this.state, workspace: this.workspace }, this.storage));
  }

  async closeWindow(destroy: () => Promise<void>): Promise<void> {
    const key = this.libraryId ? sidebarExpansionKey(this.libraryId) : null;
    let started = false;
    const close = async () => {
      started = true;
      let previous: string | null | undefined;
      let written: string | null = null;
      try { previous = key ? this.storage?.getItem(key) ?? null : null; } catch { /* unavailable */ }
      if (this.remember()) {
        try { written = this.storage?.getItem(key!) ?? null; } catch { /* unavailable */ }
      }
      try { await destroy(); }
      catch (error) {
        // A rejected native close must not become the recovery preference.
        try {
          if (key && previous !== undefined && written && this.storage?.getItem(key) === written) {
            if (previous === null) this.storage.removeItem(key);
            else this.storage.setItem(key, previous);
          }
        } catch { /* best effort */ }
        throw error;
      }
    };
    try {
      if (key && typeof navigator !== "undefined" && navigator.locks?.request) {
        // Serialize the final save + native destruction, not live sidebar changes.
        await navigator.locks.request(`${key}:close`, close);
        return;
      }
    } catch (error) {
      if (started) throw error;
    }
    await close();
  }
}

/** One-time handoff addressed to the UUID returned by the existing window creator.
 * The record bridges either startup order; it is never a live preference broadcast. */
export function publishSidebarWindowSeed(windowId: string, session: SidebarExpansionSession, storage = browserStorage(), now = Date.now(), newDocumentFolderId?: string) {
  const snapshot = session.exportSnapshot();
  const state = snapshot?.workspace && newDocumentFolderId
    ? { ...snapshot, workspace: { ...snapshot.workspace, newDocumentFolderId } } : snapshot;
  if (!UUID.test(windowId) || !session.libraryId || !state || !storage) return;
  try {
    const expired: string[] = [];
    for (let index = 0; index < storage.length; index++) {
      const key = storage.key(index);
      if (!key?.startsWith(SEED_PREFIX)) continue;
      const raw = storage.getItem(key);
      try {
        const record = raw && raw.length <= MAX_LENGTH ? JSON.parse(raw) : null;
        if (!record || !Number.isFinite(record.createdAt) || now - record.createdAt > SEED_LIFETIME_MS || record.createdAt > now) expired.push(key);
      } catch { expired.push(key); }
    }
    expired.forEach((key) => storage.removeItem(key));
    const raw = JSON.stringify({ version: 1, libraryId: session.libraryId, createdAt: now, state });
    if (raw.length <= MAX_LENGTH) storage.setItem(`${SEED_PREFIX}${windowId}`, raw);
  } catch { /* A missing handoff falls back to the library recovery snapshot. */ }
}

export function receiveSidebarWindowSeed(windowId: string, session: SidebarExpansionSession, storage = browserStorage()): () => void {
  if (!UUID.test(windowId) || !storage || typeof window === "undefined") return () => {};
  const key = `${SEED_PREFIX}${windowId}`;
  const dispose = () => window.removeEventListener("storage", onStorage);
  function consume() {
    try {
      const raw = storage!.getItem(key);
      if (raw === null) return;
      storage!.removeItem(key);
      dispose();
      if (raw.length > MAX_LENGTH) return;
      const record = JSON.parse(raw);
      const age = Date.now() - record.createdAt;
      if (record.version !== 1 || record.libraryId !== session.libraryId || !Number.isFinite(age) || age < 0 || age > SEED_LIFETIME_MS) return;
      session.offerInitial(record.state);
    } catch { /* UI preferences must not block loading. */ }
  }
  function onStorage(event: StorageEvent) {
    if (event.key === key && event.storageArea === storage) consume();
  }
  window.addEventListener("storage", onStorage);
  consume();
  return dispose;
}
import { parseWorkspaceRecovery, type WorkspaceRecovery } from "./workspaceRecovery";
