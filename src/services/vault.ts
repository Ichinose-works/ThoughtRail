import { measuredInvoke as invoke, carryDiagnosticReceipt } from "./diagnostics";
import { sourceMessage } from "./ipc";
import { documentModifiedLabel } from "../utils/documentTime";
import { folderAccent } from "../utils/folderAccents";
import type {
  AggregateAssignmentReceipt,
  AggregateFolder,
  AggregateSettings,
  AggregateSnapshot,
  AiJob,
  AiJobTaskRequest,
  AiBatchExecutionMode,
  AiQueueSnapshot,
  AiOrganizationPreparation,
  AiOrganizationInput,
  BackupRecord,
  BatchReplaceDocumentInput,
  BatchReplaceDocumentsReceipt,
  ClaimedAiJob,
  DeleteFolderReceipt,
  DeleteAggregateFolderReceipt,
  DeleteEmbeddingIndexReport,
  DeleteAiQueueHistoryReceipt,
  DailyEmbeddingMaintenanceReport,
  DocumentRelation,
  DocumentRelationType,
  DocumentSortMode,
  DocumentViewState,
  DocxImportReport,
  ExportMarkdownReport,
  ExportMarkdownBatchReport,
  ExportMarkdownScopeReport,
  MarkdownExportScope,
  EmbeddingIndexReport,
  EmbeddingIndexStatus,
  EnqueueAiJobsReceipt,
  FolderFlowViewState,
  ImportReport,
  ImageAsset,
  ManualOrganizationInput,
  OrganizationRevisionEntry,
  PermanentDeleteReceipt,
  PolishCandidate,
  ReorderCollectionDocumentsReceipt,
  ReorderFoldersReceipt,
  LibraryTreeItemRef,
  MoveLibraryTreeItemReceipt,
  MoveDocumentsInput,
  MoveDocumentsReceipt,
  UndoDocumentMoveInput,
  CheckedTrashDocumentVersion,
  UndoCreatedFolderInput,
  UndoCreatedFolderReceipt,
  RedoCreatedFolderInput,
  UndoDocumentTitleInput,
  UndoFolderRenameInput,
  UndoLibraryTreeScopesInput,
  UndoLibraryTreeScopesReceipt,
  RestoreDrillResult,
  ReorderDocumentsReceipt,
  RevisionEntry,
  ScheduledBackupResult,
  SavePolishCandidateInput,
  SavedCollection,
  SavedCollectionSourceKind,
  SemanticSearchHit,
  ThoughtDocument,
  ThoughtFolder,
  StoredTag,
  TagMergeRevisionEntry,
  TitleRevisionEntry,
  VaultInfo
} from "../types";

export async function getVaultEmbeddingIndexStatus(model: string): Promise<EmbeddingIndexStatus> {
  return invoke<EmbeddingIndexStatus>("get_embedding_index_status", { input: { model } });
}

export async function rebuildVaultEmbeddingIndex(
  baseUrl: string,
  model: string
): Promise<EmbeddingIndexReport> {
  return invoke<EmbeddingIndexReport>("rebuild_embedding_index", {
    input: { baseUrl, model }
  });
}

export async function runDailyVaultEmbeddingMaintenance(
  baseUrl: string,
  model: string,
  localDate: string
): Promise<DailyEmbeddingMaintenanceReport> {
  return invoke<DailyEmbeddingMaintenanceReport>("run_daily_embedding_maintenance", {
    input: { baseUrl, model, localDate }
  });
}

export async function deleteVaultEmbeddingIndex(): Promise<DeleteEmbeddingIndexReport> {
  return invoke<DeleteEmbeddingIndexReport>("delete_embedding_index");
}

export async function searchVaultSemantically(
  baseUrl: string,
  model: string,
  query: string,
  limit = 40
): Promise<SemanticSearchHit[]> {
  return invoke<SemanticSearchHit[]>("semantic_search", {
    input: { baseUrl, model, query, limit }
  });
}

export interface StoredDocumentDto {
  draftVisible?: boolean;
  temporaryDraft?: boolean;
  id: string;
  title: string;
  titleOrigin: "temporary" | "ai" | "manual";
  titleLocked: boolean;
  body: string;
  folderId: string;
  kind: string;
  typeLocked: boolean;
  seriesName: string;
  seriesLocked: boolean;
  tags: string[];
  status: "inbox" | "organized" | "trashed";
  updatedAt: number;
  createdAt: number;
  sequence: number;
  treeRank: number;
  viewState: DocumentViewState;
  /** Passages of the body that are set aside in side drafts; none when absent. */
  passages?: Passage[];
}

interface SaveReceipt {
  passages?: Passage[];
  visibilityChanged?: boolean;
  id: string;
  updatedAt: number;
  contentHash: string;
}

interface AiOrganizationPreparationDto {
  document: StoredDocumentDto;
  snapshotToken: string;
}

interface ClaimedAiJobDto {
  libraryId: string;
  sideBody?: string;
  sidePassages?: { from: number; to: number }[];
  job: AiJob;
  document: StoredDocumentDto;
}

interface StoredFolderDto {
  id: string;
  parentId: string | null;
  name: string;
  rank: string;
  sortMode: ThoughtFolder["sortMode"];
  treeRank: number;
  createdAt: number;
  updatedAt: number;
}

import { passagesOf, rememberPassages, type Passage } from "./passages";
import { clearImageDimensions, rememberImageDimensions } from "../utils/imageDimensions";

const imagePreviewUrlPromises = new Map<string, Promise<string>>();
const imagePresentationPromises = new Map<string, Promise<ImagePresentation>>();
export interface ImagePresentation { url: string; width: number; height: number }
const realizedImagePreviewUrls = new Set<string>();
// The CSP does not allow fetching blob: URLs, so keep each preview's bytes for copying.
const imagePreviewBlobs = new Map<string, Blob>();
let imagePreviewGeneration = 0;
const imageCacheKey = (asset: ImageAsset) => `${asset.id}:${asset.sha256}:${asset.mimeType}`;

function toThoughtFolder(folder: StoredFolderDto): ThoughtFolder {
  return {
    ...folder,
    accent: folderAccent(folder.id)
  };
}

export function isTauriRuntime(): boolean {
  return "__TAURI_INTERNALS__" in window;
}

export function toThoughtDocument({ passages, ...document }: StoredDocumentDto): ThoughtDocument {
  rememberPassages(document.id, document.body, passages, document.updatedAt);
  return {
    ...document,
    updatedLabel: documentModifiedLabel(document.updatedAt)
  };
}

export function fileAsBase64(file: Blob & { name?: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取图片 ${file.name || "剪贴板图片"}`));
    reader.onload = () => {
      const dataUrl = typeof reader.result === "string" ? reader.result : "";
      const comma = dataUrl.indexOf(",");
      if (comma < 0) {
        reject(new Error("浏览器没有返回有效的图片数据"));
        return;
      }
      resolve(dataUrl.slice(comma + 1));
    };
    reader.readAsDataURL(file);
  });
}

export async function initializeVault(): Promise<VaultInfo> {
  return invoke<VaultInfo>("initialize_vault");
}

export async function listVaultDocuments(): Promise<ThoughtDocument[]> {
  const documents = await invoke<StoredDocumentDto[]>("list_documents");
  return documents.map(toThoughtDocument);
}

export async function getVaultDocument(documentId: string): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("get_active_document", {
    input: { id: documentId }
  });
  return carryDiagnosticReceipt(document, toThoughtDocument(document));
}

export async function listVaultFolders(): Promise<ThoughtFolder[]> {
  const folders = await invoke<StoredFolderDto[]>("list_folders");
  return folders.map(toThoughtFolder);
}

export async function listVaultImageAssets(): Promise<ImageAsset[]> {
  return invoke<ImageAsset[]>("list_image_assets");
}

/** The library picture last put on the clipboard with 「复制图片」, and how it was shown. */
export interface CopiedImage { assetId: string; alt: string; width?: number | null }

export async function rememberCopiedImage(image: CopiedImage): Promise<void> {
  if (isTauriRuntime()) await invoke<void>("remember_copied_image", { image });
}

/** The copied picture when the clipboard still holds it and this window shows the same library. */
export async function copiedImageForPaste(): Promise<CopiedImage | null> {
  return isTauriRuntime() ? invoke<CopiedImage | null>("copied_image_for_paste") : null;
}

export async function importVaultImage(file: File): Promise<ImageAsset> {
  const generation = imagePreviewGeneration;
  const dataBase64 = await fileAsBase64(file);
  const asset = await invoke<ImageAsset>("import_image_asset", {
    input: {
      dataBase64,
      fileName: file.name || "剪贴板图片"
    }
  });
  if (generation !== imagePreviewGeneration) throw new Error("图片所属的窗口或文档可见性已变化，请重新插入。");
  // An identical image may currently be owned only by another, private document.
  // The caller supplied these bytes. Preview them immediately, before the first body save.
  const key = imageCacheKey(asset);
  if (!imagePreviewUrlPromises.has(key)) {
    const blob = file.slice(0, file.size, asset.mimeType);
    const url = URL.createObjectURL(blob);
    realizedImagePreviewUrls.add(url);
    imagePreviewBlobs.set(url, blob);
    imagePreviewUrlPromises.set(key, Promise.resolve(url));
  }
  return asset;
}

function imageBytesAsArrayBuffer(value: ArrayBuffer | Uint8Array | number[]): ArrayBuffer {
  if (value instanceof ArrayBuffer) return value;
  const bytes = value instanceof Uint8Array ? value : Uint8Array.from(value);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

export function loadVaultImagePreviewUrl(asset: ImageAsset): Promise<string> {
  const cacheKey = imageCacheKey(asset);
  const existing = imagePreviewUrlPromises.get(cacheKey);
  if (existing) return existing;

  const requestedGeneration = imagePreviewGeneration;
  const loading = invoke<ArrayBuffer | Uint8Array | number[]>("read_image_asset", {
    input: { id: asset.id }
  }).then((rawBytes) => {
    const blob = new Blob([imageBytesAsArrayBuffer(rawBytes)], { type: asset.mimeType });
    const url = URL.createObjectURL(blob);
    if (requestedGeneration !== imagePreviewGeneration) {
      URL.revokeObjectURL(url);
      throw new Error("图片预览所属的想法库窗口已关闭或切换");
    }
    realizedImagePreviewUrls.add(url);
    imagePreviewBlobs.set(url, blob);
    return url;
  });
  imagePreviewUrlPromises.set(cacheKey, loading);
  void loading.catch(() => { if (imagePreviewUrlPromises.get(cacheKey) === loading) imagePreviewUrlPromises.delete(cacheKey); });
  return loading;
}

export function clearVaultImagePreviewUrls(): void {
  imagePreviewGeneration += 1;
  imagePreviewUrlPromises.clear();
  imagePresentationPromises.clear();
  clearImageDimensions();
  for (const url of realizedImagePreviewUrls) URL.revokeObjectURL(url);
  realizedImagePreviewUrls.clear();
  imagePreviewBlobs.clear();
}

/** The original bytes behind a preview, read once per resource like the preview itself. */
export async function loadVaultImageBlob(asset: ImageAsset): Promise<Blob> {
  const blob = imagePreviewBlobs.get(await loadVaultImagePreviewUrl(asset));
  if (!blob) throw new Error("图片所属的想法库窗口已关闭或切换");
  return blob;
}

/** Decode once per resource, including offscreen occurrences, so layout has real dimensions. */
export function loadVaultImagePresentation(asset: ImageAsset): Promise<ImagePresentation> {
  const key = imageCacheKey(asset);
  const existing = imagePresentationPromises.get(key);
  if (existing) return existing;
  const generation = imagePreviewGeneration;
  const loading = loadVaultImagePreviewUrl(asset).then(url => new Promise<ImagePresentation>((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      if (generation !== imagePreviewGeneration || !image.naturalWidth || !image.naturalHeight) {
        reject(new Error("图片尺寸不可用或所属库已切换")); return;
      }
      const size = { width: image.naturalWidth, height: image.naturalHeight };
      rememberImageDimensions(asset, size);
      resolve({ url, ...size });
    };
    image.onerror = () => reject(new Error("图片无法解码"));
    image.src = url;
  }));
  imagePresentationPromises.set(key, loading);
  void loading.catch(() => { if (imagePresentationPromises.get(key) === loading) imagePresentationPromises.delete(key); });
  return loading;
}

export async function createVaultFolder(
  name: string,
  parentId: string | null
): Promise<ThoughtFolder> {
  const folder = await invoke<StoredFolderDto>("create_folder", {
    input: { name, parentId }
  });
  return toThoughtFolder(folder);
}

export async function renameVaultFolder(id: string, name: string): Promise<ThoughtFolder> {
  const folder = await invoke<StoredFolderDto>("rename_folder", { input: { id, name } });
  return toThoughtFolder(folder);
}

export async function deleteVaultFolder(id: string): Promise<DeleteFolderReceipt> {
  return invoke<DeleteFolderReceipt>("delete_folder", { input: { id } });
}

export async function moveVaultDocument(
  documentId: string,
  folderId: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("move_document", {
    input: { documentId, folderId }
  });
  return toThoughtDocument(document);
}

export async function setVaultFolderSortMode(
  folderId: string,
  sortMode: ThoughtFolder["sortMode"]
): Promise<ThoughtFolder> {
  const folder = await invoke<StoredFolderDto>("set_folder_sort_mode", {
    input: { folderId, sortMode }
  });
  return toThoughtFolder(folder);
}

export async function reorderVaultDocuments(
  folderId: string,
  orderedDocumentIds: string[]
): Promise<ReorderDocumentsReceipt> {
  return invoke<ReorderDocumentsReceipt>("reorder_documents", {
    input: { folderId, orderedDocumentIds }
  });
}

export async function reorderVaultFolders(
  parentId: string | null,
  orderedFolderIds: string[]
): Promise<ReorderFoldersReceipt> {
  return invoke<ReorderFoldersReceipt>("reorder_folders", {
    input: { parentId, orderedFolderIds }
  });
}

export async function moveVaultLibraryTreeItem(
  item: LibraryTreeItemRef,
  targetParentId: string | null,
  orderedItems: LibraryTreeItemRef[]
): Promise<MoveLibraryTreeItemReceipt> {
  return invoke<MoveLibraryTreeItemReceipt>("move_library_tree_item", {
    input: { item, targetParentId, orderedItems }
  });
}

export async function undoVaultLibraryTreeScopes(
  input: UndoLibraryTreeScopesInput
): Promise<UndoLibraryTreeScopesReceipt> {
  return invoke<UndoLibraryTreeScopesReceipt>("undo_library_tree_scopes", { input });
}

export function moveVaultDocuments(input: MoveDocumentsInput): Promise<MoveDocumentsReceipt> {
  return invoke<MoveDocumentsReceipt>("move_documents", { input });
}

export function undoVaultDocumentMove(input: UndoDocumentMoveInput): Promise<UndoLibraryTreeScopesReceipt> {
  return invoke<UndoLibraryTreeScopesReceipt>("undo_document_move", { input });
}

export async function undoVaultFolderRename(
  input: UndoFolderRenameInput
): Promise<ThoughtFolder> {
  const folder = await invoke<StoredFolderDto>("undo_folder_rename", { input });
  return toThoughtFolder(folder);
}

export async function undoVaultDocumentTitle(
  input: UndoDocumentTitleInput
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("undo_document_title", { input });
  return toThoughtDocument(document);
}

export async function undoVaultCreatedFolder(
  input: UndoCreatedFolderInput
): Promise<UndoCreatedFolderReceipt> {
  return invoke<UndoCreatedFolderReceipt>("undo_created_folder", { input });
}

export async function redoVaultCreatedFolder(
  input: RedoCreatedFolderInput
): Promise<ThoughtFolder> {
  const folder = await invoke<StoredFolderDto>("redo_created_folder", { input });
  return toThoughtFolder(folder);
}

export async function listVaultCollections(): Promise<SavedCollection[]> {
  return invoke<SavedCollection[]>("list_collections");
}

export async function createVaultCollection(
  name: string,
  sourceKind: SavedCollectionSourceKind,
  sourceValue: string,
  orderedDocumentIds: string[]
): Promise<SavedCollection> {
  return invoke<SavedCollection>("create_collection", {
    input: { name, sourceKind, sourceValue, orderedDocumentIds }
  });
}

export async function renameVaultCollection(
  id: string,
  name: string
): Promise<SavedCollection> {
  return invoke<SavedCollection>("rename_collection", { input: { id, name } });
}

export async function deleteVaultCollection(id: string): Promise<void> {
  return invoke<void>("delete_collection", { input: { id } });
}

export async function setVaultCollectionSortMode(
  collectionId: string,
  sortMode: SavedCollection["sortMode"]
): Promise<SavedCollection> {
  return invoke<SavedCollection>("set_collection_sort_mode", {
    input: { collectionId, sortMode }
  });
}

export async function reorderVaultCollectionDocuments(
  collectionId: string,
  orderedDocumentIds: string[]
): Promise<ReorderCollectionDocumentsReceipt> {
  return invoke<ReorderCollectionDocumentsReceipt>("reorder_collection_documents", {
    input: { collectionId, orderedDocumentIds }
  });
}

export async function getVaultAggregateSnapshot(): Promise<AggregateSnapshot> {
  return invoke<AggregateSnapshot>("get_aggregate_snapshot");
}

export async function createVaultAggregateFolder(
  name: string | null,
  parentId: string | null = null
): Promise<AggregateFolder> {
  return invoke<AggregateFolder>("create_aggregate_folder", {
    input: { name, parentId }
  });
}

export async function renameVaultAggregateFolder(
  id: string,
  name: string
): Promise<AggregateFolder> {
  return invoke<AggregateFolder>("rename_aggregate_folder", { input: { id, name } });
}

export async function deleteVaultAggregateFolder(
  id: string
): Promise<DeleteAggregateFolderReceipt> {
  return invoke<DeleteAggregateFolderReceipt>("delete_aggregate_folder", { input: { id } });
}

export async function setVaultAggregateCapacity(
  capacityLimit: number
): Promise<AggregateSettings> {
  return invoke<AggregateSettings>("set_aggregate_capacity", {
    input: { capacityLimit }
  });
}

export async function setVaultAggregateSortMode(
  folderId: string | null,
  sortMode: DocumentSortMode
): Promise<AggregateSnapshot> {
  return invoke<AggregateSnapshot>("set_aggregate_sort_mode", {
    input: { folderId, sortMode }
  });
}

export async function reorderVaultAggregateDocuments(
  folderId: string,
  orderedDocumentIds: string[]
): Promise<ReorderDocumentsReceipt> {
  return invoke<ReorderDocumentsReceipt>("reorder_aggregate_documents", {
    input: { folderId, orderedDocumentIds }
  });
}

export async function moveVaultAggregateTreeItem(
  item: LibraryTreeItemRef,
  expectedSourceParentId: string | null,
  targetParentId: string | null,
  orderedItems: LibraryTreeItemRef[]
): Promise<MoveLibraryTreeItemReceipt> {
  return invoke<MoveLibraryTreeItemReceipt>("move_aggregate_tree_item", {
    input: { item, expectedSourceParentId, targetParentId, orderedItems }
  });
}

export async function assignVaultDocumentToAggregate(
  documentId: string,
  folderId: string
): Promise<AggregateAssignmentReceipt> {
  return invoke<AggregateAssignmentReceipt>("assign_document_to_aggregate", {
    input: { documentId, folderId }
  });
}

export async function autoAssignVaultDocumentToAggregate(
  documentId: string
): Promise<AggregateAssignmentReceipt> {
  return invoke<AggregateAssignmentReceipt>("auto_assign_document_to_aggregate", {
    input: { id: documentId }
  });
}

export async function removeVaultDocumentFromAggregate(documentId: string): Promise<boolean> {
  return invoke<boolean>("remove_document_from_aggregate", { input: { id: documentId } });
}

export async function listVaultDocumentRelations(
  documentId: string
): Promise<DocumentRelation[]> {
  return invoke<DocumentRelation[]>("list_document_relations", {
    input: { id: documentId }
  });
}

export async function createVaultDocumentRelation(
  fromDocumentId: string,
  toDocumentId: string,
  relationType: DocumentRelationType
): Promise<DocumentRelation> {
  return invoke<DocumentRelation>("create_document_relation", {
    input: { fromDocumentId, toDocumentId, relationType }
  });
}

export async function deleteVaultDocumentRelation(id: string): Promise<void> {
  return invoke<void>("delete_document_relation", { input: { id } });
}

export async function listFolderFlowViewStates(): Promise<FolderFlowViewState[]> {
  return invoke<FolderFlowViewState[]>("list_folder_flow_view_states");
}

export async function saveFolderFlowViewState(
  folderId: string,
  documentId: string,
  anchorOffset: number
): Promise<FolderFlowViewState> {
  return invoke<FolderFlowViewState>("save_folder_flow_view_state", {
    input: { folderId, documentId, anchorOffset }
  });
}

export async function listTrashedDocuments(): Promise<ThoughtDocument[]> {
  const documents = await invoke<StoredDocumentDto[]>("list_trashed_documents");
  return documents.map(toThoughtDocument);
}

export async function createVaultDocument(body: string, folderId = "inbox"): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("create_document", { input: { body, folderId } });
  return toThoughtDocument(document);
}

export async function saveVaultDocument(
  id: string,
  body: string,
  expectedBody: string,
  force = false
): Promise<SaveReceipt> {
  const passages = passagesOf(id, body);
  const receipt = await invoke<SaveReceipt>("save_document_checked", {
    input: { id, body, expectedBody, force, ...passages.length ? { passages: passages.map(({ id, from, to }) => ({ id, from, to })) } : {} }
  });
  if (receipt.passages) rememberPassages(id, body, receipt.passages, receipt.updatedAt);
  return receipt;
}

export async function replaceVaultDocumentsAtomically(
  documents: BatchReplaceDocumentInput[]
): Promise<BatchReplaceDocumentsReceipt> {
  return invoke<BatchReplaceDocumentsReceipt>("replace_documents_atomically", {
    input: { documents }
  });
}

export function isVaultBodyConflict(error: unknown): boolean {
  return String(error).includes("BODY_CONFLICT:");
}

export async function applyVaultAiTitle(
  documentId: string,
  title: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("apply_ai_title", {
    input: { documentId, title }
  });
  return toThoughtDocument(document);
}

export async function applyVaultManualTitle(
  documentId: string,
  title: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("apply_manual_title", {
    input: { documentId, title }
  });
  return toThoughtDocument(document);
}

/** `base` is what `input` was edited from; whatever was left alone follows what is stored by now. */
export async function updateVaultManualOrganization(
  input: ManualOrganizationInput,
  base: ManualOrganizationInput
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("update_manual_organization", { input: { ...input, base } });
  return toThoughtDocument(document);
}

export async function addVaultManualTags(
  documentId: string,
  tags: string[]
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("add_manual_tags", {
    input: { documentId, tags }
  });
  return toThoughtDocument(document);
}

export async function prepareVaultAiOrganization(
  documentId: string
): Promise<AiOrganizationPreparation> {
  const preparation = await invoke<AiOrganizationPreparationDto>("prepare_ai_organization", {
    input: { id: documentId }
  });
  return {
    document: toThoughtDocument(preparation.document),
    snapshotToken: preparation.snapshotToken
  };
}

export async function applyVaultAiOrganization(
  input: AiOrganizationInput
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("apply_ai_organization", { input });
  return toThoughtDocument(document);
}

export async function listDocumentOrganizationRevisions(
  documentId: string
): Promise<OrganizationRevisionEntry[]> {
  return invoke<OrganizationRevisionEntry[]>("list_organization_revisions", {
    input: { id: documentId }
  });
}

export async function restoreDocumentOrganizationRevision(
  documentId: string,
  revisionId: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("restore_organization_revision", {
    input: { documentId, revisionId }
  });
  return toThoughtDocument(document);
}

export async function listVaultTags(): Promise<StoredTag[]> {
  return invoke<StoredTag[]>("list_tags");
}

export async function renameVaultTag(tagId: string, name: string): Promise<StoredTag> {
  return invoke<StoredTag>("rename_tag", { input: { tagId, name } });
}

export async function addVaultTagAlias(tagId: string, alias: string): Promise<StoredTag> {
  return invoke<StoredTag>("add_tag_alias", { input: { tagId, alias } });
}

export async function removeVaultTagAlias(tagId: string, alias: string): Promise<StoredTag> {
  return invoke<StoredTag>("remove_tag_alias", { input: { tagId, alias } });
}

export async function mergeVaultTags(
  sourceTagId: string,
  targetTagId: string
): Promise<TagMergeRevisionEntry> {
  return invoke<TagMergeRevisionEntry>("merge_tags", {
    input: { sourceTagId, targetTagId }
  });
}

export async function listVaultTagMergeRevisions(): Promise<TagMergeRevisionEntry[]> {
  return invoke<TagMergeRevisionEntry[]>("list_tag_merge_revisions");
}

export async function undoVaultTagMerge(revisionId: string): Promise<TagMergeRevisionEntry> {
  return invoke<TagMergeRevisionEntry>("undo_tag_merge", { input: { id: revisionId } });
}

export async function applyVaultAiPolish(
  documentId: string,
  expectedBody: string,
  newBody: string,
  candidateId: string | null,
  aiJobId: string | null = null
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("apply_ai_polish", {
    input: { documentId, expectedBody, newBody, candidateId, aiJobId }
  });
  return toThoughtDocument(document);
}

export async function acknowledgeVaultPolishCandidate(
  documentId: string,
  candidateId: string,
  aiJobId: string | null = null
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("acknowledge_polish_candidate", {
    input: { documentId, candidateId, aiJobId }
  });
  return toThoughtDocument(document);
}

export async function saveVaultPolishCandidate(
  input: SavePolishCandidateInput
): Promise<PolishCandidate> {
  return invoke<PolishCandidate>("save_polish_candidate", { input });
}

export async function getPendingVaultPolishCandidate(
  documentId: string
): Promise<PolishCandidate | null> {
  return invoke<PolishCandidate | null>("get_pending_polish_candidate", {
    input: { id: documentId }
  });
}

export async function getLatestAppliedVaultPolishCandidate(
  documentId: string
): Promise<PolishCandidate | null> {
  return invoke<PolishCandidate | null>("get_latest_applied_polish_candidate", {
    input: { id: documentId }
  });
}

export async function reapplyVaultPolishCandidate(
  candidateId: string,
  newBody: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("reapply_polish_candidate", {
    input: { candidateId, newBody }
  });
  return toThoughtDocument(document);
}

export async function discardVaultPolishCandidate(candidateId: string): Promise<boolean> {
  return invoke<boolean>("discard_polish_candidate", { input: { id: candidateId } });
}

export async function saveVaultDocumentViewState(
  documentId: string,
  viewState: Pick<DocumentViewState, "anchor" | "head" | "scrollTop">
): Promise<DocumentViewState> {
  return invoke<DocumentViewState>("save_document_view_state", {
    input: { documentId, ...viewState }
  });
}

export async function trashVaultDocument(id: string): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("trash_document", { input: { id } });
  return toThoughtDocument(document);
}

export async function retainVaultDocument(id: string): Promise<ThoughtDocument> {
  return toThoughtDocument(await invoke<StoredDocumentDto>("retain_document", { input: { id } }));
}

export async function restoreTrashedVaultDocument(id: string): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("restore_trashed_document", { input: { id } });
  return toThoughtDocument(document);
}

export async function restoreTrashedVaultDocumentsChecked(
  documents: CheckedTrashDocumentVersion[]
): Promise<ThoughtDocument[]> {
  const restored = await invoke<StoredDocumentDto[]>("restore_trashed_documents_checked", {
    input: { documents }
  });
  return restored.map(toThoughtDocument);
}

export async function retrashVaultDocumentsChecked(
  documents: CheckedTrashDocumentVersion[]
): Promise<ThoughtDocument[]> {
  const trashed = await invoke<StoredDocumentDto[]>("retrash_documents_checked", {
    input: { documents }
  });
  return trashed.map(toThoughtDocument);
}

export async function permanentlyDeleteTrashedVaultDocument(
  id: string
): Promise<PermanentDeleteReceipt> {
  return invoke<PermanentDeleteReceipt>("permanently_delete_trashed_document", {
    input: { id }
  });
}

export async function listDocumentRevisions(documentId: string): Promise<RevisionEntry[]> {
  return invoke<RevisionEntry[]>("list_revisions", { input: { id: documentId } });
}

export async function restoreDocumentRevision(
  documentId: string,
  revisionId: string,
  expectedBody: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("restore_revision", {
    input: { documentId, revisionId, expectedBody }
  });
  return toThoughtDocument(document);
}

export async function listDocumentTitleRevisions(
  documentId: string
): Promise<TitleRevisionEntry[]> {
  return invoke<TitleRevisionEntry[]>("list_title_revisions", { input: { id: documentId } });
}

export async function restoreDocumentTitleRevision(
  documentId: string,
  revisionId: string
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("restore_title_revision", {
    input: { documentId, revisionId }
  });
  return toThoughtDocument(document);
}

export async function runScheduledBackup(): Promise<ScheduledBackupResult> {
  return invoke<ScheduledBackupResult>("run_scheduled_backup");
}

export async function createManualBackup(): Promise<BackupRecord> {
  return invoke<BackupRecord>("create_manual_backup");
}

export async function listBackups(): Promise<BackupRecord[]> {
  return invoke<BackupRecord[]>("list_backups");
}

export async function runRestoreDrill(backupId: string): Promise<RestoreDrillResult> {
  return invoke<RestoreDrillResult>("run_restore_drill", { input: { id: backupId } });
}

export async function openBackupDirectory(): Promise<string> {
  return invoke<string>("open_backup_directory");
}

export async function importTextFiles(
  folderId: string,
  allowDuplicates: boolean
): Promise<ImportReport> {
  return invoke<ImportReport>("import_text_files", {
    input: { folderId, allowDuplicates }
  });
}

export async function importTextFolder(
  parentFolderId: string | null,
  allowDuplicates: boolean
): Promise<ImportReport> {
  return invoke<ImportReport>("import_text_folder", {
    input: { parentFolderId, allowDuplicates }
  });
}

export async function importDocxFiles(
  folderId: string,
  allowDuplicates: boolean
): Promise<DocxImportReport> {
  return invoke<DocxImportReport>("import_docx_files", {
    input: { folderId, allowDuplicates }
  });
}

export async function exportDocumentMarkdown(
  documentId: string, convertExtensions = true, includeSetAside = false
): Promise<ExportMarkdownReport> {
  return invoke<ExportMarkdownReport>("export_document_markdown", {
    input: { documentId, convertExtensions, includeSetAside }
  });
}

export async function exportDocumentsMarkdown(
  documentIds: string[], convertExtensions = true, includeSetAside = false
): Promise<ExportMarkdownBatchReport> {
  return invoke<ExportMarkdownBatchReport>("export_documents_markdown", {
    input: { documentIds, convertExtensions, includeSetAside }
  });
}

export async function exportMarkdownScope(
  scope: MarkdownExportScope, convertExtensions = true, includeSetAside = false
): Promise<ExportMarkdownScopeReport> {
  return invoke<ExportMarkdownScopeReport>("export_markdown_scope", {
    input: { kind: scope.kind, id: "id" in scope ? scope.id : undefined, convertExtensions, includeSetAside }
  });
}

export async function listVaultAiQueue(): Promise<AiQueueSnapshot> {
  return invoke<AiQueueSnapshot>("list_ai_queue");
}

export async function deleteVaultAiQueueHistory(
  jobIds: string[]
): Promise<DeleteAiQueueHistoryReceipt> {
  return invoke<DeleteAiQueueHistoryReceipt>("delete_ai_queue_history", {
    input: { jobIds }
  });
}

export async function recoverInterruptedVaultAiJobs(): Promise<number> {
  return invoke<number>("recover_interrupted_ai_jobs");
}

export async function enqueueVaultAiJobs(
  documentIds: string[],
  tasks: AiJobTaskRequest[],
  source: "manual" | "import",
  executionMode: AiBatchExecutionMode
): Promise<EnqueueAiJobsReceipt> {
  return invoke<EnqueueAiJobsReceipt>("enqueue_ai_jobs", {
    input: { documentIds, tasks, source, executionMode }
  });
}

export async function setVaultAiQueuePaused(paused: boolean): Promise<AiQueueSnapshot> {
  return invoke<AiQueueSnapshot>("set_ai_queue_paused", { input: { paused } });
}

export async function releaseVaultAiBatch(batchId: string): Promise<AiQueueSnapshot> {
  return invoke<AiQueueSnapshot>("release_ai_batch", { input: { batchId } });
}

export async function claimNextVaultAiJob(): Promise<ClaimedAiJob | null> {
  const claimed = await invoke<ClaimedAiJobDto | null>("claim_next_ai_job");
  return claimed
      ? { ...claimed, document: toThoughtDocument(claimed.document) }
    : null;
}

export async function completeVaultAiJob(
  id: string,
  attemptCount: number,
  result: Record<string, unknown>
): Promise<AiJob> {
  return invoke<AiJob>("complete_ai_job", { input: { id, attemptCount, result } });
}

export async function failVaultAiJob(
  id: string,
  attemptCount: number,
  error: string,
  cancelled = false
): Promise<AiJob> {
  return invoke<AiJob>("fail_ai_job", { input: { id, attemptCount, error: sourceMessage(error), ...(cancelled ? { cancelled } : {}) } });
}

export async function retryVaultAiJob(id: string): Promise<AiJob> {
  return invoke<AiJob>("retry_ai_job", { input: { id } });
}

export async function skipVaultAiJob(id: string): Promise<AiJob> {
  return invoke<AiJob>("skip_ai_job", { input: { id } });
}

export async function resolveVaultAiJob(
  id: string,
  outcome: "applied" | "rejected"
): Promise<AiJob> {
  return invoke<AiJob>("resolve_ai_job", { input: { id, outcome } });
}

export async function applyVaultQueuedAiTitle(
  jobId: string,
  title: string,
  force = false
): Promise<ThoughtDocument> {
  const document = await invoke<StoredDocumentDto>("apply_ai_title_job", {
    input: { jobId, title, force }
  });
  return toThoughtDocument(document);
}
