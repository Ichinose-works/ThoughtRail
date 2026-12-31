import { useCallback, useEffect, useRef, useState } from "react";
import { recordDocumentSync } from "../services/diagnostics";
import { performVaultFolderAction, undoVaultFolderAction, type FolderActionInput, type FolderActionUndo } from "../services/folderActions";
import { isRecoverableSyncError, probeVaultSync } from "../services/syncRecovery";
import { distrustPassages } from "../services/passages";
import { documentModifiedLabel } from "../utils/documentTime";
import { mergeVaultAggregateFolders, undoVaultAggregateMerge, type MergeAggregateInput, type UndoAggregateMergeInput } from "../services/aggregateMerge";
import {
  acknowledgeVaultPolishCandidate,
  applyVaultAiTitle,
  applyVaultAiOrganization,
  applyVaultAiPolish,
  applyVaultManualTitle,
  applyVaultQueuedAiTitle,
  addVaultTagAlias,
  addVaultManualTags,
  assignVaultDocumentToAggregate,
  autoAssignVaultDocumentToAggregate,
  updateVaultManualOrganization,
  createVaultAggregateFolder,
  createVaultCollection,
  createVaultDocumentRelation,
  createVaultFolder,
  createVaultDocument,
  discardVaultPolishCandidate,
  deleteVaultFolder,
  deleteVaultAggregateFolder,
  deleteVaultCollection,
  deleteVaultDocumentRelation,
  getPendingVaultPolishCandidate,
  getLatestAppliedVaultPolishCandidate,
  getVaultAggregateSnapshot,
  getVaultDocument,
  initializeVault,
  isVaultBodyConflict,
  listFolderFlowViewStates,
  listVaultCollections,
  listVaultDocumentRelations,
  listDocumentRevisions,
  listDocumentOrganizationRevisions,
  listDocumentTitleRevisions,
  listTrashedDocuments,
  listVaultDocuments,
  listVaultFolders,
  listVaultTags,
  listVaultTagMergeRevisions,
  mergeVaultTags,
  moveVaultDocument,
  moveVaultDocuments,
  undoVaultDocumentMove,
  moveVaultAggregateTreeItem,
  moveVaultLibraryTreeItem,
  permanentlyDeleteTrashedVaultDocument,
  prepareVaultAiOrganization,
  reorderVaultAggregateDocuments,
  reorderVaultDocuments,
  reorderVaultFolders,
  reorderVaultCollectionDocuments,
  reapplyVaultPolishCandidate,
  removeVaultTagAlias,
  removeVaultDocumentFromAggregate,
  renameVaultFolder,
  renameVaultAggregateFolder,
  renameVaultCollection,
  renameVaultTag,
  restoreDocumentRevision,
  restoreDocumentOrganizationRevision,
  restoreDocumentTitleRevision,
  restoreTrashedVaultDocument,
  restoreTrashedVaultDocumentsChecked,
  retrashVaultDocumentsChecked,
  saveVaultDocument,
  saveVaultPolishCandidate,
  saveFolderFlowViewState,
  saveVaultDocumentViewState,
  setVaultFolderSortMode,
  setVaultAggregateCapacity,
  setVaultAggregateSortMode,
  setVaultCollectionSortMode,
  trashVaultDocument,
  retainVaultDocument,
  undoVaultCreatedFolder,
  redoVaultCreatedFolder,
  undoVaultDocumentTitle,
  undoVaultFolderRename,
  undoVaultLibraryTreeScopes,
  undoVaultTagMerge
} from "../services/vault";
import { rememberRenamedLibraryForWindow } from "../services/libraryBootstrap";
import {
  broadcastVaultChange,
  currentWindowLabel,
  getWindowLibraryContext,
  listenForLibraryRenames,
  listenForVaultChanges,
  type VaultChangeKind,
  type WindowLibraryContext
} from "../services/windowing";
import type {
  AiOrganizationPreparation,
  AggregateSnapshot,
  DocumentViewState,
  DocumentRelation,
  DocumentRelationType,
  AiOrganizationInput,
  DocumentSaveStatus,
  FolderFlowViewState,
  ManualOrganizationInput,
  OrganizationRevisionEntry,
  PermanentDeleteReceipt,
  ReorderCollectionDocumentsReceipt,
  ReorderFoldersReceipt,
  LibraryTreeItemRef,
  MoveLibraryTreeItemReceipt,
  MoveDocumentsInput,
  UndoDocumentMoveInput,
  CheckedTrashDocumentVersion,
  RevisionEntry,
  SavePolishCandidateInput,
  SavedCollection,
  SavedCollectionSourceKind,
  TitleRevisionEntry,
  ThoughtDocument,
  ThoughtFolder,
  UndoCreatedFolderInput,
  UndoCreatedFolderReceipt,
  RedoCreatedFolderInput,
  UndoDocumentTitleInput,
  UndoFolderRenameInput,
  UndoLibraryTreeScopesInput,
  UndoLibraryTreeScopesReceipt,
  StoredTag,
  TagMergeRevisionEntry,
  VaultInfo
} from "../types";
import { collectDirtyDocumentIds, remapDirtyDocumentId } from "../utils/dirtyDocuments";
import {
  canRefreshFromOrganizationPreparation
} from "../utils/organization";
import { TrailingTaskCoordinator } from "../utils/asyncCoordinator";
import { drainDirtySaves, KeyedTaskCoordinator } from "../utils/saveCoordinator";
import {
  mergeStoredDocumentResult,
  mergeVaultDocumentSnapshots
} from "../utils/windowSync";
import { WINDOW_CONCEALED_EVENT, watchWindowConcealment, windowConcealed } from "../services/windowVisibility";
import { sourceMessage } from "../services/ipc";

const SAVE_DELAY_MS = 350;
/**
 * Restoring from the taskbar can focus, blur and focus a window within a moment.
 * Changes from other windows refresh through their own notices, so one focus
 * refresh covers such a bounce.
 */
export const FOCUS_SYNC_COALESCE_MS = 1000;

type StatusMap = Record<string, DocumentSaveStatus>;

export interface TrashDocumentResult {
  trashed: boolean;
  document: ThoughtDocument | null;
}

interface UseVaultDocumentsOptions {
  enabled: boolean;
  onDocumentIdChanged: (previousId: string, nextId: string) => void;
  recycleBlankOnClose?: boolean;
  initialVaultInfo?: VaultInfo | null;
  initialWindowLibraryContext?: WindowLibraryContext | null;
}

export function useVaultDocuments({
  enabled,
  onDocumentIdChanged,
  initialVaultInfo = null,
  initialWindowLibraryContext = null
}: UseVaultDocumentsOptions) {
  const [documents, setDocuments] = useState<ThoughtDocument[]>([]);
  const [folders, setFolders] = useState<ThoughtFolder[]>([]);
  const [collections, setCollections] = useState<SavedCollection[]>([]);
  const [aggregateSnapshot, setAggregateSnapshot] = useState<AggregateSnapshot | null>(null);
  const [folderFlowViewStates, setFolderFlowViewStates] = useState<FolderFlowViewState[]>([]);
  const [trashedDocuments, setTrashedDocuments] = useState<ThoughtDocument[]>([]);
  const [statuses, setStatuses] = useState<StatusMap>({});
  const [vaultInfo, setVaultInfo] = useState<VaultInfo | null>(null);
  const [windowLibraryContext, setWindowLibraryContext] =
    useState<WindowLibraryContext | null>(null);
  const [loading, setLoading] = useState(enabled);
  const [loadError, setLoadError] = useState<string | null>(null);
  const documentsRef = useRef<ThoughtDocument[]>([]);
  const bodiesRef = useRef(new Map<string, string>());
  const persistedBodiesRef = useRef(new Map<string, string>());
  const dirtyBodyIdsRef = useRef(new Set<string>());
  const dirtyViewStateIdsRef = useRef(new Set<string>());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const viewTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const flowViewStatesRef = useRef(new Map<string, FolderFlowViewState>());
  const flowViewTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dirtyFlowViewFoldersRef = useRef(new Set<string>());
  const createsRef = useRef(new Map<string, Promise<string | null>>());
  const creationRevisionRef = useRef(0);
  const aliasesRef = useRef(new Map<string, string>());
  const syncCoordinatorRef = useRef(new TrailingTaskCoordinator());
  /** Whole-library reads started so far and when the latest one started. */
  const fullReadRef = useRef({ starts: 0, startedAt: -Infinity });
  const treePositionCoordinatorRef = useRef(new TrailingTaskCoordinator());
  const documentSyncCoordinatorRef = useRef(new TrailingTaskCoordinator());
  const pendingDocumentSyncIdsRef = useRef(new Set<string>());
  const syncBlockedRef = useRef(false);
  const pendingFullSyncRef = useRef(false);
  const recoveryRef = useRef<Promise<void> | null>(null);
  const syncFailureAtRef = useRef(0);
  const nextSyncProbeRef = useRef(0);
  const syncEpochRef = useRef(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const blockSync = useCallback((error: unknown) => {
    syncBlockedRef.current = true;
    syncFailureAtRef.current = Date.now();
    setSyncError(String(error));
  }, []);
  const saveCoordinatorRef = useRef(new KeyedTaskCoordinator<boolean>());

  const replaceDocuments = useCallback(
    (update: (current: ThoughtDocument[]) => ThoughtDocument[]) => {
      const next = update(documentsRef.current);
      documentsRef.current = next;
      setDocuments(next);
    },
    []
  );

  const setStatus = useCallback((documentId: string, status: DocumentSaveStatus) => {
    setStatuses((current) => ({ ...current, [documentId]: status }));
  }, []);

  const moveStatus = useCallback((previousId: string, nextId: string, status: DocumentSaveStatus) => {
    setStatuses((current) => {
      const next = { ...current, [nextId]: status };
      delete next[previousId];
      return next;
    });
  }, []);

  const notifyVaultChange = useCallback((documentId: string | null, kind: VaultChangeKind) => {
    window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
    void broadcastVaultChange(documentId, kind).catch((error) => {
      console.warn("文档已保存，但未能立即通知其他窗口", error);
    });
  }, []);

  const applyStoredDocument = useCallback((stored: ThoughtDocument) => {
    const localDocument = documentsRef.current.find((document) => document.id === stored.id);
    const merged = mergeStoredDocumentResult({
      localDocument,
      storedDocument: stored,
      localBody: bodiesRef.current.get(stored.id),
      bodyDirty: dirtyBodyIdsRef.current.has(stored.id),
      viewStateDirty: dirtyViewStateIdsRef.current.has(stored.id)
    });
    bodiesRef.current.set(stored.id, merged.body);
    // The command response is the new authoritative baseline even when the user
    // typed newer text while awaiting it.
    persistedBodiesRef.current.set(stored.id, stored.body);
    if (!merged.keepBodyDirty) dirtyBodyIdsRef.current.delete(stored.id);
    replaceDocuments((current) =>
      current.map((document) => document.id === stored.id ? merged.document : document)
    );
    setStatus(stored.id, merged.keepBodyDirty ? { state: "pending" } : { state: "saved" });
    return merged.document;
  }, [replaceDocuments, setStatus]);

  const applyLibraryIdentity = useCallback((context: WindowLibraryContext) => {
    rememberRenamedLibraryForWindow(currentWindowLabel(), context);
    setWindowLibraryContext((current) => {
      if (
        !current ||
        current.libraryId !== context.libraryId ||
        current.bindingGeneration !== context.bindingGeneration
      ) {
        return current;
      }
      return context;
    });
    setVaultInfo((current) => (
      current?.vaultId === context.libraryId
        ? { ...current, name: context.libraryName }
        : current
    ));
  }, []);

  useEffect(() => {
    syncEpochRef.current++;
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      setLoading(true);
      setLoadError(null);
      setWindowLibraryContext(null);
      try {
        const info = initialVaultInfo ?? await initializeVault();
        const context = initialWindowLibraryContext ?? await getWindowLibraryContext();
        const [storedDocuments, storedTrash, storedFolders, storedCollections, storedFlowViewStates, storedAggregateSnapshot] = await Promise.all([
          listVaultDocuments(),
          listTrashedDocuments(),
          listVaultFolders(),
          listVaultCollections(),
          listFolderFlowViewStates(),
          getVaultAggregateSnapshot()
        ]);
        if (cancelled) return;
        documentsRef.current = storedDocuments;
        bodiesRef.current = new Map(storedDocuments.map((document) => [document.id, document.body]));
        persistedBodiesRef.current = new Map(
          storedDocuments.map((document) => [document.id, document.body])
        );
        dirtyBodyIdsRef.current.clear();
        dirtyViewStateIdsRef.current.clear();
        setDocuments(storedDocuments);
        setTrashedDocuments(storedTrash);
        setFolders(storedFolders);
        setCollections(storedCollections);
        setAggregateSnapshot(storedAggregateSnapshot);
        flowViewStatesRef.current = new Map(
          storedFlowViewStates.map((state) => [state.folderId, state])
        );
        setFolderFlowViewStates(storedFlowViewStates);
        setStatuses(
          Object.fromEntries(
            storedDocuments.map((document) => [document.id, { state: "saved" as const }])
          )
        );
        setVaultInfo(info);
        setWindowLibraryContext(context);
      } catch (error) {
        if (!cancelled) setLoadError(String(error));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      syncEpochRef.current++;
    };
  }, [enabled, initialVaultInfo, initialWindowLibraryContext]);

  const applyVaultSnapshot = useCallback((
    storedDocuments: ThoughtDocument[],
    storedTrash: ThoughtDocument[],
    storedFolders: ThoughtFolder[],
    storedCollections: SavedCollection[],
    storedFlowViewStates: FolderFlowViewState[],
    storedAggregateSnapshot: AggregateSnapshot
  ) => {
    const merge = mergeVaultDocumentSnapshots({
      localDocuments: documentsRef.current,
      storedDocuments,
      localBodies: bodiesRef.current,
      persistedBodies: persistedBodiesRef.current,
      dirtyBodyIds: dirtyBodyIdsRef.current,
      dirtyViewStateIds: dirtyViewStateIdsRef.current
    });
    for (const documentId of merge.matchedDirtyIds) {
      dirtyBodyIdsRef.current.delete(documentId);
      const timer = timersRef.current.get(documentId);
      if (timer) clearTimeout(timer);
      timersRef.current.delete(documentId);
    }
    for (const documentId of merge.removedIds) {
      dirtyViewStateIdsRef.current.delete(documentId);
      const timer = timersRef.current.get(documentId);
      if (timer) clearTimeout(timer);
      timersRef.current.delete(documentId);
      const viewTimer = viewTimersRef.current.get(documentId);
      if (viewTimer) clearTimeout(viewTimer);
      viewTimersRef.current.delete(documentId);
    }

    documentsRef.current = merge.documents;
    bodiesRef.current = merge.bodies;
    persistedBodiesRef.current = merge.persistedBodies;
    setDocuments(merge.documents);
    setTrashedDocuments(storedTrash);
    setFolders(storedFolders);
    setCollections(storedCollections);
    setAggregateSnapshot(storedAggregateSnapshot);
    flowViewStatesRef.current = new Map(
      storedFlowViewStates.map((state) => [state.folderId, state])
    );
    setFolderFlowViewStates(storedFlowViewStates);
    setStatuses((current) => Object.fromEntries(merge.documents.map((document) => {
      if (merge.conflictIds.has(document.id)) {
        return [document.id, {
          state: "conflict" as const,
          message: "正文已在另一个窗口变化；当前窗口文字仍保留，尚未覆盖磁盘版本。"
        }];
      }
      if (document.isDraft) {
        return [document.id, current[document.id] ?? { state: "draft" as const }];
      }
      if (
        dirtyBodyIdsRef.current.has(document.id) ||
        dirtyViewStateIdsRef.current.has(document.id)
      ) {
        return [document.id, current[document.id] ?? { state: "pending" as const }];
      }
      return [document.id, { state: "saved" as const }];
    })));
    setVaultInfo((current) =>
      current ? { ...current, documentCount: storedDocuments.filter((document) => document.draftVisible !== false).length } : current
    );
    return storedDocuments;
  }, []);

  const readAndApplyVaultSnapshot = useCallback(async (isCurrent: () => boolean = () => true) => {
    // A focus/remote refresh can start before create_document commits and finish
    // afterwards. Never interpret that older list as deletion of the new draft:
    // selection and open-document leases depend on it staying in this snapshot.
    for (;;) {
      const creationRevision = creationRevisionRef.current;
      const [storedDocuments, storedTrash, storedFolders, storedCollections, storedFlowViewStates, storedAggregateSnapshot] = await Promise.all([
        listVaultDocuments(),
        listTrashedDocuments(),
        listVaultFolders(),
        listVaultCollections(),
        listFolderFlowViewStates(),
        getVaultAggregateSnapshot()
      ]);
      if (!isCurrent()) return storedDocuments;
      if (creationRevision !== creationRevisionRef.current) continue;
      return applyVaultSnapshot(
        storedDocuments,
        storedTrash,
        storedFolders,
        storedCollections,
        storedFlowViewStates,
        storedAggregateSnapshot
      );
    }
  }, [applyVaultSnapshot]);

  const reloadDocuments = useCallback(async () => readAndApplyVaultSnapshot(), [readAndApplyVaultSnapshot]);

  const hideFromPublicList = useCallback((id: string) => {
    // Any whole-library read that started before the privacy commit must retry.
    creationRevisionRef.current++;
    for (const timers of [timersRef.current, viewTimersRef.current]) {
      clearTimeout(timers.get(id));
      timers.delete(id);
    }
    dirtyBodyIdsRef.current.delete(id);
    dirtyViewStateIdsRef.current.delete(id);
    bodiesRef.current.delete(id);
    persistedBodiesRef.current.delete(id);
    pendingDocumentSyncIdsRef.current.delete(id);
    replaceDocuments(all => all.filter(doc => doc.id !== id));
  }, [replaceDocuments]);

  const syncFromVault = useCallback(async () => {
    if (syncBlockedRef.current) { pendingFullSyncRef.current = true; return; }
    await syncCoordinatorRef.current.request(async () => {
      if (syncBlockedRef.current) { pendingFullSyncRef.current = true; return; }
      fullReadRef.current = { starts: fullReadRef.current.starts + 1, startedAt: Date.now() };
      try {
        await readAndApplyVaultSnapshot();
      } catch (error) {
        blockSync(error);
        console.warn("无法同步其他 ThoughtRail 窗口的变化", error);
      }
    });
  }, [blockSync, readAndApplyVaultSnapshot]);

  /** A mark for {@link syncFromVaultSince}: the number of whole-library reads started so far. */
  const fullSyncMark = useCallback(() => fullReadRef.current.starts, []);
  /**
   * Makes sure a whole-library read that started after `mark` has been applied, reusing one
   * that is already under way. A restored window thus refreshes once, whichever of its
   * listeners asks first.
   */
  const syncFromVaultSince = useCallback(async (mark: number) => {
    if (fullReadRef.current.starts > mark) return syncCoordinatorRef.current.settled();
    return syncFromVault();
  }, [syncFromVault]);

  // Creating at the front also changes sibling positions. Refresh only positions
  // using the existing coordinator class. Keep its task separate from full sync:
  // a position-only trailing run must never consume a remote body refresh.
  // A delayed read must not replace a body or
  // remove a newer creation which was absent when that read started.
  const refreshTreePositions = useCallback(async () => {
    await treePositionCoordinatorRef.current.request(async () => {
      try {
        const [storedDocuments, storedFolders] = await Promise.all([listVaultDocuments(), listVaultFolders()]);
        const positions = new Map(storedDocuments.map(document => [document.id, document]));
        replaceDocuments(current => current.map(document => {
          const stored = positions.get(document.id);
          return stored && stored.folderId === document.folderId
            ? { ...document, sequence: stored.sequence, treeRank: stored.treeRank } : document;
        }));
        setFolders(current => {
          const merged = new Map(current.map(folder => [folder.id, folder]));
          for (const folder of storedFolders) merged.set(folder.id, folder);
          return [...merged.values()];
        });
      } catch (error) { console.warn("新建已保存，但资料树位置刷新失败", error); }
    });
  }, [replaceDocuments]);

  const applyRemoteDocument = useCallback((stored: ThoughtDocument) => {
    const localDocuments = documentsRef.current.filter((document) => document.id === stored.id);
    const merge = mergeVaultDocumentSnapshots({
      localDocuments,
      storedDocuments: [stored],
      localBodies: bodiesRef.current,
      persistedBodies: persistedBodiesRef.current,
      dirtyBodyIds: dirtyBodyIdsRef.current,
      dirtyViewStateIds: dirtyViewStateIdsRef.current
    });
    const merged = merge.documents.find((document) => document.id === stored.id);
    if (!merged) return;
    recordDocumentSync(stored, merge.conflictIds.has(stored.id) ? "sync_conflict" : dirtyBodyIdsRef.current.has(stored.id) && !merge.matchedDirtyIds.has(stored.id) ? "sync_preserved_dirty" : "sync_applied");
    if (merge.matchedDirtyIds.has(stored.id)) {
      dirtyBodyIdsRef.current.delete(stored.id);
      const timer = timersRef.current.get(stored.id);
      if (timer) clearTimeout(timer);
      timersRef.current.delete(stored.id);
    }
    const mergedBody = merge.bodies.get(stored.id);
    if (mergedBody !== undefined) bodiesRef.current.set(stored.id, mergedBody);
    persistedBodiesRef.current = merge.persistedBodies;
    replaceDocuments((current) => current.some((document) => document.id === stored.id)
      ? current.map((document) => document.id === stored.id ? merged : document)
      : [...current, merged]);
    setStatus(stored.id, merge.conflictIds.has(stored.id)
      ? { state: "conflict", message: "正文已在另一个窗口变化；当前窗口文字仍保留，尚未覆盖磁盘版本。" }
      : dirtyBodyIdsRef.current.has(stored.id) || dirtyViewStateIdsRef.current.has(stored.id)
        ? { state: "pending" }
        : { state: "saved" });
    setVaultInfo((current) => current ? {
      ...current,
      documentCount: documentsRef.current.filter((document) => document.draftVisible !== false).length
    } : current);
  }, [replaceDocuments, setStatus]);

  const syncChangedDocument = useCallback((documentId: string) => {
    pendingDocumentSyncIdsRef.current.add(documentId);
    if (syncBlockedRef.current) return Promise.resolve();
    return documentSyncCoordinatorRef.current.request(async () => {
      if (syncBlockedRef.current) return;
      const documentIds = [...pendingDocumentSyncIdsRef.current];
      pendingDocumentSyncIdsRef.current.clear();
      try {
        const revision = creationRevisionRef.current;
        const storedDocuments = await Promise.all(documentIds.map((id) => getVaultDocument(id)));
        if (revision !== creationRevisionRef.current) { await syncFromVault(); return; }
        for (const stored of storedDocuments) applyRemoteDocument(stored);
      } catch (error) {
        // Missing/deleted documents require a scope refresh. Storage failures do not:
        // preserve local text and stop this request from amplifying into six new reads.
        if (/文档不存在|文档不在当前列表/.test(sourceMessage(error))) await syncFromVault();
        else {
          for (const id of documentIds) pendingDocumentSyncIdsRef.current.add(id);
          blockSync(error);
        }
      }
    });
  }, [applyRemoteDocument, blockSync, syncFromVault]);

  const recoverSync = useCallback((manual: boolean) => {
    if (recoveryRef.current) return recoveryRef.current;
    const epoch = syncEpochRef.current;
    const isCurrent = () => epoch === syncEpochRef.current;
    syncBlockedRef.current = true;
    const retry = (async () => {
      try {
        const probe = await probeVaultSync(syncFailureAtRef.current, manual);
        if (!isCurrent()) return;
        nextSyncProbeRef.current = probe.nextCheckMs;
        if (!probe.ready) {
          if (probe.reason) setSyncError(probe.reason);
          return;
        }
        // One successful probe admits this window's catch-up. Keep notifications
        // received during the snapshot for a trailing read; dirty bodies use the existing merge.
        pendingDocumentSyncIdsRef.current.clear();
        pendingFullSyncRef.current = false;
        await readAndApplyVaultSnapshot(isCurrent);
        if (!isCurrent()) return;
        syncBlockedRef.current = false;
        setSyncError(null);
        if (pendingFullSyncRef.current) {
          pendingFullSyncRef.current = false;
          await syncFromVault();
        } else {
          const ids = [...pendingDocumentSyncIdsRef.current];
          await Promise.all(ids.map(syncChangedDocument));
        }
      } catch (error) {
        if (isCurrent()) {
          blockSync(error);
          nextSyncProbeRef.current = Date.now() + 60_000;
        }
      }
    })();
    const tracked = retry.finally(() => { if (recoveryRef.current === tracked) recoveryRef.current = null; });
    recoveryRef.current = tracked;
    return tracked;
  }, [blockSync, readAndApplyVaultSnapshot, syncChangedDocument, syncFromVault]);
  const retrySync = useCallback(() => recoverSync(true), [recoverSync]);

  useEffect(() => {
    if (!enabled || !windowLibraryContext || !syncError || !isRecoverableSyncError(syncError)) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        void recoverSync(false).finally(() => {
          if (!cancelled && syncBlockedRef.current) schedule();
        });
      }, Math.max(30_000, nextSyncProbeRef.current - Date.now()));
    };
    schedule();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [enabled, recoverSync, syncError, windowLibraryContext]);

  const scheduleSave = useCallback(
    (documentId: string, persist: (id: string) => Promise<boolean>) => {
      const previousTimer = timersRef.current.get(documentId);
      if (previousTimer) clearTimeout(previousTimer);
      setStatus(documentId, { state: "pending" });
      const timer = setTimeout(() => {
        timersRef.current.delete(documentId);
        void persist(documentId);
      }, SAVE_DELAY_MS);
      timersRef.current.set(documentId, timer);
    },
    [setStatus]
  );

  const persistDocument = useCallback(
    async (inputId: string, forceFirstSave = false) => {
      const documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (documentId.startsWith("draft-")) return true;
      return saveCoordinatorRef.current.run(documentId, () =>
        drainDirtySaves(
          () => dirtyBodyIdsRef.current.has(documentId),
          async () => {
            const body = bodiesRef.current.get(documentId);
            if (body === undefined) {
              dirtyBodyIdsRef.current.delete(documentId);
              return true;
            }
            const expectedBody = persistedBodiesRef.current.get(documentId);
            if (expectedBody === undefined) {
              setStatus(documentId, {
                state: "error",
                message: "缺少可靠保存基线；当前窗口文字仍保留，请重新打开文档后再试。"
              });
              return false;
            }
            setStatus(documentId, { state: "saving" });
            try {
              const overwriting = forceFirstSave;
              const receipt = overwriting
                ? await saveVaultDocument(documentId, body, expectedBody, true)
                : await saveVaultDocument(documentId, body, expectedBody);
              // Only the version explicitly chosen by the user may overwrite a
              // conflict. Later input drains through the normal checked save.
              forceFirstSave = false;
              persistedBodiesRef.current.set(documentId, body);
              replaceDocuments((current) =>
                current.map((document) =>
                  document.id === documentId
                    ? { ...document, updatedAt: receipt.updatedAt,
                      displayModifiedAt: bodiesRef.current.get(documentId) === body ? undefined : document.displayModifiedAt,
                      updatedLabel: documentModifiedLabel(bodiesRef.current.get(documentId) === body ? receipt.updatedAt : document.displayModifiedAt ?? receipt.updatedAt) }
                    : document
                )
              );
              if (bodiesRef.current.get(documentId) === body) {
                dirtyBodyIdsRef.current.delete(documentId);
                setStatus(documentId, { state: "saved" });
              } else {
                setStatus(documentId, { state: "pending" });
              }
              if (body !== expectedBody || overwriting || receipt.visibilityChanged) notifyVaultChange(documentId, "body");
              if (receipt.visibilityChanged) void syncFromVault();
            } catch (error) {
              const message = String(error).replace(/^BODY_CONFLICT:/, "");
              setStatus(documentId, {
                state: isVaultBodyConflict(error) ? "conflict" : "error",
                message
              });
              return false;
            }
            return true;
          }
        )
      );
    },
    [notifyVaultChange, replaceDocuments, setStatus, syncFromVault]
  );

  const persistViewState = useCallback(
    async (inputId: string) => {
      const documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (!dirtyViewStateIdsRef.current.has(documentId)) return true;
      if (documentId.startsWith("draft-")) return true;
      const document = documentsRef.current.find((item) => item.id === documentId);
      if (!document) {
        dirtyViewStateIdsRef.current.delete(documentId);
        return true;
      }
      const pending = document.viewState;
      try {
        const persisted = await saveVaultDocumentViewState(documentId, pending);
        replaceDocuments((current) =>
          current.map((item) =>
            item.id === documentId &&
            item.viewState.anchor === pending.anchor &&
            item.viewState.head === pending.head &&
            item.viewState.scrollTop === pending.scrollTop
              ? { ...item, viewState: persisted }
              : item
          )
        );
        const latest = documentsRef.current.find((item) => item.id === documentId)?.viewState;
        if (
          latest?.anchor === pending.anchor &&
          latest.head === pending.head &&
          latest.scrollTop === pending.scrollTop
        ) {
          dirtyViewStateIdsRef.current.delete(documentId);
        }
        return true;
      } catch (error) {
        console.warn("无法保存编辑位置", error);
        return false;
      }
    },
    [replaceDocuments]
  );

  const scheduleViewStateSave = useCallback(
    (documentId: string) => {
      const previousTimer = viewTimersRef.current.get(documentId);
      if (previousTimer) clearTimeout(previousTimer);
      const timer = setTimeout(() => {
        viewTimersRef.current.delete(documentId);
        void persistViewState(documentId);
      }, SAVE_DELAY_MS);
      viewTimersRef.current.set(documentId, timer);
    },
    [persistViewState]
  );

  const persistFolderFlowViewState = useCallback(async (folderId: string) => {
    const pending = flowViewStatesRef.current.get(folderId);
    if (!pending) return true;
    try {
      const persisted = await saveFolderFlowViewState(
        pending.folderId,
        pending.documentId,
        pending.anchorOffset
      );
      const latest = flowViewStatesRef.current.get(folderId);
      if (
        latest?.documentId === pending.documentId &&
        latest.anchorOffset === pending.anchorOffset
      ) {
        flowViewStatesRef.current.set(folderId, persisted);
        dirtyFlowViewFoldersRef.current.delete(folderId);
        setFolderFlowViewStates((current) => [
          ...current.filter((state) => state.folderId !== folderId),
          persisted
        ]);
      }
      return true;
    } catch (error) {
      console.warn("无法保存一图流位置", error);
      return false;
    }
  }, []);

  const updateFolderFlowViewState = useCallback(
    (folderId: string, documentId: string, anchorOffset: number) => {
      const next: FolderFlowViewState = {
        folderId,
        documentId,
        anchorOffset,
        updatedAt: Date.now()
      };
      flowViewStatesRef.current.set(folderId, next);
      dirtyFlowViewFoldersRef.current.add(folderId);
      const previousTimer = flowViewTimersRef.current.get(folderId);
      if (previousTimer) clearTimeout(previousTimer);
      const timer = setTimeout(() => {
        flowViewTimersRef.current.delete(folderId);
        void persistFolderFlowViewState(folderId);
      }, SAVE_DELAY_MS);
      flowViewTimersRef.current.set(folderId, timer);
    },
    [persistFolderFlowViewState]
  );

  const flushFolderFlowViewStates = useCallback(async () => {
    const folderIds = [...dirtyFlowViewFoldersRef.current];
    for (const folderId of folderIds) {
      const timer = flowViewTimersRef.current.get(folderId);
      if (timer) clearTimeout(timer);
      flowViewTimersRef.current.delete(folderId);
    }
    const results = await Promise.all(folderIds.map(persistFolderFlowViewState));
    return results.every(Boolean);
  }, [persistFolderFlowViewState]);

  const updateViewState = useCallback(
    (
      inputId: string,
      patch: Partial<Pick<DocumentViewState, "anchor" | "head" | "scrollTop">>
    ) => {
      const documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (!documentId.startsWith("draft-")) dirtyViewStateIdsRef.current.add(documentId);
      replaceDocuments((current) =>
        current.map((document) => {
          if (document.id !== documentId && document.id !== inputId) return document;
          return {
            ...document,
            viewState: {
              ...document.viewState,
              ...patch,
              documentId,
              updatedAt: Date.now()
            }
          };
        })
      );
      if (!documentId.startsWith("draft-")) scheduleViewStateSave(documentId);
    },
    [replaceDocuments, scheduleViewStateSave]
  );

  const createFromDraft = useCallback(
    (draftId: string): Promise<string | null> => {
      const existing = createsRef.current.get(draftId);
      if (existing) return existing;

      const creation = (async () => {
        const initialBody = bodiesRef.current.get(draftId) ?? "";
        if (!initialBody.trim()) return null;
        setStatus(draftId, { state: "saving" });
        try {
          const stored = await createVaultDocument(initialBody);
          creationRevisionRef.current++;
          const latestBody = bodiesRef.current.get(draftId) ?? initialBody;
          const draftViewState = documentsRef.current.find(
            (document) => document.id === draftId
          )?.viewState;
          aliasesRef.current.set(draftId, stored.id);
          remapDirtyDocumentId(dirtyBodyIdsRef.current, draftId, stored.id);
          remapDirtyDocumentId(dirtyViewStateIdsRef.current, draftId, stored.id);
          bodiesRef.current.delete(draftId);
          bodiesRef.current.set(stored.id, latestBody);
          persistedBodiesRef.current.set(stored.id, stored.body);
          replaceDocuments((current) =>
            current.map((document) =>
              document.id === draftId
                ? {
                    ...stored,
                    body: latestBody,
                    isDraft: false,
                    viewState: draftViewState
                      ? { ...draftViewState, documentId: stored.id }
                      : stored.viewState
                  }
                : document
            )
          );
          onDocumentIdChanged(draftId, stored.id);
          const alreadySaved = latestBody === stored.body;
          if (alreadySaved) dirtyBodyIdsRef.current.delete(stored.id);
          else dirtyBodyIdsRef.current.add(stored.id);
          moveStatus(draftId, stored.id, { state: alreadySaved ? "saved" : "pending" });
          if (!alreadySaved) await persistDocument(stored.id);
          if (draftViewState) {
            dirtyViewStateIdsRef.current.add(stored.id);
            await persistViewState(stored.id);
          }
          notifyVaultChange(stored.id, "library");
          return stored.id;
        } catch (error) {
          setStatus(draftId, { state: "error", message: String(error) });
          return null;
        } finally {
          createsRef.current.delete(draftId);
        }
      })();
      createsRef.current.set(draftId, creation);
      return creation;
    },
    [
      moveStatus,
      notifyVaultChange,
      onDocumentIdChanged,
      persistDocument,
      persistViewState,
      replaceDocuments,
      setStatus
    ]
  );

  const createDraft = useCallback((folderId = "inbox"): Promise<string> => {
    const requestId = `new-${crypto.randomUUID()}`;
    const creation = (async () => {
      try {
        // Publish the draft only after its UUID and stable library-local number
        // have committed together. No provisional title is derived from typing.
        const stored = await createVaultDocument("", folderId);
        creationRevisionRef.current++;
        bodiesRef.current.set(stored.id, stored.body);
        persistedBodiesRef.current.set(stored.id, stored.body);
        replaceDocuments((current) => [
          stored, ...current.filter((document) => document.id !== stored.id)
        ]);
        setStatus(stored.id, { state: "saved" });
        notifyVaultChange(stored.id, "library");
        void refreshTreePositions();
        void getVaultAggregateSnapshot().then(setAggregateSnapshot).catch((error) => {
          console.warn("无法刷新新文档的总集归属", error);
        });
        return stored.id;
      } finally {
        createsRef.current.delete(requestId);
      }
    })();
    createsRef.current.set(requestId, creation);
    return creation;
  }, [notifyVaultChange, refreshTreePositions, replaceDocuments, setStatus]);

  const updateBody = useCallback(
    (documentId: string, body: string) => {
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      bodiesRef.current.set(resolvedId, body);
      dirtyBodyIdsRef.current.add(resolvedId);
      const inputAt = Date.now();
      replaceDocuments((current) =>
        current.map((document) =>
          document.id === resolvedId || document.id === documentId
            ? { ...document, body, proposedTitle: body === document.body ? document.proposedTitle : null, draftVisible: true, displayModifiedAt: inputAt, updatedLabel: documentModifiedLabel(inputAt) }
            : document
        )
      );
      if (resolvedId.startsWith("draft-")) {
        if (body.trim()) void createFromDraft(resolvedId);
        else setStatus(resolvedId, { state: "draft" });
      } else {
        scheduleSave(resolvedId, persistDocument);
      }
    },
    [createFromDraft, persistDocument, replaceDocuments, scheduleSave, setStatus]
  );

  const flushDocument = useCallback(
    async (inputId: string | null) => {
      if (!inputId) return true;
      let documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (documentId.startsWith("draft-")) {
        if (!(bodiesRef.current.get(documentId) ?? "").trim()) return true;
        const createdId = await createFromDraft(documentId);
        if (!createdId) return false;
        documentId = createdId;
      }
      if (documentId.startsWith("draft-")) return false;
      const timer = timersRef.current.get(documentId);
      if (timer) {
        clearTimeout(timer);
        timersRef.current.delete(documentId);
      }
      const viewTimer = viewTimersRef.current.get(documentId);
      if (viewTimer) {
        clearTimeout(viewTimer);
        viewTimersRef.current.delete(documentId);
      }
      let bodySaved = await persistDocument(documentId);
      // A joined conflict-resolution read may finish with newer local input.
      // Closing must also drain that input before reporting a successful flush.
      while (bodySaved && dirtyBodyIdsRef.current.has(documentId)) {
        bodySaved = await persistDocument(documentId);
      }
      await persistViewState(documentId);
      return bodySaved;
    },
    [createFromDraft, persistDocument, persistViewState]
  );

  const flushAll = useCallback(async () => {
    try {
      await Promise.all(createsRef.current.values());
    } catch {
      return false;
    }
    const ids = collectDirtyDocumentIds(
      documentsRef.current.map((document) => document.id),
      dirtyBodyIdsRef.current,
      dirtyViewStateIdsRef.current
    );
    const results = await Promise.all(ids.map((id) => flushDocument(id)));
    const flowViewsSaved = await flushFolderFlowViewStates();
    return results.every(Boolean) && flowViewsSaved;
  }, [flushDocument, flushFolderFlowViewStates]);

  const resolveBodyConflict = useCallback(
    async (inputId: string, resolution: "reload" | "overwrite") => {
      const documentId = aliasesRef.current.get(inputId) ?? inputId;
      const timer = timersRef.current.get(documentId);
      if (timer) clearTimeout(timer);
      timersRef.current.delete(documentId);
      const selectedBody = bodiesRef.current.get(documentId);
      if (selectedBody === undefined) return false;
      // Wait for any existing save, then use the same coordinator so autosave,
      // close and library switching cannot race an explicit conflict choice.
      await saveCoordinatorRef.current.run(documentId, async () => true);
      const localInputChanged = () => {
        if (bodiesRef.current.get(documentId) === selectedBody) return false;
        dirtyBodyIdsRef.current.add(documentId);
        setStatus(documentId, {
          state: "conflict",
          message: "处理冲突期间又输入了新正文；文字仍保留，请重新选择采用哪一版。"
        });
        return true;
      };
      if (localInputChanged()) return false;
      if (resolution === "overwrite") {
        dirtyBodyIdsRef.current.add(documentId);
        return persistDocument(documentId, true);
      }

      return saveCoordinatorRef.current.run(documentId, async () => {
        try {
          distrustPassages(documentId);
          const stored = (await listVaultDocuments()).find(
            (document) => document.id === documentId
          );
          if (localInputChanged()) return false;
          dirtyBodyIdsRef.current.delete(documentId);
          if (stored) {
            bodiesRef.current.set(documentId, stored.body);
            persistedBodiesRef.current.set(documentId, stored.body);
            replaceDocuments((current) =>
              current.map((document) =>
                document.id === documentId
                  ? {
                      ...stored,
                      viewState: dirtyViewStateIdsRef.current.has(documentId)
                        ? document.viewState
                        : stored.viewState
                    }
                  : document
              )
            );
            setStatus(documentId, { state: "saved" });
          } else {
            bodiesRef.current.delete(documentId);
            persistedBodiesRef.current.delete(documentId);
            dirtyViewStateIdsRef.current.delete(documentId);
            replaceDocuments((current) =>
              current.filter((document) => document.id !== documentId)
            );
            setStatuses((current) => {
              const next = { ...current };
              delete next[documentId];
              return next;
            });
          }
          await syncFromVault();
          return true;
        } catch (error) {
          dirtyBodyIdsRef.current.add(documentId);
          setStatus(documentId, { state: "conflict", message: String(error) });
          return false;
        }
      });
    },
    [persistDocument, replaceDocuments, setStatus, syncFromVault]
  );

  const retainDocument = useCallback(async (id: string) => {
    if (!(await flushDocument(id))) throw new Error("正文尚未安全保存，文档没有退出临时资格。");
    const retained = await retainVaultDocument(aliasesRef.current.get(id) ?? id);
    applyStoredDocument(retained);
    notifyVaultChange(retained.id, "library");
    await syncFromVault();
  }, [flushDocument, applyStoredDocument, notifyVaultChange, syncFromVault]);

  const trashDocument = useCallback(
    async (inputId: string): Promise<TrashDocumentResult> => {
      let documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (documentId.startsWith("draft-") && !(bodiesRef.current.get(documentId) ?? "").trim()) {
        replaceDocuments((current) => current.filter((document) => document.id !== documentId));
        bodiesRef.current.delete(documentId);
        persistedBodiesRef.current.delete(documentId);
        dirtyBodyIdsRef.current.delete(documentId);
        dirtyViewStateIdsRef.current.delete(documentId);
        setStatuses((current) => {
          const next = { ...current };
          delete next[documentId];
          return next;
        });
        return { trashed: true, document: null };
      }
      const saved = await flushDocument(documentId);
      if (!saved) return { trashed: false, document: null };
      documentId = aliasesRef.current.get(documentId) ?? documentId;
      try {
        const trashed = await trashVaultDocument(documentId);
        const timer = timersRef.current.get(documentId);
        if (timer) clearTimeout(timer);
        timersRef.current.delete(documentId);
        const viewTimer = viewTimersRef.current.get(documentId);
        if (viewTimer) clearTimeout(viewTimer);
        viewTimersRef.current.delete(documentId);
        bodiesRef.current.delete(documentId);
        persistedBodiesRef.current.delete(documentId);
        dirtyBodyIdsRef.current.delete(documentId);
        dirtyViewStateIdsRef.current.delete(documentId);
        replaceDocuments((current) => current.filter((document) => document.id !== documentId));
        setTrashedDocuments((current) => [
          trashed,
          ...current.filter((document) => document.id !== documentId)
        ]);
        setStatuses((current) => {
          const next = { ...current };
          delete next[documentId];
          return next;
        });
        notifyVaultChange(documentId, "trash");
        await syncFromVault();
        return { trashed: true, document: trashed };
      } catch (error) {
        setStatus(documentId, { state: "error", message: String(error) });
        return { trashed: false, document: null };
      }
    },
    [flushDocument, notifyVaultChange, replaceDocuments, setStatus, syncFromVault]
  );

  const restoreTrashedDocument = useCallback(
    async (documentId: string) => {
      if (!(await flushAll())) {
        throw new Error("仍有正文未能安全保存，回收站恢复没有执行。");
      }
      const restored = await restoreTrashedVaultDocument(documentId);
      await reloadDocuments();
      setStatus(restored.id, { state: "saved" });
      notifyVaultChange(restored.id, "restore");
      return restored;
    },
    [flushAll, notifyVaultChange, reloadDocuments, setStatus]
  );

  const restoreTrashedDocumentsChecked = useCallback(
    async (versions: CheckedTrashDocumentVersion[]) => {
      if (!(await flushAll())) {
        throw new Error("仍有正文未能安全保存，回收撤销没有执行。");
      }
      const restored = await restoreTrashedVaultDocumentsChecked(versions);
      await reloadDocuments();
      for (const document of restored) {
        setStatus(document.id, { state: "saved" });
        notifyVaultChange(document.id, "restore");
      }
      return restored;
    },
    [flushAll, notifyVaultChange, reloadDocuments, setStatus]
  );

  const retrashDocumentsChecked = useCallback(
    async (versions: CheckedTrashDocumentVersion[]) => {
      if (!(await flushAll())) {
        throw new Error("仍有正文未能安全保存，回收重做没有执行。");
      }
      const trashed = await retrashVaultDocumentsChecked(versions);
      notifyVaultChange(null, "library");
      await reloadDocuments();
      return trashed;
    },
    [flushAll, notifyVaultChange, reloadDocuments]
  );

  const permanentlyDeleteTrashedDocument = useCallback(
    async (documentId: string): Promise<PermanentDeleteReceipt> => {
      const receipt = await permanentlyDeleteTrashedVaultDocument(documentId);
      setTrashedDocuments((current) =>
        current.filter((document) => document.id !== documentId)
      );
      notifyVaultChange(documentId, "delete");
      try { await syncFromVault(); }
      catch (error) {
        return { ...receipt, assetCleanupWarning: [receipt.assetCleanupWarning,
          `文档已经删除，但刷新失败：${String(error)}`].filter(Boolean).join("；") };
      }
      return receipt;
    },
    [notifyVaultChange, syncFromVault]
  );

  const loadRevisions = useCallback(
    async (documentId: string): Promise<RevisionEntry[]> => {
      if (documentId.startsWith("draft-")) return [];
      const saved = await flushDocument(documentId);
      if (!saved) return [];
      return listDocumentRevisions(aliasesRef.current.get(documentId) ?? documentId);
    },
    [flushDocument]
  );

  const restoreRevision = useCallback(
    async (documentId: string, revisionId: string, expectedBody: string) => {
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const saved = await flushDocument(resolvedId);
      if (!saved) return null;
      const restored = await restoreDocumentRevision(resolvedId, revisionId, expectedBody);
      const merged = applyStoredDocument(restored);
      notifyVaultChange(restored.id, "body");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const loadTitleRevisions = useCallback(
    async (documentId: string): Promise<TitleRevisionEntry[]> => {
      if (documentId.startsWith("draft-")) return [];
      const saved = await flushDocument(documentId);
      if (!saved) return [];
      return listDocumentTitleRevisions(aliasesRef.current.get(documentId) ?? documentId);
    },
    [flushDocument]
  );

  const restoreTitleRevision = useCallback(
    async (documentId: string, revisionId: string) => {
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const saved = await flushDocument(resolvedId);
      if (!saved) return null;
      try {
        const restored = await restoreDocumentTitleRevision(resolvedId, revisionId);
        const merged = applyStoredDocument(restored);
        notifyVaultChange(restored.id, "title");
        return merged;
      } catch (error) {
        setStatus(resolvedId, { state: "error", message: String(error) });
        return null;
      }
    },
    [applyStoredDocument, flushDocument, notifyVaultChange, setStatus]
  );

  const applyAiTitle = useCallback(
    async (documentId: string, title: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const updated = await applyVaultAiTitle(resolvedId, title);
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "title");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const applyQueuedAiTitle = useCallback(
    async (jobId: string, documentId: string, title: string, force = false) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const updated = await applyVaultQueuedAiTitle(jobId, title, force);
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "title");
      notifyVaultChange(null, "aiQueue");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const applyManualTitle = useCallback(
    async (documentId: string, title: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const updated = await applyVaultManualTitle(resolvedId, title);
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "title");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const updateManualOrganization = useCallback(
    async (input: ManualOrganizationInput, base: ManualOrganizationInput) => {
      const saved = await flushDocument(input.documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(input.documentId) ?? input.documentId;
      const updated = await updateVaultManualOrganization({ ...input, documentId: resolvedId }, { ...base, documentId: resolvedId });
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "organization");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const addManualTags = useCallback(
    async (documentId: string, tags: string[]) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const updated = await addVaultManualTags(resolvedId, tags);
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "organization");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const prepareAiOrganization = useCallback(
    async (documentId: string): Promise<AiOrganizationPreparation | null> => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const preparation = await prepareVaultAiOrganization(resolvedId);
      const stored = preparation.document;
      if (canRefreshFromOrganizationPreparation(
        dirtyBodyIdsRef.current.has(stored.id) || dirtyViewStateIdsRef.current.has(stored.id),
        bodiesRef.current.get(stored.id),
        stored.body
      )) {
        bodiesRef.current.set(stored.id, stored.body);
        persistedBodiesRef.current.set(stored.id, stored.body);
        replaceDocuments((current) =>
          current.map((document) => (document.id === stored.id ? stored : document))
        );
      }
      return preparation;
    },
    [flushDocument, replaceDocuments]
  );

  const applyAiOrganization = useCallback(
    async (input: AiOrganizationInput) => {
      const saved = await flushDocument(input.documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(input.documentId) ?? input.documentId;
      const updated = await applyVaultAiOrganization({ ...input, documentId: resolvedId });
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "organization");
      if (input.aiJobId) notifyVaultChange(null, "aiQueue");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const loadOrganizationRevisions = useCallback(
    async (documentId: string): Promise<OrganizationRevisionEntry[]> => {
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      return listDocumentOrganizationRevisions(resolvedId);
    },
    []
  );

  const restoreOrganizationRevision = useCallback(
    async (documentId: string, revisionId: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const restored = await restoreDocumentOrganizationRevision(resolvedId, revisionId);
      const merged = applyStoredDocument(restored);
      notifyVaultChange(restored.id, "organization");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const loadTags = useCallback(async (): Promise<StoredTag[]> => listVaultTags(), []);

  const loadTagMergeRevisions = useCallback(
    async (): Promise<TagMergeRevisionEntry[]> => listVaultTagMergeRevisions(),
    []
  );

  const renameTag = useCallback(
    async (tagId: string, name: string) => {
      if (!(await flushAll())) return null;
      const result = await renameVaultTag(tagId, name);
      await reloadDocuments();
      notifyVaultChange(null, "library");
      return result;
    },
    [flushAll, notifyVaultChange, reloadDocuments]
  );

  const addTagAlias = useCallback(
    async (tagId: string, alias: string) => {
      if (!(await flushAll())) return null;
      const result = await addVaultTagAlias(tagId, alias);
      notifyVaultChange(null, "library");
      return result;
    },
    [flushAll, notifyVaultChange]
  );

  const removeTagAlias = useCallback(
    async (tagId: string, alias: string) => {
      if (!(await flushAll())) return null;
      const result = await removeVaultTagAlias(tagId, alias);
      notifyVaultChange(null, "library");
      return result;
    },
    [flushAll, notifyVaultChange]
  );

  const mergeTags = useCallback(
    async (sourceTagId: string, targetTagId: string) => {
      if (!(await flushAll())) return null;
      const result = await mergeVaultTags(sourceTagId, targetTagId);
      await reloadDocuments();
      notifyVaultChange(null, "library");
      return result;
    },
    [flushAll, notifyVaultChange, reloadDocuments]
  );

  const undoTagMerge = useCallback(
    async (revisionId: string) => {
      if (!(await flushAll())) return null;
      const result = await undoVaultTagMerge(revisionId);
      await reloadDocuments();
      notifyVaultChange(null, "library");
      return result;
    },
    [flushAll, notifyVaultChange, reloadDocuments]
  );

  const savePolishCandidate = useCallback(
    async (input: SavePolishCandidateInput) => {
      const saved = await flushDocument(input.documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(input.documentId) ?? input.documentId;
      return saveVaultPolishCandidate({ ...input, documentId: resolvedId });
    },
    [flushDocument]
  );

  const loadPendingPolishCandidate = useCallback(async (documentId: string) => {
    const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
    return getPendingVaultPolishCandidate(resolvedId);
  }, []);

  const loadLatestAppliedPolishCandidate = useCallback(async (documentId: string) => {
    const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
    return getLatestAppliedVaultPolishCandidate(resolvedId);
  }, []);

  const discardPolishCandidate = useCallback(async (candidateId: string) => {
    return discardVaultPolishCandidate(candidateId);
  }, []);

  const acknowledgePolishCandidate = useCallback(
    async (
      documentId: string,
      candidateId: string,
      aiJobId: string | null = null
    ) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const updated = await acknowledgeVaultPolishCandidate(
        resolvedId,
        candidateId,
        aiJobId
      );
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "body");
      if (aiJobId) notifyVaultChange(null, "aiQueue");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const applyAiPolish = useCallback(
    async (
      documentId: string,
      expectedBody: string,
      newBody: string,
      candidateId: string | null,
      aiJobId: string | null = null
    ) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const updated = await applyVaultAiPolish(
        resolvedId,
        expectedBody,
        newBody,
        candidateId,
        aiJobId
      );
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "body");
      if (aiJobId) notifyVaultChange(null, "aiQueue");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const reapplyPolishCandidate = useCallback(
    async (documentId: string, candidateId: string, newBody: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const updated = await reapplyVaultPolishCandidate(candidateId, newBody);
      const merged = applyStoredDocument(updated);
      notifyVaultChange(updated.id, "body");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const createFolder = useCallback(async (name: string, parentId: string | null) => {
    const folder = await createVaultFolder(name, parentId);
    setFolders((current) => [...current, folder]);
    notifyVaultChange(null, "library");
    void refreshTreePositions();
    return folder;
  }, [notifyVaultChange, refreshTreePositions]);

  const renameFolder = useCallback(async (folderId: string, name: string) => {
    const renamed = await renameVaultFolder(folderId, name);
    setFolders((current) =>
      current.map((folder) =>
        folder.id === renamed.id ? { ...renamed, accent: folder.accent } : folder
      )
    );
    setCollections((current) =>
      current.map((collection) =>
        collection.sourceKind === "folder" && collection.sourceId === renamed.id
          ? { ...collection, sourceLabel: renamed.name }
          : collection
      )
    );
    notifyVaultChange(null, "library");
    return renamed;
  }, [notifyVaultChange]);

  const deleteFolder = useCallback(
    async (folderId: string) => {
      const receipt = await deleteVaultFolder(folderId);
      await reloadDocuments();
      notifyVaultChange(null, "library");
      return receipt;
    },
    [notifyVaultChange, reloadDocuments]
  );

  const refreshAggregateAfterCommittedWrite = useCallback(
    async (actionLabel: string) => {
      try {
        setAggregateSnapshot(await getVaultAggregateSnapshot());
      } catch (error) {
        console.warn(`${actionLabel}已保存，但当前窗口未能立即刷新；正在重新同步`, error);
        await syncFromVault();
      }
    },
    [syncFromVault]
  );

  const createAggregateFolder = useCallback(
    async (name: string | null, parentId: string | null) => {
      const folder = await createVaultAggregateFolder(name, parentId);
      notifyVaultChange(null, "library");
      await refreshAggregateAfterCommittedWrite("总集子文件夹创建");
      return folder;
    },
    [notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const renameAggregateFolder = useCallback(
    async (folderId: string, name: string) => {
      const folder = await renameVaultAggregateFolder(folderId, name);
      notifyVaultChange(null, "library");
      await refreshAggregateAfterCommittedWrite("总集子文件夹重命名");
      return folder;
    },
    [notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const deleteAggregateFolder = useCallback(
    async (folderId: string) => {
      const receipt = await deleteVaultAggregateFolder(folderId);
      notifyVaultChange(null, "library");
      await refreshAggregateAfterCommittedWrite("总集子文件夹删除");
      return receipt;
    },
    [notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const setAggregateCapacity = useCallback(
    async (capacityLimit: number) => {
      const settings = await setVaultAggregateCapacity(capacityLimit);
      setAggregateSnapshot((current) => current ? { ...current, settings } : current);
      notifyVaultChange(null, "library");
      return settings;
    },
    [notifyVaultChange]
  );

  const mergeAggregateFolders = useCallback(async (input: MergeAggregateInput) => {
    const receipt = await mergeVaultAggregateFolders(input);
    notifyVaultChange(null, "library");
    await refreshAggregateAfterCommittedWrite("总集子文件夹合并");
    return receipt;
  }, [notifyVaultChange, refreshAggregateAfterCommittedWrite]);
  const undoAggregateMerge = useCallback(async (input: UndoAggregateMergeInput) => {
    const inverse = await undoVaultAggregateMerge(input);
    notifyVaultChange(null, "library");
    await refreshAggregateAfterCommittedWrite("总集子文件夹合并撤销");
    return inverse;
  }, [notifyVaultChange, refreshAggregateAfterCommittedWrite]);

  const setAggregateSortMode = useCallback(
    async (folderId: string | null, sortMode: AggregateSnapshot["settings"]["rootSortMode"]) => {
      const snapshot = await setVaultAggregateSortMode(folderId, sortMode);
      setAggregateSnapshot(snapshot);
      notifyVaultChange(null, "library");
      return snapshot;
    },
    [notifyVaultChange]
  );

  const reorderAggregateDocuments = useCallback(
    async (folderId: string, orderedDocumentIds: string[]) => {
      const saved = await flushAll();
      if (!saved) return null;
      const receipt = await reorderVaultAggregateDocuments(folderId, orderedDocumentIds);
      notifyVaultChange(null, "library");
      try {
        setAggregateSnapshot(await getVaultAggregateSnapshot());
      } catch (error) {
        console.warn("总集顺序已保存，但当前窗口未能立即刷新；正在重新同步", error);
        await syncFromVault();
      }
      return receipt;
    },
    [flushAll, notifyVaultChange, syncFromVault]
  );

  const moveAggregateTreeItem = useCallback(
    async (
      item: LibraryTreeItemRef,
      expectedSourceParentId: string | null,
      targetParentId: string | null,
      orderedItems: LibraryTreeItemRef[]
    ) => {
      const saved = await flushAll();
      if (!saved) return null;
      const receipt = await moveVaultAggregateTreeItem(
        item,
        expectedSourceParentId,
        targetParentId,
        orderedItems
      );
      notifyVaultChange(item.kind === "document" ? item.id : null, "library");
      try {
        setAggregateSnapshot(await getVaultAggregateSnapshot());
      } catch (error) {
        console.warn("总集资料树已移动，但当前窗口未能立即刷新；正在重新同步", error);
        await syncFromVault();
      }
      return receipt;
    },
    [flushAll, notifyVaultChange, syncFromVault]
  );

  const assignDocumentToAggregate = useCallback(
    async (documentId: string, folderId: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const receipt = await assignVaultDocumentToAggregate(resolvedId, folderId);
      notifyVaultChange(resolvedId, "library");
      await refreshAggregateAfterCommittedWrite("文档总集归属");
      return receipt;
    },
    [flushDocument, notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const autoAssignDocumentToAggregate = useCallback(
    async (documentId: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const receipt = await autoAssignVaultDocumentToAggregate(resolvedId);
      notifyVaultChange(resolvedId, "library");
      await refreshAggregateAfterCommittedWrite("文档自动加入总集");
      return receipt;
    },
    [flushDocument, notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const removeDocumentFromAggregate = useCallback(
    async (documentId: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return false;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const removed = await removeVaultDocumentFromAggregate(resolvedId);
      if (removed) {
        notifyVaultChange(resolvedId, "library");
        await refreshAggregateAfterCommittedWrite("文档移出总集");
      }
      return removed;
    },
    [flushDocument, notifyVaultChange, refreshAggregateAfterCommittedWrite]
  );

  const moveDocument = useCallback(
    async (documentId: string, folderId: string) => {
      const saved = await flushDocument(documentId);
      if (!saved) return null;
      const resolvedId = aliasesRef.current.get(documentId) ?? documentId;
      const moved = await moveVaultDocument(resolvedId, folderId);
      const merged = applyStoredDocument(moved);
      notifyVaultChange(moved.id, "move");
      return merged;
    },
    [applyStoredDocument, flushDocument, notifyVaultChange]
  );

  const setFolderSortMode = useCallback(
    async (folderId: string, sortMode: ThoughtFolder["sortMode"]) => {
      const folder = await setVaultFolderSortMode(folderId, sortMode);
      setFolders((current) =>
        current.map((item) =>
          item.id === folder.id ? { ...folder, accent: item.accent } : item
        )
      );
      notifyVaultChange(null, "library");
      return folder;
    },
    [notifyVaultChange]
  );

  const reorderDocuments = useCallback(
    async (folderId: string, orderedDocumentIds: string[]) => {
      const saved = await flushAll();
      if (!saved) return null;
      const receipt = await reorderVaultDocuments(folderId, orderedDocumentIds);
      const sequenceById = new Map(
        orderedDocumentIds.map((documentId, sequence) => [documentId, sequence])
      );
      replaceDocuments((current) =>
        current.map((document) => {
          const sequence = sequenceById.get(document.id);
          return sequence === undefined ? document : { ...document, sequence };
        })
      );
      setFolders((current) =>
        current.map((folder) =>
          folder.id === folderId ? { ...folder, sortMode: "manual" } : folder
        )
      );
      notifyVaultChange(null, "library");
      return receipt;
    },
    [flushAll, notifyVaultChange, replaceDocuments]
  );

  const reorderFolders = useCallback(
    async (
      parentId: string | null,
      orderedFolderIds: string[]
    ): Promise<ReorderFoldersReceipt> => {
      const receipt = await reorderVaultFolders(parentId, orderedFolderIds);
      // The write is already authoritative at this point. Broadcast it before
      // the local read-back so a transient refresh failure is never reported
      // as a failed reorder and never prevents other windows from syncing.
      notifyVaultChange(null, "library");
      try {
        const storedFolders = await listVaultFolders();
        setFolders(storedFolders);
      } catch (error) {
        console.warn("文件夹顺序已保存，但当前窗口未能立即刷新；正在重新同步", error);
        await syncFromVault();
      }
      return receipt;
    },
    [notifyVaultChange, syncFromVault]
  );

  const refreshAfterDocumentMove = useCallback(async () => {
    notifyVaultChange(null, "library");
    try {
      await reloadDocuments();
    } catch (error) {
      console.warn("文档移动已保存，当前窗口正在重新同步", error);
      await syncFromVault();
    }
  }, [notifyVaultChange, reloadDocuments, syncFromVault]);

  const moveDocuments = useCallback(async (input: MoveDocumentsInput) => {
    if (!(await flushAll())) return null;
    const receipt = await moveVaultDocuments(input);
    await refreshAfterDocumentMove();
    return receipt;
  }, [flushAll, refreshAfterDocumentMove]);

  const performFolderAction = useCallback(async (input: FolderActionInput) => {
    if (!(await flushAll())) return null;
    const receipt = await performVaultFolderAction(input);
    await refreshAfterDocumentMove();
    return receipt;
  }, [flushAll, refreshAfterDocumentMove]);

  const undoFolderAction = useCallback(async (input: FolderActionUndo) => {
    if (!(await flushAll())) return null;
    const inverse = await undoVaultFolderAction(input);
    await refreshAfterDocumentMove();
    return inverse;
  }, [flushAll, refreshAfterDocumentMove]);

  const undoDocumentMove = useCallback(async (input: UndoDocumentMoveInput) => {
    if (!(await flushAll())) return null;
    const receipt = await undoVaultDocumentMove(input);
    await refreshAfterDocumentMove();
    return receipt;
  }, [flushAll, refreshAfterDocumentMove]);

  const moveLibraryTreeItem = useCallback(
    async (
      item: LibraryTreeItemRef,
      targetParentId: string | null,
      orderedItems: LibraryTreeItemRef[]
    ): Promise<MoveLibraryTreeItemReceipt | null> => {
      if (!(await flushAll())) return null;
      const receipt = await moveVaultLibraryTreeItem(item, targetParentId, orderedItems);
      notifyVaultChange(item.kind === "document" ? item.id : null, "library");
      try {
        await reloadDocuments();
      } catch (error) {
        console.warn("资料树移动已保存，但当前窗口未能立即刷新；正在重新同步", error);
        await syncFromVault();
      }
      return receipt;
    },
    [flushAll, notifyVaultChange, reloadDocuments, syncFromVault]
  );

  const undoLibraryTreeScopes = useCallback(
    async (input: UndoLibraryTreeScopesInput): Promise<UndoLibraryTreeScopesReceipt | null> => {
      if (!(await flushAll())) return null;
      const receipt = await undoVaultLibraryTreeScopes(input);
      notifyVaultChange(null, "library");
      await reloadDocuments();
      return receipt;
    },
    [flushAll, notifyVaultChange, reloadDocuments]
  );

  const undoFolderRename = useCallback(async (input: UndoFolderRenameInput) => {
    const folder = await undoVaultFolderRename(input);
    notifyVaultChange(null, "library");
    await reloadDocuments();
    return folder;
  }, [notifyVaultChange, reloadDocuments]);

  const undoDocumentTitle = useCallback(async (input: UndoDocumentTitleInput) => {
    if (!(await flushDocument(input.documentId))) return null;
    const document = await undoVaultDocumentTitle(input);
    const merged = applyStoredDocument(document);
    notifyVaultChange(document.id, "title");
    return merged;
  }, [applyStoredDocument, flushDocument, notifyVaultChange]);

  const undoCreatedFolder = useCallback(async (
    input: UndoCreatedFolderInput
  ): Promise<UndoCreatedFolderReceipt> => {
    const receipt = await undoVaultCreatedFolder(input);
    notifyVaultChange(null, "library");
    await reloadDocuments();
    return receipt;
  }, [notifyVaultChange, reloadDocuments]);

  const redoCreatedFolder = useCallback(async (input: RedoCreatedFolderInput) => {
    const folder = await redoVaultCreatedFolder(input);
    notifyVaultChange(null, "library");
    await reloadDocuments();
    return folder;
  }, [notifyVaultChange, reloadDocuments]);

  const createCollection = useCallback(
    async (
      name: string,
      sourceKind: SavedCollectionSourceKind,
      sourceValue: string,
      orderedDocumentIds: string[]
    ) => {
      if (!(await flushAll())) return null;
      const collection = await createVaultCollection(
        name,
        sourceKind,
        sourceValue,
        orderedDocumentIds
      );
      setCollections((current) => [...current, collection]);
      notifyVaultChange(null, "library");
      return collection;
    },
    [flushAll, notifyVaultChange]
  );

  const renameCollection = useCallback(async (collectionId: string, name: string) => {
    const renamed = await renameVaultCollection(collectionId, name);
    setCollections((current) =>
      current.map((collection) => collection.id === renamed.id ? renamed : collection)
    );
    notifyVaultChange(null, "library");
    return renamed;
  }, [notifyVaultChange]);

  const deleteCollection = useCallback(async (collectionId: string) => {
    await deleteVaultCollection(collectionId);
    setCollections((current) =>
      current.filter((collection) => collection.id !== collectionId)
    );
    notifyVaultChange(null, "library");
  }, [notifyVaultChange]);

  const setCollectionSortMode = useCallback(
    async (collectionId: string, sortMode: SavedCollection["sortMode"]) => {
      const collection = await setVaultCollectionSortMode(collectionId, sortMode);
      setCollections((current) =>
        current.map((item) => item.id === collection.id ? collection : item)
      );
      notifyVaultChange(null, "library");
      return collection;
    },
    [notifyVaultChange]
  );

  const reorderCollectionDocuments = useCallback(
    async (
      collectionId: string,
      orderedDocumentIds: string[]
    ): Promise<ReorderCollectionDocumentsReceipt | null> => {
      if (!(await flushAll())) return null;
      const receipt = await reorderVaultCollectionDocuments(
        collectionId,
        orderedDocumentIds
      );
      setCollections((current) =>
        current.map((collection) =>
          collection.id === collectionId
            ? {
                ...collection,
                sortMode: "manual",
                orderedDocumentIds: [...orderedDocumentIds],
                updatedAt: Date.now()
              }
            : collection
        )
      );
      notifyVaultChange(null, "library");
      return receipt;
    },
    [flushAll, notifyVaultChange]
  );

  const loadDocumentRelations = useCallback(
    async (inputId: string): Promise<DocumentRelation[] | null> => {
      if (!(await flushDocument(inputId))) return null;
      const documentId = aliasesRef.current.get(inputId) ?? inputId;
      if (documentId.startsWith("draft-")) return [];
      return listVaultDocumentRelations(documentId);
    },
    [flushDocument]
  );

  const createDocumentRelation = useCallback(
    async (
      fromInputId: string,
      toInputId: string,
      relationType: DocumentRelationType
    ): Promise<DocumentRelation | null> => {
      if (!(await flushAll())) return null;
      const fromDocumentId = aliasesRef.current.get(fromInputId) ?? fromInputId;
      const toDocumentId = aliasesRef.current.get(toInputId) ?? toInputId;
      if (fromDocumentId.startsWith("draft-") || toDocumentId.startsWith("draft-")) {
        throw new Error("文档尚未保存，不能建立关系");
      }
      const relation = await createVaultDocumentRelation(
        fromDocumentId,
        toDocumentId,
        relationType
      );
      notifyVaultChange(fromDocumentId, "library");
      return relation;
    },
    [flushAll, notifyVaultChange]
  );

  const removeDocumentRelation = useCallback(
    async (relationId: string): Promise<boolean> => {
      if (!(await flushAll())) return false;
      await deleteVaultDocumentRelation(relationId);
      notifyVaultChange(null, "library");
      return true;
    },
    [flushAll, notifyVaultChange]
  );

  // Lifecycle decisions happen only for registered documents after this succeeds.
  const prepareForWindowClose = useCallback(() => flushAll(), [flushAll]);

  const prepareForWindowTransition = useCallback(
    () => flushAll(),
    [flushAll]
  );

  useEffect(() => {
    if (!enabled || !windowLibraryContext) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    // A full snapshot reads every document. A minimized window takes it once it
    // is shown again instead of on every structural change from other windows.
    // The mark records the reads started before the latest such change.
    let hiddenMark: number | null = null;
    void listenForVaultChanges((payload) => {
      if (
        !disposed &&
        payload.kind !== "aiQueue"
      ) {
        window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
        if (payload.documentId && (payload.kind === "body" || payload.kind === "title")) {
          void syncChangedDocument(payload.documentId);
        } else if (windowConcealed()) {
          hiddenMark = fullReadRef.current.starts;
        } else {
          void syncFromVault();
        }
      }
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch((error) => {
      console.warn("无法监听 ThoughtRail 窗口同步事件", error);
    });
    const syncShown = () => {
      const mark = hiddenMark;
      hiddenMark = null;
      void (mark === null ? syncFromVault() : syncFromVaultSince(mark));
    };
    // A restore may focus, blur and focus again, and the organization watcher may
    // already have started a read for it: any read started within the interval counts.
    const handleFocus = () => {
      if (hiddenMark !== null || Date.now() - fullReadRef.current.startedAt >= FOCUS_SYNC_COALESCE_MS) syncShown();
    };
    const handleVisibility = () => { if (!windowConcealed() && hiddenMark !== null) syncShown(); };
    void watchWindowConcealment();
    window.addEventListener("focus", handleFocus);
    document.addEventListener("visibilitychange", handleVisibility);
    document.addEventListener(WINDOW_CONCEALED_EVENT, handleVisibility);
    return () => {
      disposed = true;
      unlisten?.();
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener("visibilitychange", handleVisibility);
      document.removeEventListener(WINDOW_CONCEALED_EVENT, handleVisibility);
    };
  }, [enabled, syncChangedDocument, syncFromVault, syncFromVaultSince, windowLibraryContext]);

  useEffect(() => {
    if (!enabled || !windowLibraryContext) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenForLibraryRenames(windowLibraryContext, (payload) => {
      if (disposed) return;
      applyLibraryIdentity({
        ...windowLibraryContext,
        libraryName: payload.name
      });
    }).then((dispose) => {
      if (disposed) dispose();
      else unlisten = dispose;
    }).catch((error) => {
      console.warn("无法监听 ThoughtRail 库名同步事件", error);
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [applyLibraryIdentity, enabled, windowLibraryContext]);

  useEffect(() => {
    if (!enabled) return;
    const flush = () => void flushAll();
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("blur", flush);
    document.addEventListener("visibilitychange", handleVisibility);
    return () => {
      window.removeEventListener("blur", flush);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [enabled, flushAll]);

  useEffect(
    () => () => {
      for (const timer of timersRef.current.values()) clearTimeout(timer);
      for (const timer of viewTimersRef.current.values()) clearTimeout(timer);
      for (const timer of flowViewTimersRef.current.values()) clearTimeout(timer);
    },
    []
  );

  return {
    syncError,
    applyStoredDocument,
    retrySync,
    documents,
    folders,
    collections,
    aggregateSnapshot,
    folderFlowViewStates,
    trashedDocuments,
    statuses,
    vaultInfo,
    windowLibraryContext,
    applyLibraryIdentity,
    loading,
    loadError,
    createDraft,
    updateBody,
    readBody: useCallback((id: string) => bodiesRef.current.get(id), []),
    syncChangedDocument,
    recoveryBodies: () => [...dirtyBodyIdsRef.current].flatMap(id => {
      const document = documentsRef.current.find(item => item.id === id);
      const body = bodiesRef.current.get(id);
      return document && body !== undefined && !id.startsWith("draft-")
        ? [{ id, title: document.title, body }] : [];
    }),
    updateViewState,
    reloadDocuments,
    hideFromPublicList,
    syncFromVault,
    syncFromVaultSince,
    fullSyncMark,
    flushDocument,
    flushAll,
    resolveBodyConflict,
    flushFolderFlowViewStates,
    trashDocument,
    retainDocument,
    restoreTrashedDocument,
    restoreTrashedDocumentsChecked,
    retrashDocumentsChecked,
    permanentlyDeleteTrashedDocument,
    loadRevisions,
    restoreRevision,
    loadTitleRevisions,
    restoreTitleRevision,
    applyAiTitle,
    applyQueuedAiTitle,
    applyManualTitle,
    updateManualOrganization,
    addManualTags,
    prepareAiOrganization,
    applyAiOrganization,
    loadOrganizationRevisions,
    restoreOrganizationRevision,
    loadTags,
    loadTagMergeRevisions,
    renameTag,
    addTagAlias,
    removeTagAlias,
    mergeTags,
    undoTagMerge,
    savePolishCandidate,
    loadPendingPolishCandidate,
    loadLatestAppliedPolishCandidate,
    discardPolishCandidate,
    acknowledgePolishCandidate,
    applyAiPolish,
    reapplyPolishCandidate,
    createFolder,
    performFolderAction,
    undoFolderAction,
    renameFolder,
    deleteFolder,
    createAggregateFolder,
    renameAggregateFolder,
    deleteAggregateFolder,
    mergeAggregateFolders,
    undoAggregateMerge,
    setAggregateCapacity,
    setAggregateSortMode,
    reorderAggregateDocuments,
    moveAggregateTreeItem,
    assignDocumentToAggregate,
    autoAssignDocumentToAggregate,
    removeDocumentFromAggregate,
    moveDocument,
    setFolderSortMode,
    reorderDocuments,
    reorderFolders,
    moveLibraryTreeItem,
    moveDocuments,
    undoDocumentMove,
    undoLibraryTreeScopes,
    undoFolderRename,
    undoDocumentTitle,
    undoCreatedFolder,
    redoCreatedFolder,
    createCollection,
    renameCollection,
    deleteCollection,
    setCollectionSortMode,
    reorderCollectionDocuments,
    loadDocumentRelations,
    createDocumentRelation,
    removeDocumentRelation,
    updateFolderFlowViewState,
    prepareForWindowTransition,
    prepareForWindowClose
  };
}
