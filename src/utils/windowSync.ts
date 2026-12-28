import type { ThoughtDocument } from "../types";

interface MergeVaultDocumentSnapshotsInput {
  localDocuments: readonly ThoughtDocument[];
  storedDocuments: readonly ThoughtDocument[];
  localBodies: ReadonlyMap<string, string>;
  persistedBodies: ReadonlyMap<string, string>;
  dirtyBodyIds: ReadonlySet<string>;
  dirtyViewStateIds: ReadonlySet<string>;
}

export interface MergeVaultDocumentSnapshotsResult {
  documents: ThoughtDocument[];
  bodies: Map<string, string>;
  persistedBodies: Map<string, string>;
  conflictIds: Set<string>;
  matchedDirtyIds: Set<string>;
  removedIds: Set<string>;
}

interface MergeStoredDocumentResultInput {
  localDocument: ThoughtDocument | undefined;
  storedDocument: ThoughtDocument;
  localBody: string | undefined;
  bodyDirty: boolean;
  viewStateDirty: boolean;
}

export interface MergeStoredDocumentResult {
  document: ThoughtDocument;
  body: string;
  keepBodyDirty: boolean;
}

/**
 * Merge the result of an awaited authoritative mutation without allowing its
 * late response to erase text typed while that mutation was in flight.
 */
export function mergeStoredDocumentResult({
  localDocument,
  storedDocument,
  localBody,
  bodyDirty,
  viewStateDirty
}: MergeStoredDocumentResultInput): MergeStoredDocumentResult {
  const keepBodyDirty = bodyDirty && localBody !== undefined && localBody !== storedDocument.body;
  const body = keepBodyDirty ? localBody : storedDocument.body;
  return {
    body,
    keepBodyDirty,
    document: {
      ...storedDocument,
      ...(storedDocument.draftVisible === false && localDocument?.draftVisible === true ? { draftVisible: true } : {}),
      body,
      ...(keepBodyDirty ? { proposedTitle: null } : {}),
      displayModifiedAt: keepBodyDirty ? localDocument?.displayModifiedAt : undefined,
      viewState: viewStateDirty && localDocument
        ? localDocument.viewState
        : storedDocument.viewState
    }
  };
}

export function mergeVaultDocumentSnapshots({
  localDocuments,
  storedDocuments,
  localBodies,
  persistedBodies,
  dirtyBodyIds,
  dirtyViewStateIds
}: MergeVaultDocumentSnapshotsInput): MergeVaultDocumentSnapshotsResult {
  const localById = new Map(localDocuments.map((document) => [document.id, document]));
  const storedIds = new Set(storedDocuments.map((document) => document.id));
  const nextPersistedBodies = new Map(persistedBodies);
  const documents: ThoughtDocument[] = [];
  const bodies = new Map<string, string>();
  const conflictIds = new Set<string>();
  const matchedDirtyIds = new Set<string>();
  const removedIds = new Set<string>();

  for (const local of localDocuments) {
    if (!local.isDraft || storedIds.has(local.id)) continue;
    documents.push(local);
    bodies.set(local.id, localBodies.get(local.id) ?? local.body);
  }

  for (const stored of storedDocuments) {
    const local = localById.get(stored.id);
    const localBody = localBodies.get(stored.id) ?? local?.body;
    const bodyDirty = dirtyBodyIds.has(stored.id) && localBody !== undefined;
    const viewStateDirty = dirtyViewStateIds.has(stored.id);

    if (bodyDirty && localBody === stored.body && !(local?.draftVisible === true && stored.draftVisible === false)) {
      matchedDirtyIds.add(stored.id);
      nextPersistedBodies.set(stored.id, stored.body);
      bodies.set(stored.id, stored.body);
      documents.push({
        ...stored,
        ...(stored.draftVisible === false && local?.draftVisible === true ? { draftVisible: true } : {}),
        viewState: viewStateDirty && local ? local.viewState : stored.viewState
      });
      continue;
    }

    if (bodyDirty && localBody !== undefined) {
      const persistedBody = persistedBodies.get(stored.id);
      if (persistedBody !== undefined && persistedBody !== stored.body) {
        conflictIds.add(stored.id);
      }
      bodies.set(stored.id, localBody);
      documents.push({
        ...stored,
        ...(stored.draftVisible === false && local?.draftVisible === true ? { draftVisible: true } : {}),
        body: localBody,
        proposedTitle: null,
        displayModifiedAt: local?.displayModifiedAt,
        updatedLabel: local?.updatedLabel ?? stored.updatedLabel,
        viewState: viewStateDirty && local ? local.viewState : stored.viewState
      });
      continue;
    }

    nextPersistedBodies.set(stored.id, stored.body);
    bodies.set(stored.id, stored.body);
    documents.push({
      ...stored,
      viewState: viewStateDirty && local ? local.viewState : stored.viewState
    });
  }

  for (const local of localDocuments) {
    if (local.isDraft || storedIds.has(local.id)) continue;
    const localBody = localBodies.get(local.id) ?? local.body;
    if (dirtyBodyIds.has(local.id)) {
      conflictIds.add(local.id);
      documents.push({ ...local, body: localBody });
      bodies.set(local.id, localBody);
    } else {
      nextPersistedBodies.delete(local.id);
      removedIds.add(local.id);
    }
  }

  return {
    documents,
    bodies,
    persistedBodies: nextPersistedBodies,
    conflictIds,
    matchedDirtyIds,
    removedIds
  };
}
