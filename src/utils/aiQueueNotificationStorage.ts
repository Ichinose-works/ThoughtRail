import type { AiJob } from "../types";
import {
  EMPTY_AI_QUEUE_NOTIFICATION_CURSOR,
  updateAiQueueNotificationState,
  type AiQueueNotificationCursor,
  type AiQueueNotificationReadVersions
} from "./aiQueueNotifications";

const STORAGE_PREFIX = "thoughtrail.ai.queue.read-baseline.v1:";
export const AI_QUEUE_READ_EVENT = "thoughtrail:ai-queue-read";
export const MAX_AI_QUEUE_READ_ENTRIES = 10_000;
export const MAX_AI_QUEUE_READ_STORAGE_LENGTH = 2 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type NotificationStorage = Pick<Storage, "getItem" | "setItem">;

export function aiQueueReadStorageKey(libraryId: string): string {
  return `${STORAGE_PREFIX}${libraryId.toLowerCase()}`;
}

// This only orders stamps already produced by the existing notification algorithm.
// Counting and determining which states notify remain in aiQueueNotifications.ts.
function versionParts(version: unknown): number[] | null {
  if (typeof version !== "string" || version.length > 100) return null;
  const match = /^(\d+):(awaiting_review|failed|applied):(unfinished|-?\d+)$/.exec(version);
  if (!match) return null;
  const attempt = Number(match[1]);
  const finished = match[3] === "unfinished" ? Number.MIN_SAFE_INTEGER : Number(match[3]);
  if (!Number.isSafeInteger(attempt) || !Number.isSafeInteger(finished)) return null;
  return [attempt, finished, match[2] === "applied" ? 2 : match[2] === "failed" ? 1 : 0];
}

function newerReadVersion(current: string | undefined, incoming: string): string {
  if (!current) return incoming;
  const left = versionParts(current)!;
  const right = versionParts(incoming)!;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? current : incoming;
  }
  return current;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function decodeAiQueueReadBaseline(
  raw: string | null,
  libraryId: string
): AiQueueNotificationCursor {
  try {
    if (!raw || raw.length > MAX_AI_QUEUE_READ_STORAGE_LENGTH || !UUID.test(libraryId)) {
      return EMPTY_AI_QUEUE_NOTIFICATION_CURSOR;
    }
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || value.version !== 1 ||
      value.libraryId !== libraryId.toLowerCase() || !isRecord(value.readVersions)) {
      return EMPTY_AI_QUEUE_NOTIFICATION_CURSOR;
    }
    const entries = Object.entries(value.readVersions);
    if (entries.length > MAX_AI_QUEUE_READ_ENTRIES ||
      entries.some(([id, version]) => !UUID.test(id) || !versionParts(version))) {
      return EMPTY_AI_QUEUE_NOTIFICATION_CURSOR;
    }
    return {
      initialized: true,
      readVersions: Object.fromEntries(entries) as Record<string, string>
    };
  } catch {
    return EMPTY_AI_QUEUE_NOTIFICATION_CURSOR;
  }
}

export function loadAiQueueReadBaseline(
  libraryId: string,
  storage?: NotificationStorage
): AiQueueNotificationCursor {
  try {
    const target = storage ?? window.localStorage;
    return decodeAiQueueReadBaseline(target.getItem(aiQueueReadStorageKey(libraryId)), libraryId);
  } catch {
    // Includes the localStorage getter itself throwing (e.g. disabled storage).
    return EMPTY_AI_QUEUE_NOTIFICATION_CURSOR;
  }
}

async function persistAiQueueReadChanges(
  libraryId: string,
  additions: AiQueueNotificationReadVersions,
  removedIds: string[],
  storage?: NotificationStorage
): Promise<void> {
  try {
    if (!UUID.test(libraryId)) return;
    const key = aiQueueReadStorageKey(libraryId);
    // Web Locks serialize read/merge/write across same-origin WebView windows.
    // On unsupported/blocked storage, retain the working in-memory notifications.
    if (typeof navigator === "undefined" || !navigator.locks) return;
    await navigator.locks.request(key, { signal: AbortSignal.timeout(1500) }, () => {
      const target = storage ?? window.localStorage;
      const current = loadAiQueueReadBaseline(libraryId, target);
      const readVersions: Record<string, string> = { ...current.readVersions };
      for (const id of removedIds) delete readVersions[id];
      for (const [id, version] of Object.entries(additions)) {
        if (UUID.test(id) && versionParts(version)) {
          readVersions[id] = newerReadVersion(readVersions[id], version);
        }
      }
      // Deterministically retain the newest stamps if a very large queue exceeds
      // this UI cache's budget. Eviction can re-notify, never hide an unseen result.
      const entries = Object.entries(readVersions).sort(([leftId, left], [rightId, right]) => {
        const a = versionParts(left)!;
        const b = versionParts(right)!;
        return b[1] - a[1] || b[0] - a[0] || leftId.localeCompare(rightId);
      }).slice(0, MAX_AI_QUEUE_READ_ENTRIES);
      const raw = JSON.stringify({
        version: 1,
        libraryId: libraryId.toLowerCase(),
        readVersions: Object.fromEntries(entries)
      });
      if (raw.length <= MAX_AI_QUEUE_READ_STORAGE_LENGTH && target.getItem(key) !== raw) {
        target.setItem(key, raw);
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(AI_QUEUE_READ_EVENT, { detail: { libraryId, raw } }));
      }
    });
  } catch {
    // Notification preferences never block queue execution, startup, or safe close.
  }
}

/** One instance per window/library; shared read stamps never change authoritative jobs. */
export class AiQueueNotificationSession {
  private cursor: AiQueueNotificationCursor;
  private knownJobIds: Set<string>;
  private pendingWrite = Promise.resolve();

  constructor(readonly libraryId: string, private readonly storage?: NotificationStorage) {
    this.cursor = loadAiQueueReadBaseline(libraryId, storage);
    this.knownJobIds = new Set(Object.keys(this.cursor.readVersions));
  }

  unreadJobIds: string[] = [];

  mergeBaseline(raw?: string | null) {
    const incoming = raw === undefined ? loadAiQueueReadBaseline(this.libraryId, this.storage)
      : decodeAiQueueReadBaseline(raw, this.libraryId);
    if (!incoming.initialized) return;
    const readVersions = { ...this.cursor.readVersions };
    for (const [id, version] of Object.entries(incoming.readVersions)) {
      readVersions[id] = newerReadVersion(readVersions[id], version);
    }
    this.cursor = { initialized: true, readVersions };
  }

  update(jobs: AiJob[], queueVisible: boolean, viewedJobIds?: ReadonlySet<string>): number {
    this.mergeBaseline();
    const previous = this.cursor;
    const next = updateAiQueueNotificationState(previous, jobs, queueVisible, viewedJobIds);
    this.unreadJobIds = next.unreadJobIds;
    const existingIds = new Set(jobs.map((job) => job.id));
    // Only delete IDs this window has actually known. A stale snapshot cannot
    // erase a new job which another window has just acknowledged.
    const removedIds = [...this.knownJobIds].filter((id) => !existingIds.has(id));
    const additions = Object.fromEntries(Object.entries(next.cursor.readVersions).filter(
      ([id, version]) => queueVisible || previous.readVersions[id] !== version
    ));
    this.cursor = next.cursor;
    this.knownJobIds = existingIds;
    if (!previous.initialized || removedIds.length || Object.keys(additions).length) {
      this.pendingWrite = this.pendingWrite.then(() => persistAiQueueReadChanges(
        this.libraryId, additions, removedIds, this.storage
      ));
    }
    return next.unreadCount;
  }

  flush = async (): Promise<void> => {
    // Include updates queued while an earlier write was waiting for its lock.
    let pending: Promise<void>;
    do {
      pending = this.pendingWrite;
      await pending;
    } while (pending !== this.pendingWrite);
  };
}
