export type DatasetSize = 400 | 1000 | 10000;

export type ViewMode = "single" | "flow";
export type DocumentSortMode = "manual" | "updated" | "created" | "title";

export type SaveState = "draft" | "pending" | "saving" | "saved" | "error" | "conflict";
export type DocumentStatus = "inbox" | "organized" | "trashed";
export type DocumentType =
  | "未分类"
  | "独立原创故事"
  | "二次创作"
  | "续作"
  | "灵感碎片"
  | "资料";

export interface ThoughtFolder {
  id: string;
  name: string;
  accent: string;
  parentId: string | null;
  rank: string;
  sortMode: DocumentSortMode;
  treeRank?: number;
  createdAt?: number;
  updatedAt?: number;
}

export interface DeleteFolderReceipt {
  id: string;
  movedDocumentCount: number;
}

export interface DocumentViewState {
  documentId: string;
  anchor: number;
  head: number;
  scrollTop: number;
  /** Window-owned visible body position; pixels remain the legacy fallback. */
  scrollAnchor?: EditorScrollAnchor;
  updatedAt: number;
}

export interface EditorScrollAnchor {
  position: number;
  offset: number;
  image?: boolean;
  imageRatio?: number;
}

export interface ThoughtDocument {
  /** Explicit visibility of a newly created, never-input draft. Older DTOs are visible. */
  draftVisible?: boolean;
  /** Authoritative first-session eligibility; not a dirty/saved indicator. */
  temporaryDraft?: boolean;
  id: string;
  title: string;
  proposedTitle?: string | null;
  titleOrigin?: "temporary" | "ai" | "manual";
  titleLocked?: boolean;
  body: string;
  folderId: string;
  kind: string;
  typeLocked?: boolean;
  seriesName?: string;
  seriesLocked?: boolean;
  tags: string[];
  status?: DocumentStatus;
  updatedLabel: string;
  /** Pending input display only; never used as the authoritative conflict timestamp. */
  displayModifiedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  sequence: number;
  treeRank?: number;
  isDraft?: boolean;
  viewState: DocumentViewState;
}

export interface BatchReplaceDocumentInput {
  documentId: string;
  expectedBody: string;
  newBody: string;
}

export interface BatchReplaceDocumentReceipt {
  documentId: string;
  updatedAt: number;
}

export interface BatchReplaceDocumentsReceipt {
  documentCount: number;
  documents: BatchReplaceDocumentReceipt[];
}

export interface ReorderDocumentsReceipt {
  folderId: string;
  documentCount: number;
}

export interface ReorderFoldersReceipt {
  parentId: string | null;
  folderCount: number;
}

export type LibraryTreeItemKind = "document" | "folder";

export interface LibraryTreeItemRef {
  kind: LibraryTreeItemKind;
  id: string;
}

export interface MoveLibraryTreeItemReceipt {
  itemKind: LibraryTreeItemKind;
  itemId: string;
  sourceParentId: string | null;
  targetParentId: string | null;
  targetItemCount: number;
}

export interface LibraryTreeScopeSnapshot {
  parentId: string | null;
  sortMode: DocumentSortMode;
  orderedItems: LibraryTreeItemRef[];
}

export interface UndoLibraryTreeScopesInput {
  expectedScopes: LibraryTreeScopeSnapshot[];
  restoreScopes: LibraryTreeScopeSnapshot[];
}

export interface UndoLibraryTreeScopesReceipt {
  restoredScopeCount: number;
}

export type DocumentMoveSpace = "library" | "aggregate";

export interface MoveDocumentsInput {
  space: DocumentMoveSpace;
  documents: { id: string; expectedParentId: string }[];
  targetFolderId: string;
  orderedItems?: LibraryTreeItemRef[];
}

export interface UndoDocumentMoveInput extends UndoLibraryTreeScopesInput {
  space: DocumentMoveSpace;
}

export interface MoveDocumentsReceipt {
  documentIds: string[];
  undo: UndoDocumentMoveInput;
}

export interface UndoFolderRenameInput {
  folderId: string;
  expectedName: string;
  expectedParentId: string | null;
  expectedUpdatedAt: number;
  restoreName: string;
}

export interface UndoDocumentTitleInput {
  documentId: string;
  expectedTitle: string;
  expectedTitleOrigin: "temporary" | "ai" | "manual";
  expectedTitleLocked: boolean;
  expectedUpdatedAt: number;
  restoreTitle: string;
  restoreTitleOrigin: "temporary" | "ai" | "manual";
  restoreTitleLocked: boolean;
}

export interface UndoCreatedFolderInput {
  folderId: string;
  expectedName: string;
  expectedParentId: string | null;
  expectedUpdatedAt: number;
}

export interface UndoCreatedFolderReceipt {
  folderId: string;
  expectedParentScope: LibraryTreeScopeSnapshot;
}

export interface RecreateFolderSnapshot {
  id: string;
  name: string;
  parentId: string | null;
  sortMode: DocumentSortMode;
  treeRank: number;
  createdAt: number;
}

export interface RedoCreatedFolderInput {
  folder: RecreateFolderSnapshot;
  expectedParentScope: LibraryTreeScopeSnapshot;
}

export interface CheckedTrashDocumentVersion {
  documentId: string;
  expectedUpdatedAt: number;
}

export type SavedCollectionSourceKind = "folder" | "tag";

export interface SavedCollection {
  id: string;
  name: string;
  sourceKind: SavedCollectionSourceKind;
  sourceId: string | null;
  sourceLabel: string;
  sourceAvailable: boolean;
  sortMode: DocumentSortMode;
  orderedDocumentIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface ReorderCollectionDocumentsReceipt {
  collectionId: string;
  documentCount: number;
}

export interface AggregateSettings {
  capacityLimit: number;
  activeFolderId: string | null;
  rootSortMode: DocumentSortMode;
  updatedAt: number;
}

export interface AggregateFolder {
  id: string;
  parentId: string | null;
  name: string;
  sortMode: DocumentSortMode;
  treeRank: number;
  directDocumentCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface AggregateMembership {
  documentId: string;
  folderId: string;
  treeRank: number;
  createdAt: number;
  updatedAt: number;
}

export interface AggregateSnapshot {
  rootId: "aggregate-root";
  rootName: "总集";
  settings: AggregateSettings;
  folders: AggregateFolder[];
  memberships: AggregateMembership[];
}

export interface AggregateAssignmentReceipt {
  documentId: string;
  folderId: string;
  previousFolderId: string | null;
  createdFolder: boolean;
  changed: boolean;
}

export interface DeleteAggregateFolderReceipt {
  id: string;
  removedFolderCount: number;
  removedMembershipCount: number;
}

export type DocumentRelationType = "sequel_of" | "derived_from" | "related_to";
export type DocumentRelationDirection = "outgoing" | "incoming" | "mutual";

export interface DocumentRelation {
  id: string;
  fromDocumentId: string;
  toDocumentId: string;
  relationType: DocumentRelationType;
  direction: DocumentRelationDirection;
  relatedDocumentId: string;
  relatedTitle: string;
  relatedStatus: DocumentStatus;
  createdAt: number;
}

export interface FlowViewAnchor {
  documentId: string;
  anchorOffset: number;
  bodyAnchor?: EditorScrollAnchor;
}

export interface FolderFlowViewState extends FlowViewAnchor {
  folderId: string;
  updatedAt: number;
}

export interface DocumentSaveStatus {
  state: SaveState;
  message?: string;
}

export interface VaultInfo {
  path: string;
  manifestVersion: number;
  schemaVersion: number;
  vaultId: string;
  name: string;
  documentCount: number;
}

export interface RevisionEntry {
  id: string;
  documentId: string;
  createdAt: number;
  reason: "periodic" | "beforeTrash" | "beforeRestore" | string;
  title: string;
  body: string;
  kind: string;
  folderId: string;
  occurrences: RevisionOccurrence[];
}

export interface RevisionOccurrence {
  id: string;
  createdAt: number;
  reason: string;
  title: string;
  kind: string;
  folderId: string;
}

export interface PermanentDeleteReceipt {
  documentId: string;
  deletedAssetCount: number;
  retainedSharedAssetCount: number;
  assetCleanupWarning: string | null;
}

export interface TitleRevisionEntry {
  id: string;
  documentId: string;
  createdAt: number;
  reason: "beforeAiTitle" | "beforeManualTitle" | "beforeTitleRestore" | string;
  title: string;
}

export type BackupKind = "daily" | "weekly" | "manual" | "migration";

export interface BackupRecord {
  missingAssets?: Array<{ relativePath: string; reason: string }>;
  id: string;
  kind: BackupKind;
  createdAt: number;
  periodKey: number;
  fileName: string;
  sizeBytes: number;
  documentCount: number;
  schemaVersion: number;
  databaseSha256: string;
  assetDirectory: string | null;
  assetCount: number;
  assetSizeBytes: number;
  assetManifestSha256: string | null;
}

export interface ScheduledBackupResult {
  created: BackupRecord[];
  prunedCount: number;
  warning: string | null;
}

export interface RestoreDrillResult {
  complete?: boolean;
  backupId: string;
  valid: boolean;
  message: string;
  documentCount: number | null;
  schemaVersion: number | null;
}

export type ImportItemStatus = "imported" | "duplicate" | "empty" | "unsupported" | "failed";

export interface TimestampPreservationReport {
  createdAt: number;
  modifiedAt: number;
  creationTimePreserved: boolean;
  modificationTimePreserved: boolean;
  message: string | null;
}

export interface ImportItemReport {
  sourcePath: string;
  relativePath: string | null;
  fileName: string;
  sourceKind: string;
  status: ImportItemStatus;
  encoding: string | null;
  documentId: string | null;
  message: string | null;
  timestamps: TimestampPreservationReport | null;
}

export interface ImportedFolderReport {
  sourcePath: string;
  relativePath: string;
  folderId: string;
  name: string;
}

export interface ImportReport {
  cancelled: boolean;
  batchId: string | null;
  aggregateFolderId: string | null;
  aggregateFolderName: string | null;
  batchReused: boolean;
  batchStartedAt: number | null;
  batchReuseExpiresAt: number | null;
  aggregateError: string | null;
  importedDocumentIds: string[];
  sourceRoot: string | null;
  rootFolderId: string | null;
  selectedCount: number;
  importedCount: number;
  duplicateCount: number;
  emptyCount: number;
  unsupportedCount: number;
  failedCount: number;
  totalBytes: number;
  elapsedMs: number;
  createdFolders: ImportedFolderReport[];
  items: ImportItemReport[];
}

export interface DocxImportItemReport {
  sourcePath: string;
  fileName: string;
  status: ImportItemStatus;
  documentId: string | null;
  message: string | null;
  characterCount: number;
  paragraphCount: number;
  headingCount: number;
  ignoredImageCount: number;
  timestamps: TimestampPreservationReport | null;
}

export interface DocxImportReport {
  cancelled: boolean;
  batchId: string | null;
  aggregateFolderId: string | null;
  aggregateFolderName: string | null;
  batchReused: boolean;
  batchStartedAt: number | null;
  batchReuseExpiresAt: number | null;
  aggregateError: string | null;
  importedDocumentIds: string[];
  selectedCount: number;
  importedCount: number;
  duplicateCount: number;
  emptyCount: number;
  failedCount: number;
  totalBytes: number;
  totalCharacters: number;
  totalParagraphs: number;
  totalHeadings: number;
  ignoredImageCount: number;
  elapsedMs: number;
  items: DocxImportItemReport[];
}

export interface ExportMarkdownReport {
  compatibilityNotes?: string[];
  externalFileCount?: number;
  cancelled: boolean;
  path: string | null;
  sizeBytes: number;
  assetCount: number;
  assetDirectory: string | null;
  timestamps: TimestampPreservationReport | null;
}

export interface ExportMarkdownBatchItem {
  documentId: string;
  title: string;
  status: "exported" | "failed";
  path: string | null;
  message: string | null;
}

export interface ExportMarkdownBatchReport {
  cancelled: boolean;
  selectedCount: number;
  exportedCount: number;
  failedCount: number;
  directory: string | null;
  items: ExportMarkdownBatchItem[];
}

export type MarkdownExportScope =
  | { kind: "library"; id?: never }
  | { kind: "folder"; id: string }
  | { kind: "aggregate"; id: string | null }
  | { kind: "tag"; id: string };

export interface ExportMarkdownScopeItem {
  documentId: string;
  title: string;
  status: "exported" | "failed";
  path: string | null;
  relativePath: string | null;
  message: string | null;
}

export interface ExportMarkdownScopeReport {
  cancelled: boolean;
  scopeKind: MarkdownExportScope["kind"];
  scopeLabel: string;
  selectedCount: number;
  exportedCount: number;
  failedCount: number;
  createdDirectoryCount: number;
  rootDirectory: string | null;
  directoryIssues: string[];
  items: ExportMarkdownScopeItem[];
}

export interface ImageAsset {
  id: string;
  sha256: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: number;
}

export type AiConnectionState = "unchecked" | "checking" | "connected" | "error";
export type PolishStrength = "minimal" | "light" | "balanced";
export type AiProvider = "ollama" | "openai" | "gemini" | "claude";
export type CloudAiProvider = Exclude<AiProvider, "ollama">;
export type AiReasoningEffort = "automatic" | "low" | "medium" | "high";
export type AiOutputVerbosity = "automatic" | "low" | "medium" | "high";

export interface AiGenerationControls {
  reasoningEffort: AiReasoningEffort;
  outputVerbosity: AiOutputVerbosity;
}

export interface AiTaskInstructions {
  title: string;
  polish: string;
  organization: string;
}

export interface AiPromptSnapshot {
  coreVersion: string;
  taskInstruction: string;
}

export interface OllamaSettings {
  baseUrl: string;
  titleProvider: AiProvider;
  titleModel: string;
  polishProvider: AiProvider;
  polishModel: string;
  organizationProvider: AiProvider;
  organizationModel: string;
  titleControls: AiGenerationControls;
  polishControls: AiGenerationControls;
  organizationControls: AiGenerationControls;
  embeddingModel: string;
  semanticSearchEnabled: boolean;
  polishStrength: PolishStrength;
  taskInstructions: AiTaskInstructions;
  protectedTerms: string;
}

export interface OllamaModel {
  name: string;
  size: number;
  parameterSize: string | null;
  quantizationLevel: string | null;
  capabilities: string[];
}

export interface AiProviderModel {
  name: string;
  displayName: string | null;
}

export interface CloudCredentialStatus {
  provider: CloudAiProvider;
  configured: boolean;
}

export interface TitleCandidate {
  title: string;
  reason: string;
  confidence: number;
  model: string;
  elapsedMs: number;
  inputTruncated: boolean;
}

export interface PolishProposal {
  revisedText: string;
  summary: string;
  confidence: number;
  model: string;
  elapsedMs: number;
}

export interface OrganizationProposal {
  documentType: DocumentType;
  seriesName: string | null;
  tags: string[];
  reason: string;
  confidence: number;
  model: string;
  elapsedMs: number;
  inputTruncated: boolean;
}

export interface EmbeddingIndexStatus {
  nextAttemptAt?: number | null;
  totalDocumentCount: number;
  indexedDocumentCount: number;
  outdatedDocumentCount: number;
  expectedChunkCount: number;
  chunkCount: number;
  storedChunkCount: number;
  dimensions: number | null;
  lastIndexedAt: number | null;
  storedModels: string[];
  maintenanceState: "idle" | "updating" | "up_to_date" | "updated" | "failed";
  lastCheckedLocalDate: string | null;
  lastMaintenanceError: string | null;
  indexCoreVersion: number;
  successfulCoreVersion: number;
}

export interface EmbeddingIndexReport {
  deferred?: boolean;
  model: string;
  documentCount: number;
  chunkCount: number;
  dimensions: number;
  elapsedMs: number;
}

export interface DailyEmbeddingMaintenanceReport {
  outcome: "alreadyChecked" | "alreadyRunning" | "upToDate" | "updated" | "failed" | "deferred";
  rebuilt: boolean;
  status: EmbeddingIndexStatus | null;
  maintenanceState: EmbeddingIndexStatus["maintenanceState"];
  notice: string | null;
}

export interface DeleteEmbeddingIndexReport {
  deletedChunkCount: number;
}

export interface SemanticSearchHit {
  documentId: string;
  score: number;
  snippet: string;
  startOffset: number;
  endOffset: number;
}

export interface PolishCandidate extends PolishProposal {
  id: string;
  documentId: string;
  createdAt: number;
  status: "pending" | "applied" | "rejected" | "superseded";
  provider: AiProvider;
  polishStrength: PolishStrength;
  originalBody: string;
  originalText: string;
  selectionStart: number;
  selectionEnd: number;
  appliedBody: string | null;
  resolvedAt: number | null;
  aiJobId?: string | null;
}

export type SavePolishCandidateInput = Pick<
  PolishCandidate,
  | "id"
  | "documentId"
  | "originalBody"
  | "originalText"
  | "revisedText"
  | "selectionStart"
  | "selectionEnd"
  | "summary"
  | "confidence"
  | "provider"
  | "model"
  | "polishStrength"
  | "elapsedMs"
> & { aiJobId?: string | null; aiJobAttemptCount?: number | null };

export interface ManualOrganizationInput {
  documentId: string;
  documentType: DocumentType;
  typeLocked: boolean;
  seriesName: string;
  seriesLocked: boolean;
  tags: string[];
}

export interface AiOrganizationInput {
  documentId: string;
  expectedUpdatedAt: number;
  expectedSnapshotToken: string;
  documentType: DocumentType | null;
  seriesName: string | null;
  tags: string[];
  aiJobId?: string | null;
  force?: boolean;
}

export interface AiOrganizationPreparation {
  document: ThoughtDocument;
  snapshotToken: string;
}

export interface OrganizationTagSnapshot {
  name: string;
  source: "manual" | "ai";
  locked: boolean;
}

export interface OrganizationRevisionEntry {
  id: string;
  documentId: string;
  createdAt: number;
  reason: string;
  documentType: DocumentType;
  typeLocked: boolean;
  seriesName: string;
  seriesLocked: boolean;
  tags: OrganizationTagSnapshot[];
}

export interface StoredTag {
  id: string;
  name: string;
  aliases: string[];
  documentCount: number;
}

export interface EditorRevealRequest {
  documentId: string;
  anchor: number;
  head: number;
  requestId: number;
  sourceBody?: string;
  onStale?: () => void;
}

export interface TagMergeRevisionEntry {
  id: string;
  createdAt: number;
  sourceName: string;
  targetName: string;
  affectedDocumentCount: number;
  status: "active" | "undone";
  undoneAt: number | null;
}

export type AiJobKind = "title" | "polish" | "organization";
export type AiBatchExecutionMode = "continuous" | "review_gated";
export type AiJobStatus =
  | "queued"
  | "running"
  | "awaiting_review"
  | "applied"
  | "rejected"
  | "failed"
  | "skipped";

export interface AiJobTaskRequest {
  kind: AiJobKind;
  provider: AiProvider;
  model: string;
  options: Record<string, unknown>;
}

export type AiModelSelection = Pick<AiJobTaskRequest, "provider" | "model">;
export type AiTaskModelChoices = Partial<Record<AiJobKind, AiModelSelection>>;

export interface AiJob {
  id: string;
  batchId: string;
  documentId: string;
  documentTitle: string;
  documentRank: number;
  taskRank: number;
  kind: AiJobKind;
  status: AiJobStatus;
  provider: AiProvider;
  model: string;
  options: Record<string, unknown>;
  sourceContentHash: string | null;
  sourceUpdatedAt: number | null;
  sourceTitle: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  attemptCount: number;
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
  batchExecutionMode: AiBatchExecutionMode;
}

export interface AiQueueSnapshot {
  paused: boolean;
  jobs: AiJob[];
}

export interface EnqueueAiJobsReceipt {
  batchId: string | null;
  requestedJobCount: number;
  createdJobCount: number;
  duplicateJobCount: number;
}

export type AiQueueHistoryStatus = Extract<AiJobStatus, "applied" | "rejected" | "skipped">;

export interface DeleteAiQueueHistoryReceipt {
  deletedJobCount: number;
  deletedBatchCount: number;
  discardedPolishCandidateCount: number;
}

export interface ClaimedAiJob {
  libraryId: string;
  sideBody?: string;
  /** Where `sideBody` shows passages of the manuscript. */
  sidePassages?: { from: number; to: number }[];
  job: AiJob;
  document: ThoughtDocument;
}

export interface AiBatchPreferences {
  title: boolean;
  polish: boolean;
  organization: boolean;
  executionMode: AiBatchExecutionMode;
}
