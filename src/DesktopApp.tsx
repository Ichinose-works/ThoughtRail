import { invoke, sourceMessage } from "./services/ipc";
import { untranslated } from "./i18n/runtime";
import { shownTitle, storedTitle } from "./utils/documentDisplayTitle";
import { PrivateVaultPanel } from "./components/PrivateVaultPanel";
import { settlePrivateEditor } from "./services/privatePanel";
import { settleSideDrafts as settlePrivateOwnerDrafts } from "./services/sideDrafts";
import { lazy, Suspense } from "react";
import type { ManualAcceptance } from "./dev/manualAcceptance";
import { useProposedTitles } from "./hooks/useProposedTitles";
import { useLibraryTitleRun } from "./hooks/useLibraryTitleRun";
import { LibraryTitleRunPanel } from "./components/LibraryTitleRunPanel";
import { EditorBodyMenu } from "./components/EditorBodyMenu";
import type { UndoDocumentTitleInput } from "./types";
import { flushLabelEdits } from "./services/labelEdits";
import { workspaceContentPainted } from "./services/windowSessions";
import { DocumentNavigationHistory, type DocumentVisit } from "./utils/documentNavigation";
import { useWarningDismissals, type AppWarning } from "./hooks/useWarningDismissals";
import { WarningNotices } from "./components/WarningNotices";
import { captureEditorScrollAnchor, editorWithin } from "./utils/editorScrollAnchor";
import { resetSearchHit } from "./searchHit";
import { useOrganization } from "./hooks/useOrganization";
import type { OrganizationRequest } from "./services/organization";
import { startupPresentation, type StartupWindowOptions } from "./utils/startupPresentation";
import { AI_JOB_KIND_LABELS, AI_TASKS } from "./utils/aiQueue";
import { OperationNotice, useOperationNotice } from "./components/OperationNotice";
import { FileReferenceDialog } from "./components/FileReferenceDialog";
import { SideDraftPanel } from "./components/SideDraftPanel";
import { SideAiContext, SideAiReview, sideAiTarget } from "./components/SideDraftAiMenu";
import { DEFAULT_SIDE_DRAFT_WIDTH, useSideDraftLayout } from "./hooks/useSideDraftLayout";
import { settleSideDrafts } from "./services/sideDrafts";
import { restoreRanges, showPassages, storedHiddenRanges, visibleBody, withoutRanges } from "./services/passages";
import { ResourceObjectMenu } from "./components/ResourceObjectMenu";
import { insertFileReference } from "./fileReferenceExtensions";
import { dispatchEditorSearchRequest } from "./utils/editorSearch";
import { registerParagraphWorkspace } from "./paragraphReferences";
import { waitForFileReferenceOperations, scheduleResourceCleanup } from "./services/fileSnapshots";
import { canOpenAiTask, captureQueuedPolishSelection, latestDocumentTask, queuedPolishSelection } from "./utils/aiToolbarQueue";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { useOpenDocumentLeases } from "./hooks/useOpenDocumentLeases";
import { useWindowSession } from "./hooks/useWindowSession";
import { windowCloseMode, commitWindowClose, cancelWindowSessionClose, closeAllWindows, type WindowSessionPayload } from "./services/windowSessions";
import { cancelDocumentWindowClose, closeDocumentTab, registerWindowDocuments, replaceWindowDocument, stageDocumentWindowClose } from "./services/documentLifecycle";
import { useCloseTabShortcut } from "./hooks/useCloseTabShortcut";
import { useCycleTabShortcut } from "./hooks/useCycleTabShortcut";
import { TitleNamingTools } from "./components/TitleNamingTools";
import { AiSettingsDialog } from "./components/AiSettingsDialog";
import { SettingsGroup, ToggleRow } from "./components/SettingsRows";
import { useAiModelMenus } from "./hooks/useAiModelMenus";
import { AiQueueDialog } from "./components/AiQueueDialog";
import { AppSettingsDialog, type AppSettingsSection, settingsFitsTwoPanes } from "./components/AppSettingsDialog";
import { DiagnosticMarkDialog } from "./components/DiagnosticMarkDialog";
import { setDiagnosticLibrarySize } from "./services/diagnostics";
import { LibrarySettingsTransfer } from "./components/LibrarySettingsTransfer";
import { recoverLibrarySettingsImport } from "./services/librarySettingsTransfer";
import { BackupDialog } from "./components/BackupDialog";
import { BatchTagDialog } from "./components/BatchTagDialog";
import { adoptableProposals, ProposedTitleReviewDialog, unchangedSinceShown, type AdoptionResult } from "./components/ProposedTitleReviewDialog";
import { useScrolledEdge } from "./hooks/useScrolledEdge";
import { PanelToggle } from "./components/PanelToggle";
import { FlowSwitch } from "./components/FlowSwitch";
import { DocumentTabs, flowTabId, flowTabPlace } from "./components/DocumentTabs";
import { command, ContextActionMenu } from "./components/ContextActionMenu";
import { ExcerptHandle } from "./components/ExcerptHandle";
import { DEFAULT_EDITOR_DISPLAY_PREFERENCES, QUICK_TOOLBAR_ITEMS, type QuickToolbarItem } from "./utils/editorDisplayPreferences";
import { WindowLoading } from "./components/WindowLoading";
import { EditorDisplayDialog } from "./components/EditorDisplayDialog";
import { WritingSettings } from "./components/WritingSettings";
import { AggregateMergeDialog } from "./components/AggregateMergeDialog";
import { FLOW_SORT_LABELS as SORT_MODE_LABELS, FlowTab, FlowView, type FlowNavigationRequest } from "./components/FlowView";
import { Icon } from "./components/Icon";
import { summarizeAiProblems } from "./components/WarningNotices";
import { QuickPairPicker } from "./components/QuickDocumentPair";
import { useWindowCount } from "./hooks/useWindowCount";
import { useQuietWhileTyping } from "./hooks/useQuietWhileTyping";
import { useToolbarOverflow } from "./hooks/useToolbarOverflow";
import { canPairDocument, type QuickDocumentPair } from "./utils/quickDocumentPair";
import { FlowSearchPanel } from "./components/FlowSearchPanel";
import { DocumentHistory } from "./components/HistoryView";
import { LibrarySwitchDialog } from "./components/LibrarySwitchDialog";
import { DocumentInfoPanel, organizationOf } from "./components/DocumentInfoPanel";
import { editTagsInPlace } from "./components/DocumentLabels";
import { useKnownTags } from "./components/TagField";
import { CommandPalette, type PaletteCommand } from "./components/CommandPalette";
import { OrganizationSuggestionDialog } from "./components/OrganizationSuggestionDialog";
import { PolishSuggestionDialog } from "./components/PolishSuggestionDialog";
import { SaveConflictAlert } from "./components/SaveConflictAlert";
import { SaveFailureAlert } from "./components/SaveFailureAlert";
import { ShortcutSettingsDialog } from "./components/ShortcutSettingsDialog";
import { Sidebar } from "./components/Sidebar";
import { SidebarExpansionSession, publishSidebarWindowSeed, receiveSidebarWindowSeed } from "./utils/sidebarExpansionPreferences";
import { documentFolderPath, resolveCreationFolder, documentFolderNames } from "./utils/documentCreation";
import { SidebarResizeHandle } from "./components/SidebarResizeHandle";
import { SingleDocumentView } from "./components/SingleDocumentView";
import { documentDisplayTitle } from "./utils/documentDisplayTitle";
import { DocumentTitleDisplayPreference } from "./hooks/useDocumentTitleDisplay";
import { exportSummary, TransferDialog } from "./components/TransferDialog";
import { ask, AskHost, askText } from "./components/AskDialog";
import { TrashPage } from "./components/TrashPage";
import { TrashUndoToast } from "./components/TrashUndoToast";
import { useFileOperationUndoShortcut } from "./hooks/useFileOperationUndoShortcut";
import type { FolderActionInput } from "./services/folderActions";
import { TitleSuggestionDialog } from "./components/TitleSuggestionDialog";
import { TagManagerDialog } from "./components/TagManagerDialog";
import { AiToolbarMenu, WorkspaceMenu, type WorkspaceMenuItem } from "./components/ToolbarMenus";
import { WorkspaceEmptyState } from "./components/WorkspaceEmptyState";
import { AI_PROVIDER_LABELS, useLocalAi } from "./hooks/useLocalAi";
import { useAiJobQueue } from "./hooks/useAiJobQueue";
import { useAiQueueUnreadNotifications } from "./hooks/useAiQueueUnreadNotifications";
import { useVaultBackups } from "./hooks/useVaultBackups";
import { useVaultDocuments } from "./hooks/useVaultDocuments";
import { useTitleDrafts } from "./hooks/useTitleDrafts";
import { validateInlineTitle } from "./components/InlineTitleEditor";
import { FolderAccentSession } from "./utils/folderAccents";
import { useWindowSizeMemory } from "./hooks/useWindowSizeMemory";
import { useWindowDocumentTitle } from "./hooks/useWindowDocumentTitle";
import { useWorkspaceWindows } from "./hooks/useWorkspaceWindows";
import { acceptWorkspaceLayout } from "./services/workspaceOrganizer";
import { WorkspaceWindows } from "./components/WorkspaceWindows";
import {
  createLibraryInWindow,
  inspectLibraryCreationPath,
  inspectLibraryPath,
  isLibraryReadyToOpen,
  listKnownLibraries,
  normalizeLibraryName,
  pickLibraryDirectory,
  renameLibraryInWindow,
  switchLibraryInWindow,
  type LibraryCreationTargetView,
  type KnownLibraryView,
  type LibraryOpenReceipt
} from "./services/libraries";
import type {
  PointerTreeDropTarget,
  TreeReorderItem
} from "./hooks/usePointerTreeReorder";
import {
  EMPTY_AI_QUEUE_SCROLL_POSITION,
  type AiQueueScrollPosition
} from "./utils/aiQueueScroll";
import {
  deleteVaultEmbeddingIndex,
  getVaultDocument,
  listVaultDocumentRelations,
  listVaultDocuments,
  clearVaultImagePreviewUrls,
  exportDocumentMarkdown,
  exportDocumentsMarkdown,
  exportMarkdownScope,
  getVaultEmbeddingIndexStatus,
  importDocxFiles,
  importVaultImage,
  importTextFiles,
  importTextFolder,
  getPendingVaultPolishCandidate,
  listVaultImageAssets,
  prepareVaultAiOrganization,
  replaceVaultDocumentsAtomically,
  rebuildVaultEmbeddingIndex,
  saveVaultPolishCandidate,
  searchVaultSemantically
} from "./services/vault";
import {
  broadcastVaultChange,
  openWorkspaceWindow,
  type WindowLibraryContext
} from "./services/windowing";
import type {
  AiBatchPreferences,
  AiJob,
  AiProvider,
  AiOrganizationPreparation,
  ClaimedAiJob,
  DocumentViewState,
  DocumentSortMode,
  DocumentRelation,
  DocumentRelationType,
  DocxImportReport,
  EditorRevealRequest,
  EmbeddingIndexStatus,
  ExportMarkdownReport,
  ExportMarkdownScopeReport,
  FlowViewAnchor,
  ImportReport,
  ImageAsset,
  MarkdownExportScope,
  LibraryTreeItemRef,
  MoveDocumentsInput,
  DocumentMoveSpace,
  ManualOrganizationInput,
  OrganizationProposal,
  OrganizationRevisionEntry,
  PolishCandidate,
  RevisionEntry,
  SemanticSearchHit,
  TitleRevisionEntry,
  TitleCandidate,
  StoredTag,
  TagMergeRevisionEntry,
  ThoughtDocument,
  CheckedTrashDocumentVersion,
  VaultInfo,
  ViewMode
} from "./types";
import {
  bulkApplicableAiJobs,
  aiPromptSnapshotFromJob,
  buildAiJobTasks,
  generationControlsFromAiJob,
  loadAiBatchPreferences,
  loadAiQueueViewOrder,
  organizationResultFromAiJob,
  persistAiBatchPreferences,
  persistAiQueueViewOrder,
  polishCandidateIdFromAiJob,
  polishOptionsFromAiJob,
  titleCandidateFromAiJob
} from "./utils/aiQueue";
import type { AiQueueViewOrder } from "./utils/aiQueue";
import {
  EDITOR_DISPLAY_PREFERENCES_KEY,
  editorDisplayCssVariables,
  customImagePreviewPercent,
  loadEditorDisplayPreferences,
  persistEditorDisplayPreferences,
  stepEditorFontScale
} from "./utils/editorDisplayPreferences";
import {
  loadThemePreferences,
  persistThemePreferences,
  themeCssVariables,
  themePreferencesFromStorageChange
} from "./utils/themePreferences";
import {
  SHORTCUT_STORAGE_KEY,
  loadShortcutPreferences,
  loadFolderMoveShortcutBindings,
  folderMoveStorageKey,
  persistFolderMoveShortcutBindings,
  findFolderMoveShortcutBinding,
  type FolderMoveShortcutTarget,
  persistShortcutPreferences,
  previewShortcutReleasedByKeyboardEvent,
  shortcutMatchesEvent,
  type ShortcutPreferences
} from "./utils/shortcutPreferences";
import {
  filterDocumentsForView,
  type DocumentSearchMatch,
  flattenFolderTree,
  RECENT_FOLDER_ID,
  rankDocumentsForHybridSearch,
  resolveEditorReveal,
  ROOT_FOLDER_DETAIL_LABEL,
  ROOT_FOLDER_ID,
  ROOT_FOLDER_LABEL,
  tagNameFromViewId, tagViewId, publicFolderRoute
} from "./utils/library";
import { organizationPreparationMatchesDocument } from "./utils/organization";
import { IMAGE_ASSETS_MISSING_EVENT, MissingImageAssetReloader, mergeRecentImageImports, recordImageImport, type RecentImageImports } from "./utils/imageAssetList";
import { selectedDocumentsInViewOrder, toggleDocumentSelection } from "./utils/selection";
import { moveDocumentRelative, sortDocuments } from "./utils/sorting";
import { relationDisplayLabel } from "./utils/documentRelations";
import { buildSidebarFolderTree, planSidebarTreeMove } from "./utils/sidebarTree";
import { planDocumentDrop, prepareDocumentMove, documentMoveShortcutTargets } from "./utils/documentMoves";
import {
  buildDocumentReorderUndo,
  buildSidebarTreeMoveUndo
} from "./utils/libraryTreeUndo";
import {
  collectionIdFromViewId,
  collectionViewId,
  orderDocumentsForCollection
} from "./utils/collections";
import {
  AGGREGATE_ROOT_VIEW_ID,
  aggregateDocumentsForView,
  aggregateFolderIdFromViewId,
  aggregateFolderViewId,
  aggregateSortModeForView,
  isAggregateViewId,
  planAggregateTreeMove
} from "./utils/aggregate";
import {
  applyWindowDocumentViewState,
  chooseInitialWindowDocumentId,
  initializeWindowDocumentViewStates,
  neighbourTab,
  orderedDocumentTabIds,
  pinDocumentAtStart,
  appendCreatedDocument,
  remapWindowDocumentViewState,
  shouldInitializeWindowSelection,
  updateWindowDocumentViewState
} from "./utils/windowState";
import { workspaceForTargetDocument, workspaceForTargetFolder } from "./utils/workspaceRecovery";
import { useDocumentSelectionDismissal } from "./hooks/useDocumentSelectionDismissal";
import { claimProtectedWindowClose, createDeferredCleanup } from "./utils/windowClose";
import {
  libraryTransitionChangedBinding,
  runSafeLibraryTransition
} from "./utils/libraryTransition";
import {
  resolveWorkspaceEmptyState,
  type WorkspaceEmptyActionKind
} from "./utils/workspaceEmptyState";
import {
  checkedDocumentVersions,
  inverseDocumentTitleInput,
  inverseFolderRenameInput,
  recreateFolderSnapshot,
  reverseLibraryTreeUndoInput,
  shouldHandleSidebarRedo,
  shouldHandleSidebarUndo,
  undoCreatedFolderInput,
  type SidebarHistoryEntry
} from "./utils/sidebarUndo";
import {
  loadSidebarWidth,
  persistSidebarWidth
} from "./utils/sidebarWidthPreferences";
import { useEmbeddingMaintenance } from "./hooks/useEmbeddingMaintenance";
import { useBackdrop } from "./hooks/useBackdrop";
import { backdropCssVariables } from "./utils/backdrop";
import { useEditorSearchShortcuts } from "./hooks/useEditorSearchShortcuts";
import type { FlowReplacePlanItem, FlowSearchMatch } from "./utils/flowSearchReplace";

const ManualAcceptanceTools = import.meta.env.MODE === "manual-acceptance"
  ? lazy(() => import("./dev/ManualAcceptanceMenu").then(m => ({default: m.ManualAcceptanceMenu}))) : null;

export interface LibrarySwitchRequest {
  requestId: string;
  path: string;
  expectedLibraryId?: string | null;
}

interface DesktopAppProps {
  manualAcceptance?: ManualAcceptance | null;
  initialSession?: import("./services/windowSessions").WindowSessionPayload | null;
  startupOptions?: StartupWindowOptions;
  initialDocumentId?: string | null;
  initialFolderId?: string | null;
  createBlankOnOpen?: boolean;
  windowId?: string | null;
  initialVaultInfo?: VaultInfo | null;
  initialWindowLibraryContext?: WindowLibraryContext | null;
  librarySwitchRequest?: LibrarySwitchRequest | null;
  onLibrarySwitchCommitted?: (receipt: LibraryOpenReceipt) => void;
}

/** Dragging or turning on manual order replaces the order kept from last time. */
const askManualOrder = (place: string, mode: DocumentSortMode) => ask({
  title: "改用手动顺序？", detail: `${place}现在按「${SORT_MODE_LABELS[mode]}」排列。上次的手动顺序会被现在的次序替换。`, confirm: "改用"
});

export function DesktopApp({
  manualAcceptance = null,
  initialSession = null,
  startupOptions = {},
  initialDocumentId = null,
  initialFolderId = null,
  createBlankOnOpen = false,
  windowId = null,
  initialVaultInfo = null,
  initialWindowLibraryContext = null,
  librarySwitchRequest = null,
  onLibrarySwitchCommitted
}: DesktopAppProps) {
  const [sidebarExpansionSession] = useState(() => {
    const session = new SidebarExpansionSession(initialWindowLibraryContext?.libraryId ?? null, undefined, windowId);
    if (initialSession?.sidebar) session.offerInitial(initialSession.sidebar);
    return session;
  });
  const initialWorkspace = useRef(workspaceForTargetFolder(workspaceForTargetDocument(sidebarExpansionSession.initialWorkspace(), initialSession ? null : initialDocumentId), initialFolderId)).current;
  const lastOrdinaryFolderRef = useRef(initialWorkspace?.lastOrdinaryFolderId ?? initialWorkspace?.activeFolderId ?? "inbox");
  const creationFolderRef = useRef("inbox");
  const [sidebarRevealRequest, setSidebarRevealRequest] = useState<import("./components/Sidebar").SidebarRevealRequest | null>(null);
  const displayStorage = manualAcceptance?.displayStorage;
  const [initialPresentation] = useState(() => startupPresentation(startupOptions, {
    sidebarHidden: (!initialSession && Boolean(windowId || createBlankOnOpen) && loadEditorDisplayPreferences(displayStorage).newWindowSidebarHidden) || (initialWorkspace?.sidebarHidden ?? false),
    viewMode: initialDocumentId && !initialSession ? "single" : initialWorkspace?.viewMode ?? "single",
    display: initialWorkspace?.display ? { ...loadEditorDisplayPreferences(displayStorage, initialWorkspace.display),
      quickIdeaMode: initialWorkspace.display.quickIdeaMode, multiTabEnabled: initialWorkspace.display.multiTabEnabled
    } : loadEditorDisplayPreferences(displayStorage)
  }, createBlankOnOpen));
  const [sidebarHidden, setSidebarHidden] = useState(initialPresentation.sidebarHidden);
  const [sidebarWidth, setSidebarWidth] = useState(() => initialWorkspace?.sidebarWidth ?? loadSidebarWidth());
  const [viewMode, setViewMode] = useState<ViewMode>(initialPresentation.viewMode);
  const [editorDisplayPreferences, applyEditorDisplayPreferences] = useState(
    () => initialPresentation.display
  );
  const [themePreferences, setThemePreferences] = useState(loadThemePreferences);
  const backdrop = useBackdrop();
  const backdropStyle = useMemo(() => backdrop.preferences?.on && backdrop.url
    ? backdropCssVariables(backdrop.preferences, themePreferences, backdrop.url) : null,
  [backdrop.preferences, backdrop.url, themePreferences]);
  const [settingsOpen, setSettingsOpen] = useState(initialSession?.dialogs.settings ?? false);
  const [settingsSection, setSettingsSection] = useState<AppSettingsSection | null>(initialSession?.panels?.settingsSection ?? null);
  const openSemanticSettingsRef = useRef(false);
  const lastSettingsSection = useRef<AppSettingsSection>("editor");
  if (settingsSection) lastSettingsSection.current = settingsSection;
  const [settingsVisit, setSettingsVisit] = useState(0);
  useEffect(() => {
    if (!openSemanticSettingsRef.current || !settingsOpen || settingsSection !== "ai") return;
    const section = document.getElementById("semantic-index-title")?.closest("section");
    if (section) {
      openSemanticSettingsRef.current = false;
      section.scrollIntoView?.({ block: "start" });
      section.querySelector<HTMLInputElement>("input[list]")?.focus({ preventScroll: true });
    }
  }, [settingsOpen, settingsSection]);
  const [shortcutPreferences, setShortcutPreferences] = useState(loadShortcutPreferences);
  const [folderMoveBindings, setFolderMoveBindings] = useState(() =>
    loadFolderMoveShortcutBindings(initialWindowLibraryContext?.libraryId ?? ""));
  const closeWithWindowMemory = useWindowSizeMemory();
  const [singleViewPreferenceBusy, setSingleViewPreferenceBusy] = useState(false);
  const [windowActionError, setWindowActionError] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState(initialSession?.recoveredBodyCount
    ? `已在「未整理」保留 ${initialSession.recoveredBodyCount} 篇未保存正文的恢复副本，原文档保持原样。` : null);
  const windowTransitionRef = useRef(false);
  const [windowClosing, setWindowClosing] = useState(false);
  const openDocumentIdsRef = useRef<string[]>([]);
  const temporaryPreviewIdsRef = useRef<string[]>([]);
  const handledLibrarySwitchRequestRef = useRef<string | null>(null);
  const [librarySwitchOpen, setLibrarySwitchOpen] = useState(false);
  const [diagnosticMarkOpen, setDiagnosticMarkOpen] = useState(false);
  const [librarySwitchLibraries, setLibrarySwitchLibraries] = useState<KnownLibraryView[]>([]);
  const [librarySwitchLoading, setLibrarySwitchLoading] = useState(false);
  const [librarySwitchBusy, setLibrarySwitchBusy] = useState(false);
  const [librarySwitchOperation, setLibrarySwitchOperation] =
    useState<"switch" | "create" | null>(null);
  const [librarySwitchError, setLibrarySwitchError] = useState<string | null>(null);
  const [libraryCreationTarget, setLibraryCreationTarget] =
    useState<LibraryCreationTargetView | null>(null);
  const [libraryCreationName, setLibraryCreationName] = useState("");
  const [libraryCreationNameError, setLibraryCreationNameError] = useState<string | null>(null);
  const [libraryCreationPickerBusy, setLibraryCreationPickerBusy] = useState(false);
  const [libraryRenameBusy, setLibraryRenameBusy] = useState(false);
  const [libraryRenameError, setLibraryRenameError] = useState<string | null>(null);
  const [libraryRenameNotice, setLibraryRenameNotice] = useOperationNotice();
  const [conflictBusy, setConflictBusy] = useState(false);
  const [requestedFolderId, setActiveFolderId] = useState(initialFolderId ?? (createBlankOnOpen ? "inbox" : initialWorkspace?.activeFolderId ?? "inbox"));
  const [previewId, setPreviewIdState] = useState<string | null>(initialSession?.previewId ?? null);
  const [pinnedIds, setPinnedIds] = useState<string[]>(createBlankOnOpen ? [] : initialWorkspace?.pinnedIds ?? []);
  const pinnedIdsRef = useRef(pinnedIds);
  pinnedIdsRef.current = pinnedIds;
  const newDocumentRequestRef = useRef(0);
  const createdTabRequestsRef = useRef(new Map<string, number>());
  // Browsing an existing fixed tab must not replace the unrelated preview.
  const setPreviewId = useCallback((value: React.SetStateAction<string | null>) => {
    setPreviewIdState(current => typeof value === "function" ? value(current)
      : value && pinnedIdsRef.current.includes(value) ? current : value);
  }, []);
  const navigationHistory = useRef(new DocumentNavigationHistory());
  const [, refreshNavigation] = useState(0);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [windowDocumentViewStates, setWindowDocumentViewStates] = useState(
    () => new Map<string, DocumentViewState>((initialWorkspace?.documentViews ?? []).map(view => [view.documentId, view]))
  );
  const [previewGuideHeld, setPreviewGuideHeld] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState<boolean | "commands">(false);
  const [historyDocumentId, setHistoryDocumentId] = useState<string | null>(null);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [revisions, setRevisions] = useState<RevisionEntry[]>([]);
  const [titleRevisions, setTitleRevisions] = useState<TitleRevisionEntry[]>([]);
  const [organizationRevisions, setOrganizationRevisions] = useState<OrganizationRevisionEntry[]>([]);
  const [relationsTargetId, setRelationsTargetId] = useState<string | null>(null);
  const [documentRelations, setDocumentRelations] = useState<DocumentRelation[]>([]);
  const [relationsLoading, setRelationsLoading] = useState(false);
  const [relationsBusy, setRelationsBusy] = useState(false);
  const [relationsError, setRelationsError] = useState<string | null>(null);
  const [trashOpen, setTrashOpen] = useState(initialSession?.panels?.trash ?? false);
  const [transferOpen, setTransferOpen] = useState(initialSession?.dialogs.transfer ?? false);
  const lastSideEditor = useRef<{ownerId:string;editorId:string} | null>(null);
  const [transferTargetFolderId, setTransferTargetFolderId] = useState<string | null>(initialSession?.panels?.transferFolderId ?? null);
  const [transferBusy, setTransferBusy] = useState(false);
  const [transferError, setTransferError] = useState<string | null>(null);
  const transferVisibility = useRef(0);
  const [importReport, setImportReport] = useState<ImportReport | null>(null);
  const [docxImportReport, setDocxImportReport] = useState<DocxImportReport | null>(null);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [libraryExportBusy, setLibraryExportBusy] = useState(false);
  const [libraryExportReport, setLibraryExportReport] = useState<ExportMarkdownScopeReport | null>(null);
  const [libraryExportError, setLibraryExportError] = useState<string | null>(null);
  const [allowDuplicateImports, setAllowDuplicateImports] = useState(false);
  const [imageAssets, setImageAssets] = useState<ImageAsset[]>([]);
  const [imageAssetError, setImageAssetError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState(initialSession?.search.query ?? "");
  const [searchFields, setSearchFields] = useState<import("./utils/library").DocumentSearchFields>(initialSession?.search.fields ?? "all");
  const [searchWholeLibrary, setSearchWholeLibrary] = useState(initialSession?.search.wholeLibrary ?? true);
  const [fuzzySearchOverride, setFuzzySearchOverride] = useState<boolean | null>(initialSession?.search.fuzzy ?? null);
  const [folderColorRevision, setFolderColorRevision] = useState(0);
  const [semanticResult, setSemanticResult] = useState<{ key: string; hits: Array<SemanticSearchHit & { sourceBody: string }> } | null>(null);
  const [semanticSearchState, setSemanticSearchState] = useState<"idle" | "searching" | "ready" | "error">("idle");
  const [embeddingIndexStatus, setEmbeddingIndexStatus] = useState<EmbeddingIndexStatus | null>(null);
  const [embeddingIndexLoading, setEmbeddingIndexLoading] = useState(false);
  const [embeddingIndexBusy, setEmbeddingIndexBusy] = useState(false);
  const [embeddingIndexError, setEmbeddingIndexError] = useState<string | null>(null);
  const [embeddingMaintenanceNotice, setEmbeddingMaintenanceNotice] = useState<string | null>(null);
  const [embeddingIndexRevision, setEmbeddingIndexRevision] = useState(0);
  const [flowNavigation, setFlowNavigation] = useState<FlowNavigationRequest | null>(null);
  const [editorRevealRequest, setEditorRevealRequest] = useState<EditorRevealRequest | null>(null);
  const clearEditorNavigation = useCallback(() => {
    setEditorRevealRequest(null);
    setFlowNavigation(null);
  }, []);
  useEffect(() => {
    setEditorRevealRequest(current => current?.documentId === activeDocumentId ? current : null);
  }, [activeDocumentId]);
  const [flowSearchOpen, setFlowSearchOpen] = useState(false);
  const [flowReplaceExpanded, setFlowReplaceExpanded] = useState(false);
  const [flowSearchFocusRequest, setFlowSearchFocusRequest] = useState<{
    action: "find" | "replace";
    requestId: number;
  } | null>(null);
  const [flowReplaceBusy, setFlowReplaceBusy] = useState(false);
  const [flowReplaceNotice, setFlowReplaceNotice] = useOperationNotice();
  const [flowReplaceError, setFlowReplaceError] = useState<string | null>(null);
  const [documentSelectionMode, setDocumentSelectionMode] = useState(initialSession?.selection.mode ?? false);
  const [selectedDocumentIds, setSelectedDocumentIds] = useState<string[]>(initialSession?.selection.ids ?? []);
  const [batchTagDocumentIds, setBatchTagDocumentIds] = useState<string[]>([]);
  const [batchTagBusy, setBatchTagBusy] = useState(false);
  const [batchTagError, setBatchTagError] = useState<string | null>(null);
  const [selectedFlowOnly, setSelectedFlowOnly] = useState(initialSession?.selection.flowOnly ?? false);
  const [quickPair, setQuickPair] = useState<QuickDocumentPair | undefined>(initialSession?.quickPair);
  const [pairPickerOpen, setPairPickerOpen] = useState(false);
  const [quickAiMenuRequest, setQuickAiMenuRequest] = useState<{ pick?: AiJob["kind"] }>();
  const [restoringTrashId, setRestoringTrashId] = useState<string | null>(null);
  const [deletingTrashId, setDeletingTrashId] = useState<string | null>(null);
  const [trashActionError, setTrashActionError] = useState<string | null>(null);
  const folderActionBusy = useRef(false);
  const [folderActionNotice, setFolderActionNotice] = useOperationNotice();
  const [trashActionNotice, setTrashActionNotice] = useOperationNotice();
  const [sidebarUndoEntries, setSidebarUndoEntries] = useState<SidebarHistoryEntry[]>([]);
  const [sidebarRedoEntries, setSidebarRedoEntries] = useState<SidebarHistoryEntry[]>([]);
  const [sidebarUndoBusy, setSidebarUndoBusy] = useState(false);
  const [sidebarUndoToastVisible, setSidebarUndoToastVisible] = useState(false);
  const [sidebarToastAction, setSidebarToastAction] = useState<"undo" | "redo">("undo");
  const [transientSortMode, setTransientSortMode] = useState<DocumentSortMode>("updated");
  const [reorderBusy, setReorderBusy] = useState(false);
  const [reorderModeActive, setReorderModeActive] = useState(false);
  const [sortError, setSortError] = useState<string | null>(null);
  const [aiQueueOpen, setAiQueueOpen] = useState(initialSession?.dialogs.aiQueue ?? false);
  const [proposedTitleReviewOpen, setProposedTitleReviewOpen] = useState(false);
  /** Undo entry of the latest adoption from the open review list; the modal list blocks Ctrl+Alt+Z. */
  const reviewAdoptionUndo = useRef<string | null>(null);
  const aiQueueScrollPositionRef = useRef<AiQueueScrollPosition>({
    ...EMPTY_AI_QUEUE_SCROLL_POSITION
  });
  const [aiBatchPreferences, setAiBatchPreferences] = useState<AiBatchPreferences>(() =>
    loadAiBatchPreferences()
  );
  const [aiQueueViewOrder, setAiQueueViewOrder] = useState<AiQueueViewOrder>(() =>
    loadAiQueueViewOrder()
  );
  const [importAiPromptDismissed, setImportAiPromptDismissed] = useState(false);
  const [importAiQueueNotice, setImportAiQueueNotice] = useOperationNotice();
  const [aiBulkApplying, setAiBulkApplying] = useState(false);
  const [aiBulkApplyNotice, setAiBulkApplyNotice] = useOperationNotice();
  const [aiQueueFocusJobId, setAiQueueFocusJobId] = useState<string | null>(null);
  const [enqueueModelError, setEnqueueModelError] = useState<string | null>(null);
  const [manageAiInterface, setManageAiInterface] = useState<{ provider: AiProvider } | null>(null);
  const [queueReviewJobId, setQueueReviewJobId] = useState<string | null>(null);
  const [titleSuggestionOpen, setTitleSuggestionOpen] = useState(false);
  const [titleTargetId, setTitleTargetId] = useState<string | null>(null);
  const [titleCandidate, setTitleCandidate] = useState<TitleCandidate | null>(null);
  const [titleApplying, setTitleApplying] = useState(false);
  const [titleActionError, setTitleActionError] = useState<string | null>(null);
  const [titleForceApplyAvailable, setTitleForceApplyAvailable] = useState(false);
  const [organizeTargetId, setOrganizeTargetId] = useState<string | null>(initialSession?.panels?.organizeId ?? null);
  const [organizeSaving, setOrganizeSaving] = useState(false);
  const [organizeError, setOrganizeError] = useState<string | null>(null);
  const [organizationSuggestionOpen, setOrganizationSuggestionOpen] = useState(false);
  const [organizationTargetId, setOrganizationTargetId] = useState<string | null>(null);
  const [organizationCandidate, setOrganizationCandidate] = useState<OrganizationProposal | null>(null);
  const [organizationPreparation, setOrganizationPreparation] =
    useState<AiOrganizationPreparation | null>(null);
  const organizationGenerating = false;
  const [organizationApplying, setOrganizationApplying] = useState(false);
  const [organizationActionError, setOrganizationActionError] = useState<string | null>(null);
  const [organizationForceApplyAvailable, setOrganizationForceApplyAvailable] = useState(false);
  const [tagManagerOpen, setTagManagerOpen] = useState(false);
  const [managedTags, setManagedTags] = useState<StoredTag[]>([]);
  const [tagMergeRevisions, setTagMergeRevisions] = useState<TagMergeRevisionEntry[]>([]);
  const [tagManagerLoading, setTagManagerLoading] = useState(false);
  const [tagManagerBusy, setTagManagerBusy] = useState(false);
  const [tagManagerError, setTagManagerError] = useState<string | null>(null);
  const [polishSuggestionOpen, setPolishSuggestionOpen] = useState(false);
  const [polishTargetId, setPolishTargetId] = useState<string | null>(null);
  const [polishCandidate, setPolishCandidate] = useState<PolishCandidate | null>(null);
  const [polishApplying, setPolishApplying] = useState(false);
  const [polishActionError, setPolishActionError] = useState<string | null>(null);
  const [completedPolishDocumentIds, setCompletedPolishDocumentIds] = useState<Set<string>>(
    () => new Set()
  );
  const aggregatePeek = useRef(false);
  const peekOriginRef = useRef<{ documentId: string | null; folderId: string; previewId: string | null;
    viewMode: ViewMode; searchQuery: string; selectedIds: string[]; selectedOnly: boolean; documentIds: string[] } | null>(null);
  const sessionFlowAnchorsRef = useRef(new Map<string, FlowViewAnchor | null>());
  const returningPairAnchor = useRef<FlowViewAnchor | null>(null);
  const editorRevealRequestIdRef = useRef(0);
  const semanticSearchRequestRef = useRef(0);
  const relationsRequestRef = useRef(0);
  const historyRequestRef = useRef(0);
  const imageAssetsRequestRef = useRef(0);
  const imageImportSequenceRef = useRef(0);
  const recentImageImportsRef = useRef<RecentImageImports>(new Map());
  const tagManagerRequestRef = useRef(0);
  const initialSelectionAppliedRef = useRef(false);
  const [initialSelectionReady, setInitialSelectionReady] = useState(false);
  const initialLayoutShownRef = useRef(false);

  const displayRef = useRef(editorDisplayPreferences);
  displayRef.current = editorDisplayPreferences;
  const setEditorDisplayPreferences = useCallback((update: React.SetStateAction<typeof editorDisplayPreferences>) => {
    const previous = displayRef.current;
    const next = typeof update === "function" ? update(previous) : update;
    const changed = Object.fromEntries(Object.entries(next).filter(([key, value]) => previous[key as keyof typeof next] !== value));
    const stored = { ...loadEditorDisplayPreferences(displayStorage), ...changed };
    persistEditorDisplayPreferences(stored, displayStorage);
    displayRef.current = next;
    applyEditorDisplayPreferences(next);
  }, [displayStorage]);

  useEffect(() => {
    persistThemePreferences(themePreferences);
  }, [themePreferences]);

  useEffect(() => {
    const syncThemeFromAnotherWindow = (event: StorageEvent) => {
      const synchronized = themePreferencesFromStorageChange(event.key, event.newValue);
      if (synchronized) setThemePreferences(synchronized);
    };
    window.addEventListener("storage", syncThemeFromAnotherWindow);
    return () => window.removeEventListener("storage", syncThemeFromAnotherWindow);
  }, []);

  const stepEditorFont = useCallback((direction: -1 | 1) => {
    setEditorDisplayPreferences((current) => ({
      ...current,
      fontScale: stepEditorFontScale(current.fontScale, direction)
    }));
  }, []);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === EDITOR_DISPLAY_PREFERENCES_KEY || (displayStorage && event.key === displayStorage.storageKey)) {
        const shared = loadEditorDisplayPreferences(displayStorage);
        applyEditorDisplayPreferences(current => ({ ...shared, quickIdeaMode: current.quickIdeaMode, multiTabEnabled: current.multiTabEnabled }));
      }
      if (event.key === SHORTCUT_STORAGE_KEY) setShortcutPreferences(loadShortcutPreferences());
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [displayStorage]);

  useEffect(() => {
    const entryCount = sidebarToastAction === "undo"
      ? sidebarUndoEntries.length
      : sidebarRedoEntries.length;
    if (!sidebarUndoToastVisible || sidebarUndoBusy || entryCount === 0) return;
    const latest = sidebarUndoEntries.at(-1);
    const duration = sidebarToastAction === "undo" && latest?.kind === "documentMove" && latest.notice ? 5500 : 12_000;
    const timer = window.setTimeout(() => setSidebarUndoToastVisible(false), duration);
    return () => window.clearTimeout(timer);
  }, [
    sidebarRedoEntries.length,
    sidebarToastAction,
    sidebarUndoBusy,
    sidebarUndoEntries,
    sidebarUndoToastVisible
  ]);

  useEffect(() => {
    // Reading on in a flow leaves the draft's own tab alone.
    if (editorDisplayPreferences.multiTabEnabled || viewMode === "flow" || !activeDocumentId || peekOriginRef.current) return;
    setPreviewId(activeDocumentId);
  }, [activeDocumentId, viewMode, editorDisplayPreferences.multiTabEnabled]);

  const replaceDocumentId = useCallback((previousId: string, nextId: string) => {
    setPreviewId((current) => (current === previousId ? nextId : current));
    setActiveDocumentId((current) => (current === previousId ? nextId : current));
    setPinnedIds((current) => current.map((id) => (id === previousId ? nextId : id)));
    setSelectedDocumentIds((current) =>
      current.map((id) => (id === previousId ? nextId : id))
    );
    setRelationsTargetId((current) => (current === previousId ? nextId : current));
    setWindowDocumentViewStates((current) =>
      remapWindowDocumentViewState(current, previousId, nextId)
    );
    if (peekOriginRef.current?.documentId === previousId) peekOriginRef.current.documentId = nextId;
  }, []);

  const {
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
    readBody,
    syncChangedDocument,
    recoveryBodies,
    reloadDocuments,
    hideFromPublicList,
    syncError,
    retrySync,
    syncFromVault,
    syncFromVaultSince,
    fullSyncMark,
    flushDocument,
    flushAll: flushVaultChanges,
    applyStoredDocument,
    resolveBodyConflict,
    flushFolderFlowViewStates,
    trashDocument,
    retainDocument,
    restoreTrashedDocument,
    restoreTrashedDocumentsChecked,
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
    moveDocuments,
    undoDocumentMove,
    setFolderSortMode,
    reorderDocuments,
    moveLibraryTreeItem,
    undoLibraryTreeScopes,
    undoFolderRename,
    undoDocumentTitle,
    undoCreatedFolder,
    redoCreatedFolder,
    retrashDocumentsChecked,
    createCollection,
    renameCollection,
    deleteCollection,
    setCollectionSortMode,
    reorderCollectionDocuments,
    loadDocumentRelations,
    createDocumentRelation,
    removeDocumentRelation,
    prepareForWindowTransition: prepareVaultForWindowTransition,
    prepareForWindowClose: prepareVaultForWindowClose
  } = useVaultDocuments({
    enabled: true,
    onDocumentIdChanged: replaceDocumentId,
    recycleBlankOnClose: editorDisplayPreferences.autoDiscardClearedDrafts,
    initialVaultInfo,
    initialWindowLibraryContext
  });
  const documentMap = useMemo(() => new Map(documents.map(document => [document.id, document])), [documents]);
  const publicTagNames = useMemo(() => new Set(documents.filter(doc => doc.status !== "trashed").flatMap(doc => doc.tags)), [documents]);
  const lastOrdinaryFolderId = folders.some(folder => folder.id === lastOrdinaryFolderRef.current) ? lastOrdinaryFolderRef.current : ROOT_FOLDER_ID;
  const ordinaryFallback = documentMap.get((peekOriginRef.current ? peekOriginRef.current.documentId : activeDocumentId) ?? "")?.folderId ?? lastOrdinaryFolderId;
  const publicRoute = (id: string) => publicFolderRoute(id, publicTagNames, ordinaryFallback);
  const activeFolderId = publicRoute(requestedFolderId);
  const originFolderId = publicRoute(peekOriginRef.current?.folderId ?? activeFolderId);
  const safePair = useMemo(() => {
    if (!quickPair) return undefined;
    const folderId = publicFolderRoute(quickPair.origin.folderId, publicTagNames, ordinaryFallback);
    return folderId === quickPair.origin.folderId ? quickPair : {
      ...quickPair, origin: { ...quickPair.origin, folderId, flowAnchor: null }
    };
  }, [quickPair, publicTagNames, ordinaryFallback]);
  useEffect(() => {
    if (loading || loadError) return;
    if (requestedFolderId !== activeFolderId) setActiveFolderId(activeFolderId);
    if (peekOriginRef.current) peekOriginRef.current.folderId = originFolderId;
    if (quickPair !== safePair) setQuickPair(safePair);
  }, [loading, loadError, requestedFolderId, activeFolderId, originFolderId, quickPair, safePair]);
  useEffect(() => {
    const libraryId = windowLibraryContext?.libraryId;
    if (!libraryId) return;
    const key = folderMoveStorageKey(libraryId);
    const refresh = () => setFolderMoveBindings(loadFolderMoveShortcutBindings(libraryId));
    const sync = (event: StorageEvent) => { if (event.key === key) refresh(); };
    refresh();
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [windowLibraryContext?.libraryId]);
  useEffect(() => {
    if (!windowLibraryContext?.libraryId) return;
    let active = true;
    void recoverLibrarySettingsImport(windowLibraryContext.libraryId).catch(error => {
      if (active) setWindowActionError("恢复库设置导入时遇到问题：" + String(error));
    });
    return () => { active = false; };
  }, [windowLibraryContext?.libraryId]);
  const flushAll = useCallback(async () => await settleSideDrafts() && await flushVaultChanges(), [flushVaultChanges]);
  const [sideDraftsOpen, setSideDraftsOpen] = useState(false);
  const toggleSideDrafts = useCallback(() => setSideDraftsOpen(v => !v), []);

  const pushSidebarUndo = useCallback((entry: SidebarHistoryEntry, announce = true) => {
    setSidebarUndoEntries((current) => [...current.slice(-19), entry]);
    setSidebarRedoEntries([]);
    setSidebarToastAction("undo");
    setSidebarUndoToastVisible(announce);
  }, []);

  const saveManualDocumentTitle = useCallback(async (documentId: string, title: string) => {
    const before = documents.find((document) => document.id === documentId);
    if (!before) throw new Error("文档已不在当前想法库中；标题输入仍保留，可取消编辑。");
    const updated = await applyManualTitle(documentId, storedTitle(title));
    if (!updated) throw new Error("标题没有保存：正文仍有未保存内容。");
    if (updated.updatedAt !== undefined && (before.title !== updated.title ||
      before.titleOrigin !== updated.titleOrigin || before.titleLocked !== updated.titleLocked)) {
      pushSidebarUndo({
        id: crypto.randomUUID(), kind: "documentTitle",
        label: `修改《${shownTitle(updated.title)}》的标题`,
        input: {
          documentId: updated.id,
          expectedTitle: updated.title,
          expectedTitleOrigin: updated.titleOrigin ?? "manual",
          expectedTitleLocked: updated.titleLocked ?? true,
          expectedUpdatedAt: updated.updatedAt,
          restoreTitle: before.title,
          restoreTitleOrigin: before.titleOrigin ?? "temporary",
          restoreTitleLocked: before.titleLocked ?? false
        }
      }, false);
    }
  }, [documents, applyManualTitle, pushSidebarUndo]);
  const titleDrafts = useTitleDrafts(saveManualDocumentTitle, undefined, initialSession?.titleDrafts);
  const [aggregateMergeId, setAggregateMergeId] = useState<string | null>(initialSession?.panels?.aggregateMergeId ?? null);
  const sidebarNameDrafts = useTitleDrafts(async (key, name) => {
    const [kind, id] = key.split(":");
    if (kind === "document") await saveManualDocumentTitle(id, name);
    else if (kind === "folder") await renameLibraryFolder(id, name);
    else await renameAggregateFolder(id, name);
  }, (value, key) => key.startsWith("document:") ? validateInlineTitle(value)
    : !value.trim() ? "名称不能为空。" : [...value.trim()].length > 80 ? "名称不能超过 80 个字符。"
    : /[\r\n]/.test(value) ? "名称必须是单行文字。" : null, initialSession?.sidebarNameDrafts);
  const settleLabels = useCallback(async () => {
    const settled = await flushLabelEdits(id => searchDocumentMap.current.has(id));
    if (!settled) setWindowActionError(current => current ?? "标签还没有存好，请先处理标签处的提示。");
    return settled;
  }, []);
  const flushTitleDrafts = useCallback(async () =>
    (await settleLabels()) && (await waitForFileReferenceOperations()) && (await titleDrafts.flush()) && sidebarNameDrafts.flush(),
    [titleDrafts.flush, sidebarNameDrafts.flush]);
  const captureSessionRef = useRef<(() => WindowSessionPayload | null) | null>(null);
  const windowSession = useWindowSession(captureSessionRef, windowLibraryContext?.bindingGeneration,
    !loading && !loadError && initialSelectionReady);

  const organizationSyncSince = useMemo(() => ({ mark: fullSyncMark, sync: syncFromVaultSince }), [fullSyncMark, syncFromVaultSince]);
  const organization = useOrganization(!loading && !loadError && windowLibraryContext ? `${windowLibraryContext.libraryId}:${windowLibraryContext.bindingGeneration}` : undefined, syncFromVault, setWindowActionError,
    organizationSyncSince);
  const organizeDirectory = useCallback(async (request: OrganizationRequest) => {
    if (!(await flushTitleDrafts()) || !(await flushAll())) return;
    try {
      const receipt = await organization.perform(request);
      if (receipt.undoId) pushSidebarUndo({ id: crypto.randomUUID(), kind: "organization", label: "文件夹一次性置顶", undoId: receipt.undoId });
    } catch (error) { setWindowActionError(String(error)); }
  }, [organization.perform, flushTitleDrafts, flushAll, pushSidebarUndo]);

  const executeSidebarHistoryEntry = useCallback(async (
    entry: SidebarHistoryEntry
  ): Promise<SidebarHistoryEntry> => {
    if (entry.kind === "organization") {
      if (!(await flushTitleDrafts()) || !(await flushAll())) throw new Error("仍有内容未保存，未撤销目录操作。");
      const receipt = await organization.perform({ command: "undo", undoId: entry.undoId });
      if (!receipt.undoId) throw new Error("没有可恢复的目录操作。");
      return { ...entry, undoId: receipt.undoId };
    }
    if (entry.kind === "folderAction") {
      if (!(await flushTitleDrafts())) throw new Error("仍有标题或文件操作未完成，撤销没有执行。");
      const inverse = await undoFolderAction(entry.input);
      if (!inverse) throw new Error("仍有正文未保存，撤销没有执行。");
      return { ...entry, input: inverse };
    }
    if (entry.kind === "aggregateMerge") {
      return { ...entry, input: await undoAggregateMerge(entry.input) };
    }
    if (entry.kind === "documentMove") {
      if (!(await flushTitleDrafts())) throw new Error("仍有标题或文件操作未完成，文档移动撤销没有执行。");
      const receipt = await undoDocumentMove(entry.input);
      if (!receipt) throw new Error("仍有正文未能安全保存，文档移动撤销没有执行。");
      return { ...entry, input: { ...reverseLibraryTreeUndoInput(entry.input), space: entry.input.space } };
    }
    if (entry.kind === "tree") {
      const receipt = await undoLibraryTreeScopes(entry.input);
      if (!receipt) throw new Error("仍有正文未能安全保存，目录操作没有执行。");
      return { ...entry, input: reverseLibraryTreeUndoInput(entry.input) };
    }
    if (entry.kind === "folderRename") {
      const restored = await undoFolderRename(entry.input);
      return { ...entry, input: inverseFolderRenameInput(entry.input, restored) };
    }
    if (entry.kind === "folderTitles") {
      if (!(await flushTitleDrafts()) || !(await flushAll())) throw new Error("请先保存后再撤销标题");
      const changes = await invoke<UndoDocumentTitleInput[]>("reverse_folder_titles", {changes:entry.changes});
      await broadcastVaultChange(null, "title");
      await syncFromVault();
      return { ...entry, changes };
    }
    if (entry.kind === "documentTitle") {
      const restored = await undoDocumentTitle(entry.input);
      if (!restored) throw new Error("仍有正文未能安全保存，标题操作没有执行。");
      return { ...entry, input: inverseDocumentTitleInput(entry.input, restored) };
    }
    if (entry.kind === "createdFolder") {
      const receipt = await undoCreatedFolder(entry.input);
      if (activeFolderId === entry.input.folderId) setActiveFolderId("inbox");
      return {
        id: entry.id,
        kind: "recreateFolder",
        label: entry.label,
        input: {
          folder: entry.folder,
          expectedParentScope: receipt.expectedParentScope
        }
      };
    }
    if (entry.kind === "recreateFolder") {
      const recreated = await redoCreatedFolder(entry.input);
      return {
        id: entry.id,
        kind: "createdFolder",
        label: entry.label,
        input: undoCreatedFolderInput(recreated),
        folder: recreateFolderSnapshot(recreated)
      };
    }
    if (entry.direction === "restore") {
      const restored = await restoreTrashedDocumentsChecked(entry.versions);
      const activeRestored = restored.find(
        (document) => document.id === entry.previousActiveDocumentId
      );
      if (activeRestored) {
        setActiveFolderId(activeRestored.folderId);
        setPreviewId(activeRestored.id);
        setActiveDocumentId(activeRestored.id);
        setViewMode("single");
      }
      return {
        ...entry,
        direction: "retrash",
        versions: checkedDocumentVersions(restored)
      };
    }

    const trashed = await retrashDocumentsChecked(entry.versions);
    const trashedIds = new Set(trashed.map(({ id }) => id));
    setPinnedIds((current) => current.filter((id) => !trashedIds.has(id)));
    setSelectedDocumentIds([]);
    setDocumentSelectionMode(false);
    setSelectedFlowOnly(false);
    if (activeDocumentId && trashedIds.has(activeDocumentId)) {
      setPreviewId(null);
      setActiveDocumentId(null);
    }
    return {
      ...entry,
      direction: "restore",
      versions: checkedDocumentVersions(trashed)
    };
  }, [
    activeDocumentId,
    activeFolderId,
    documents,
    redoCreatedFolder,
    restoreTrashedDocumentsChecked,
    retrashDocumentsChecked,
    undoCreatedFolder,
    undoDocumentTitle,
    undoFolderRename,
    undoLibraryTreeScopes,
    undoDocumentMove,
    undoAggregateMerge,
    undoFolderAction,
    organization.perform, flushAll,
    flushTitleDrafts
  ]);

  const undoLatestSidebarOperation = useCallback(async () => {
    const entry = sidebarUndoEntries.at(-1);
    if (!entry || sidebarUndoBusy) return;
    setSidebarUndoBusy(true);
    setWindowActionError(null);
    try {
      const inverse = await executeSidebarHistoryEntry(entry);
      setSidebarUndoEntries((current) =>
        current.at(-1)?.id === entry.id ? current.slice(0, -1) : current
      );
      setSidebarRedoEntries((current) => [...current.slice(-19), inverse]);
      setSidebarToastAction("redo");
      setSidebarUndoToastVisible(true);
    } catch (error) {
      const raw = String(error).replace(/^Error:\s*/, "");
      const conflict = raw.includes("TREE_UNDO_CONFLICT:");
      const detail = raw.replace("TREE_UNDO_CONFLICT:", "");
      setWindowActionError(`无法撤销「${entry.label}」：${detail}`);
      if (conflict) {
        setSidebarUndoEntries([]);
        setSidebarRedoEntries([]);
      }
      setSidebarUndoToastVisible(false);
    } finally {
      setSidebarUndoBusy(false);
    }
  }, [executeSidebarHistoryEntry, sidebarUndoBusy, sidebarUndoEntries]);

  const redoLatestSidebarOperation = useCallback(async () => {
    const entry = sidebarRedoEntries.at(-1);
    if (!entry || sidebarUndoBusy) return;
    setSidebarUndoBusy(true);
    setWindowActionError(null);
    try {
      const inverse = await executeSidebarHistoryEntry(entry);
      setSidebarRedoEntries((current) =>
        current.at(-1)?.id === entry.id ? current.slice(0, -1) : current
      );
      setSidebarUndoEntries((current) => [...current.slice(-19), inverse]);
      setSidebarToastAction("undo");
      setSidebarUndoToastVisible(true);
    } catch (error) {
      const raw = String(error).replace(/^Error:\s*/, "");
      const conflict = raw.includes("TREE_UNDO_CONFLICT:");
      const detail = raw.replace("TREE_UNDO_CONFLICT:", "");
      setWindowActionError(`无法重做「${entry.label}」：${detail}`);
      if (conflict) {
        setSidebarUndoEntries([]);
        setSidebarRedoEntries([]);
      }
      setSidebarUndoToastVisible(false);
    } finally {
      setSidebarUndoBusy(false);
    }
  }, [executeSidebarHistoryEntry, sidebarRedoEntries, sidebarUndoBusy]);

  useFileOperationUndoShortcut(sidebarUndoToastVisible && sidebarToastAction === "undo" &&
    !sidebarUndoBusy && sidebarUndoEntries.length > 0, undoLatestSidebarOperation);

  useEffect(() => {
    // Startup placeholders are not an authoritative deletion of restored views.
    if (loading || loadError) return;
    setWindowDocumentViewStates((current) => {
      const next = initializeWindowDocumentViewStates(documents, current);
      const sameDocumentIds =
        next.size === current.size && [...next.keys()].every((documentId) => current.has(documentId));
      return sameDocumentIds ? current : next;
    });
  }, [documents, loading, loadError]);
  // Diagnostic reports name the library's size only as a coarse tier.
  useEffect(() => { if (!loading) setDiagnosticLibrarySize(documents.length); }, [documents.length, loading]);

  const backup = useVaultBackups({ enabled: !loading && !loadError, libraryId: windowLibraryContext?.libraryId });
  const ai = useLocalAi();
  const fuzzySearchEnabled = fuzzySearchOverride ?? ai.settings.semanticSearchEnabled;
  const semanticKey = JSON.stringify([windowLibraryContext?.libraryId, windowLibraryContext?.bindingGeneration,
    ai.settings.baseUrl, ai.settings.embeddingModel, searchQuery.trim(), searchFields, fuzzySearchEnabled, embeddingIndexRevision]);
  const displayTitle = useCallback((document: Parameters<typeof documentDisplayTitle>[0] | undefined, fallback = "当前文档") =>
    document ? documentDisplayTitle(document, editorDisplayPreferences.showDraftTitles) : fallback, [editorDisplayPreferences.showDraftTitles]);
  const warningDismissals = useWarningDismissals();

  const executeQueuedAiJob = useCallback(async (claimed: ClaimedAiJob) => {
    const { job, document } = claimed;
    const sideTarget = sideAiTarget(job);
    if (job.options.sideDraft && (!sideTarget || sideTarget.libraryId !== claimed.libraryId || claimed.sideBody === undefined))
      throw new Error("侧稿任务已失去原来的目标");
    const body = claimed.sideBody ?? document.body;
    // Passages set aside are not part of the manuscript, and a side draft only shows them.
    const apart = sideTarget ? claimed.sidePassages ?? [] : storedHiddenRanges(document);
    const source = { libraryId: claimed.libraryId, documentId: document.id };
    const controls = generationControlsFromAiJob(job);
    const promptSnapshot = aiPromptSnapshotFromJob(job);
    if (job.kind === "title") {
      const candidate = await ai.generateTitle(
        sideTarget ? body : visibleBody(document),
        { source, provider: job.provider, model: job.model, controls, promptSnapshot, queue: job },
        true
      );
      if (!candidate) throw new Error("标题模型没有返回有效候选。");
      return { candidate };
    }
    if (job.kind === "polish") {
      const options = polishOptionsFromAiJob(job);
      const selection = await queuedPolishSelection(job, body);
      const kept = apart.filter(range => range.from < selection.selectionEnd && range.to > selection.selectionStart).map(range => ({
        from: Math.max(range.from, selection.selectionStart) - selection.selectionStart,
        to: Math.min(range.to, selection.selectionEnd) - selection.selectionStart }));
      const sent = withoutRanges(selection.originalText, kept);
      if (!sent.trim()) throw new Error(sideTarget ? "这里只有从正文收来的段落；放回正文后可以在正文里润色。" : "这里没有显示中的文字可以润色。");
      const revision = await ai.proposePolish(
        sent,
        {
          source: { ...source, selectionStart: selection.selectionStart },
          provider: job.provider,
          model: job.model,
          strength: options.strength,
          queue: job,
          controls,
          promptSnapshot
        },
        true
      );
      if (!revision) throw new Error("润色模型没有返回有效候选。");
      const proposal = { ...revision, revisedText: restoreRanges(selection.originalText, kept, revision.revisedText) };
      if (sideTarget) return { proposal, originalText: selection.originalText, summary: proposal.summary,
        noChange: proposal.revisedText === selection.originalText };
      const stored = await saveVaultPolishCandidate({
        id: crypto.randomUUID(),
        documentId: document.id,
        ...proposal,
        provider: job.provider,
        polishStrength: options.strength,
        originalBody: document.body,
        ...selection,
        aiJobId: job.id,
        aiJobAttemptCount: job.attemptCount
      });
      return { candidateId: stored.id, summary: stored.summary,
        noChange: stored.originalText === stored.revisedText };
    }

    const preparation = await prepareVaultAiOrganization(document.id);
    if (
      preparation.document.body !== document.body ||
      preparation.document.title !== job.sourceTitle ||
      preparation.document.updatedAt !== job.sourceUpdatedAt
    ) {
      throw new Error("文档在队列任务领取后已经变化；本次结果未生成，请重试以使用最新内容。");
    }
    const proposal = await ai.proposeOrganization(
      { ...preparation.document, body: visibleBody(preparation.document) },
      { source, provider: job.provider, model: job.model, controls, promptSnapshot, queue: job },
      true
    );
    if (!proposal) throw new Error("标签整理模型没有返回有效候选。");
    return { proposal, preparation };
  }, [ai]);

  const aiQueue = useAiJobQueue({
    enabled: !loading && !loadError,
    libraryBindingKey: windowLibraryContext
      ? `${windowLibraryContext.libraryId}:${windowLibraryContext.bindingGeneration}`
      : null,
    canRun: !ai.activeTask,
    canRunJob: (job) => !ai.taskConfigurationError(job.kind, job),
    beforeClaim: flushAll,
    execute: executeQueuedAiJob
  });
  const { unreadCount: aiQueueUnreadCount, unreadJobIds, acknowledgeJob, flushReadBaseline } = useAiQueueUnreadNotifications(
    aiQueue.jobs,
    aiQueueOpen,
    aiQueue.hasSnapshot && !aiQueue.loading,
    windowLibraryContext?.libraryId ?? null
  );
  useEffect(() => {
    if (!windowId || !windowLibraryContext) return;
    return receiveSidebarWindowSeed(windowId, sidebarExpansionSession);
  }, [windowId, windowLibraryContext?.libraryId, sidebarExpansionSession]);

  const openWindowWithSidebarState = useCallback(async (
    documentId: string | null,
    options: { newDocument?: boolean; creationFolderId?: string } = {}
  ) => {
    const folderId = options.newDocument ? options.creationFolderId ?? creationFolderRef.current : undefined;
    const receipt = await openWorkspaceWindow(documentId, {
      newDocument: options.newDocument,
      beforeOpen: (id) => publishSidebarWindowSeed(id, sidebarExpansionSession, undefined, undefined, folderId)
    });
    return receipt;
  }, [sidebarExpansionSession]);

  const prepareWindowContentTransition = useCallback(async () => {
    if (!(await settlePrivateEditor())) throw new Error("私密文档尚未保存，请处理该窗口的保存提示。");
    if (!(await flushTitleDrafts())) throw new Error("仍有标题或文件操作未完成，请处理当前提示后重试。");
    if (!(await settleSideDrafts())) throw new Error("侧稿仍有待保存文字，请打开侧稿处理保存提示。");
    return prepareVaultForWindowTransition();
  }, [flushTitleDrafts, prepareVaultForWindowTransition]);

  const performLibraryTransition = useCallback(async (
    operation: "switch" | "create",
    transition: () => Promise<LibraryOpenReceipt>
  ): Promise<boolean> => {
    const actionLabel = operation === "create" ? "新想法库创建并切换" : "想法库切换";
    if (!onLibrarySwitchCommitted) {
      const message = "当前完整窗口没有可用的库重挂载边界。";
      setLibrarySwitchError(message);
      setWindowActionError(message);
      return false;
    }
    if (windowTransitionRef.current) {
      const message = `当前窗口正在执行另一项安全转换，本次${actionLabel}没有开始。`;
      setLibrarySwitchError(message);
      setWindowActionError(message);
      return false;
    }

    windowTransitionRef.current = true;
    setLibrarySwitchBusy(true);
    setLibrarySwitchOperation(operation);
    setLibrarySwitchError(null);
    setWindowActionError(null);
    let result;
    try {
      result = await runSafeLibraryTransition({
        prepareQueue: aiQueue.prepareForLibrarySwitch,
        resumeQueue: aiQueue.resumeAfterWindowCloseCancelled,
        prepareLocalAi: ai.prepareForWindowTransition,
        resumeLocalAi: ai.resumeAfterWindowTransitionCancelled,
        flushVault: prepareWindowContentTransition,
        switchLibrary: async () => {
          await flushReadBaseline();
          // A library transition is keep-only, never an implicit draft deletion.
          await registerWindowDocuments([]);
          return transition();
        }
      });
    } catch (error) {
      ai.resumeAfterWindowTransitionCancelled();
      aiQueue.resumeAfterWindowCloseCancelled();
      windowTransitionRef.current = false;
      setLibrarySwitchBusy(false);
      setLibrarySwitchOperation(null);
      const message = `${actionLabel}已取消：${String(error)}`;
      setLibrarySwitchError(message);
      setWindowActionError(message);
      return false;
    }
    if (!result.ok) {
      windowTransitionRef.current = false;
      setLibrarySwitchBusy(false);
      setLibrarySwitchOperation(null);
      const message = `${actionLabel}已取消：${result.error}`;
      setLibrarySwitchError(message);
      setWindowActionError(message);
      return false;
    }
    if (!libraryTransitionChangedBinding(windowLibraryContext, result.receipt)) {
      ai.resumeAfterWindowTransitionCancelled();
      aiQueue.resumeAfterWindowCloseCancelled();
      windowTransitionRef.current = false;
      setLibrarySwitchBusy(false);
      setLibrarySwitchOperation(null);
      setLibrarySwitchOpen(false);
      return true;
    }
    sidebarExpansionSession.remember();
    onLibrarySwitchCommitted(result.receipt);
    return true;
  }, [
    ai.prepareForWindowTransition,
    ai.resumeAfterWindowTransitionCancelled,
    aiQueue.prepareForLibrarySwitch,
    aiQueue.resumeAfterWindowCloseCancelled,
    onLibrarySwitchCommitted,
    prepareWindowContentTransition,
    flushReadBaseline,
    sidebarExpansionSession,
    windowLibraryContext
  ]);

  const performLibrarySwitch = useCallback((
    path: string,
    expectedLibraryId: string | null,
    relocating = false
  ) => performLibraryTransition(
    "switch",
    () => switchLibraryInWindow(path, expectedLibraryId, relocating)
  ), [performLibraryTransition]);

  const performLibraryCreation = useCallback((path: string, name: string) =>
    performLibraryTransition(
      "create",
      () => createLibraryInWindow(path, name)
    ), [performLibraryTransition]);

  const refreshLibrarySwitcher = useCallback(async () => {
    setLibrarySwitchLoading(true);
    setLibrarySwitchError(null);
    try {
      setLibrarySwitchLibraries(await listKnownLibraries());
    } catch (error) {
      setLibrarySwitchError(`无法读取最近想法库：${String(error)}`);
    } finally {
      setLibrarySwitchLoading(false);
    }
  }, []);

  const clearLibraryCreation = useCallback(() => {
    setLibraryCreationTarget(null);
    setLibraryCreationName("");
    setLibraryCreationNameError(null);
  }, []);

  const openLibrarySwitcher = useCallback(() => {
    setLibrarySwitchError(null);
    clearLibraryCreation();
    setLibrarySwitchOpen(true);
    void refreshLibrarySwitcher();
  }, [clearLibraryCreation, refreshLibrarySwitcher]);

  const chooseLibraryDirectory = useCallback(async (expectedLibraryId: string | null = null) => {
    if (librarySwitchBusy || librarySwitchLoading) return;
    setLibrarySwitchError(null);
    setLibrarySwitchLoading(true);
    let path: string | null;
    try {
      path = await pickLibraryDirectory("open");
    } catch (error) {
      setLibrarySwitchError(`无法打开文件夹选择器：${String(error)}`);
      setLibrarySwitchLoading(false);
      return;
    }
    if (!path) { setLibrarySwitchLoading(false); return; }
    try {
      const relocating = expectedLibraryId !== null;
      const inspection = await inspectLibraryPath(path, expectedLibraryId, relocating);
      setLibrarySwitchLoading(false);
      if (!isLibraryReadyToOpen(inspection) || !inspection.libraryId) {
        setLibrarySwitchError(
          inspection.error ?? "所选文件夹不是可打开的 ThoughtRail 想法库。"
        );
        return;
      }
      await performLibrarySwitch(inspection.path, expectedLibraryId ?? inspection.libraryId, relocating);
    } catch (error) {
      setLibrarySwitchLoading(false);
      setLibrarySwitchError(`无法检查所选想法库：${String(error)}`);
    }
  }, [performLibrarySwitch, librarySwitchBusy, librarySwitchLoading]);

  const chooseLibraryCreationDirectory = useCallback(async () => {
    if (libraryCreationPickerBusy || librarySwitchBusy) return;
    setLibraryCreationPickerBusy(true);
    setLibrarySwitchError(null);
    let path: string | null;
    try {
      path = await pickLibraryDirectory("create");
    } catch (error) {
      setLibrarySwitchError(`无法打开文件夹选择器：${String(error)}`);
      setLibraryCreationPickerBusy(false);
      return;
    }
    if (!path) {
      setLibraryCreationPickerBusy(false);
      return;
    }
    try {
      const target = await inspectLibraryCreationPath(path);
      if (target.status !== "empty" && target.status !== "existingLibrary") {
        clearLibraryCreation();
        setLibrarySwitchError(target.error ?? "所选文件夹不能用于创建新想法库。");
        return;
      }
      setLibraryCreationTarget(target);
      setLibraryCreationName(target.suggestedName);
      setLibraryCreationNameError(null);
    } catch (error) {
      clearLibraryCreation();
      setLibrarySwitchError(`无法检查新想法库目标：${String(error)}`);
    } finally {
      setLibraryCreationPickerBusy(false);
    }
  }, [
    clearLibraryCreation,
    libraryCreationPickerBusy,
    librarySwitchBusy
  ]);

  const changeLibraryCreationName = useCallback((value: string) => {
    setLibraryCreationName(value);
    setLibraryCreationNameError(normalizeLibraryName(value).error);
  }, []);

  const confirmLibraryCreation = useCallback(async () => {
    if (!libraryCreationTarget || libraryCreationTarget.status !== "empty") return;
    const validation = normalizeLibraryName(libraryCreationName);
    setLibraryCreationNameError(validation.error);
    if (validation.error) return;
    await performLibraryCreation(libraryCreationTarget.path, validation.name);
  }, [libraryCreationName, libraryCreationTarget, performLibraryCreation]);

  const openLibraryCreatorFromSettings = useCallback(() => {
    setSettingsOpen(false);
    setSettingsSection(null);
    openLibrarySwitcher();
    window.setTimeout(() => {
      void chooseLibraryCreationDirectory();
    }, 0);
  }, [chooseLibraryCreationDirectory, openLibrarySwitcher]);

  const renameCurrentLibrary = useCallback(async (name: string) => {
    if (libraryRenameBusy) return;
    if (windowTransitionRef.current) {
      setLibraryRenameError("当前窗口正在切换想法库，请完成后再修改名称。");
      return;
    }
    windowTransitionRef.current = true;
    setLibraryRenameBusy(true);
    setLibraryRenameError(null);
    setLibraryRenameNotice(null);
    try {
      const receipt = await renameLibraryInWindow(name);
      applyLibraryIdentity(receipt.context);
      if (receipt.warnings.length > 0) {
        setLibraryRenameNotice(`名称已修改；${receipt.warnings.join("；")}`, true);
      } else {
        setLibraryRenameNotice(
          receipt.renamed ? `已将当前想法库改名为「${receipt.name}」。` : "想法库名称没有变化。"
        );
      }
    } catch (error) {
      setLibraryRenameError(`想法库名称未修改：${String(error)}`);
    } finally {
      setLibraryRenameBusy(false);
      windowTransitionRef.current = false;
    }
  }, [applyLibraryIdentity, libraryRenameBusy]);

  useEffect(() => {
    if (
      !librarySwitchRequest ||
      handledLibrarySwitchRequestRef.current === librarySwitchRequest.requestId
    ) return;
    handledLibrarySwitchRequestRef.current = librarySwitchRequest.requestId;
    void performLibrarySwitch(
      librarySwitchRequest.path,
      librarySwitchRequest.expectedLibraryId ?? null
    );
  }, [librarySwitchRequest, performLibrarySwitch]);

  useEffect(() => {
    const closeState = { closing: false };
    const deferredCleanup = createDeferredCleanup();
    void getCurrentWindow()
      .onCloseRequested(async (event) => {
        if (!claimProtectedWindowClose(event, closeState)) return;
        if (windowTransitionRef.current) {
          setWindowActionError("想法库正在安全切换，窗口暂时保持打开。");
          await cancelWindowSessionClose().catch(() => {});
          closeState.closing = false;
          return;
        }
        windowTransitionRef.current = true;
        // Making the shell inert blurs inputs before the async close mode arrives.
        // Preserve unconfirmed input for group exit; single close explicitly flushes it.
        titleDrafts.pauseAutomaticCommit();
        sidebarNameDrafts.pauseAutomaticCommit();
        setWindowClosing(true);
        setWindowActionError(null);
        let destroyed = false;
        let localAiTransitionStarted = false;
        try {
          const groupId = await windowCloseMode();
          await windowSession.flush();
          const queueSafe = await aiQueue.prepareForWindowClose();
          if (!queueSafe) {
            setWindowActionError(
              "本窗口正在执行的 AI 队列任务未能安全停止，因此窗口保持打开。请在 AI 队列中重新检查后再试。"
            );
            return;
          }
          localAiTransitionStarted = true;
          const localAiSafe = await ai.prepareForWindowTransition();
          if (!localAiSafe) {
            setWindowActionError(
              "本窗口的 AI 请求未能安全结束，因此窗口保持打开。"
            );
            return;
          }
          if (!(await settlePrivateEditor()) || !(await (groupId ? settleLabels().then(done => done && waitForFileReferenceOperations()) : flushTitleDrafts()))) {
            setWindowActionError("窗口保持打开：仍有标题、标签或文件操作未完成，请处理当前提示后重试。");
            return;
          }
          if (!(await settleSideDrafts())) { setWindowActionError("侧稿仍有待保存文字，请打开侧稿处理保存提示"); return; }
          const vaultSafe = await prepareVaultForWindowClose();
          if (!vaultSafe) return;
          await flushReadBaseline();
          await registerWindowDocuments(openDocumentIdsRef.current, temporaryPreviewIdsRef.current);
          if (groupId) {
            await windowSession.flush();
            await commitWindowClose(groupId);
            await getCurrentWindow().destroy();
          } else {
            await windowSession.flush();
            await stageDocumentWindowClose(editorDisplayPreferences.autoDiscardClearedDrafts);
            await commitWindowClose(null);
            await closeWithWindowMemory(() =>
              sidebarExpansionSession.closeWindow(() => getCurrentWindow().destroy()));
          }
          destroyed = true;
        } catch (error) {
          console.warn("ThoughtRail 窗口关闭前的安全刷新失败", error);
          setWindowActionError(`窗口保持打开：关闭前的安全刷新失败。${String(error)}`);
        } finally {
          if (!destroyed) {
            titleDrafts.resumeAutomaticCommit();
            sidebarNameDrafts.resumeAutomaticCommit();
            await cancelWindowSessionClose().catch(error => console.warn("取消整体关闭失败",error));
            await cancelDocumentWindowClose().catch((error) => console.warn("取消关闭登记失败", error));
            if (localAiTransitionStarted) ai.resumeAfterWindowTransitionCancelled();
            aiQueue.resumeAfterWindowCloseCancelled();
            windowTransitionRef.current = false;
            setWindowClosing(false);
            closeState.closing = false;
          }
        }
      })
      .then((dispose) => {
        deferredCleanup.assign(dispose);
      })
      .catch((error) => {
        if (!deferredCleanup.isDisposed()) {
          setWindowActionError(`无法启用窗口关闭保护：${String(error)}`);
        }
      });
    return () => deferredCleanup.dispose();
  }, [
    ai.prepareForWindowTransition,
    ai.resumeAfterWindowTransitionCancelled,
    aiQueue.prepareForWindowClose,
    aiQueue.resumeAfterWindowCloseCancelled,
    prepareVaultForWindowClose,
    flushTitleDrafts,
    flushReadBaseline,
    sidebarExpansionSession,
    editorDisplayPreferences.autoDiscardClearedDrafts,
    closeWithWindowMemory,
    windowSession.flush
  ]);

  const reloadImageAssets = useCallback(async (): Promise<readonly ImageAsset[] | null> => {
    const request = ++imageAssetsRequestRef.current;
    const importedBeforeRead = imageImportSequenceRef.current;
    try {
      const listed = await listVaultImageAssets();
      if (request !== imageAssetsRequestRef.current) return null;
      // A focus refresh may have started before a paste in this window finished.
      const assets = mergeRecentImageImports(listed, recentImageImportsRef.current, importedBeforeRead);
      setImageAssets(assets);
      setImageAssetError(null);
      return assets;
    } catch (error) {
      setImageAssetError(`无法读取图片资源：${String(error)}`);
      return null;
    }
  }, []);

  useEffect(() => {
    if (loading || loadError) return;
    void reloadImageAssets();
  }, [loadError, loading, reloadImageAssets]);

  useEffect(() => {
    if (loading || loadError) return;
    const handleFocus = () => void reloadImageAssets();
    window.addEventListener("focus", handleFocus);
    const reloader = new MissingImageAssetReloader(reloadImageAssets);
    const handleMissing = (event: Event) => {
      const assetIds = (event as CustomEvent<{ assetIds?: string[] }>).detail?.assetIds;
      if (assetIds?.length) reloader.request(assetIds);
    };
    document.addEventListener(IMAGE_ASSETS_MISSING_EVENT, handleMissing);
    return () => {
      window.removeEventListener("focus", handleFocus);
      document.removeEventListener(IMAGE_ASSETS_MISSING_EVENT, handleMissing);
      reloader.dispose();
    };
  }, [loadError, loading, reloadImageAssets]);

  useEffect(() => {
    clearVaultImagePreviewUrls(); recentImageImportsRef.current.clear();
    return () => { clearVaultImagePreviewUrls(); recentImageImportsRef.current.clear(); };
  }, [vaultInfo?.vaultId]);

  const importEditorImage = useCallback(async (file: File) => {
    const visibility = transferVisibility.current;
    try {
      const asset = await importVaultImage(file);
      recordImageImport(recentImageImportsRef.current, asset, ++imageImportSequenceRef.current);
      setImageAssets((current) => {
        const existingIndex = current.findIndex((candidate) => candidate.id === asset.id);
        if (existingIndex < 0) return [...current, asset];
        return current.map((candidate, index) => index === existingIndex ? asset : candidate);
      });
      setImageAssetError(null);
      return asset;
    } catch (error) {
      if (visibility === transferVisibility.current) setImageAssetError(`图片未能导入：${String(error)}`);
      throw error;
    }
  }, []);

  const listedDocuments = useMemo(() => documents.filter((document) => document.draftVisible !== false), [documents]);
  const searchDocumentMap = useRef(documentMap);
  searchDocumentMap.current = documentMap;
  const pairCandidates = useMemo(() => listedDocuments.filter(canPairDocument), [listedDocuments]);
  const semanticHits = useMemo(() => {
    if (!fuzzySearchEnabled || semanticResult?.key !== semanticKey) return [];
    return semanticResult.hits.filter(hit => {
      const document = documentMap.get(hit.documentId);
      return document && document.draftVisible !== false && document.status !== "trashed" && document.body === hit.sourceBody;
    });
  }, [documentMap, fuzzySearchEnabled, semanticKey, semanticResult]);
  useEffect(() => {
    if (loading || loadError) return;
    setPinnedIds((current) => {
      const next = current.filter((documentId) => documentMap.has(documentId));
      return next.length === current.length ? current : next;
    });
    setPreviewId((current) => current && !documentMap.has(current) ? null : current);
    setSelectedDocumentIds(current => {
      const next = current.filter(id => documentMap.has(id));
      return next.length === current.length ? current : next;
    });
    if (activeDocumentId && !documentMap.has(activeDocumentId)) {
      setActiveDocumentId(null);
    }
  }, [activeDocumentId, documentMap, loading, loadError]);
  const updateWindowViewState = useCallback(
    (
      documentId: string,
      patch: Partial<Pick<DocumentViewState, "anchor" | "head" | "scrollTop" | "scrollAnchor">>
    ) => {
      const document = documentMap.get(documentId);
      if (!document) return;
      setWindowDocumentViewStates((current) =>
        updateWindowDocumentViewState(current, document, patch)
      );
    },
    [documentMap]
  );
  const activeStoredFolder = useMemo(
    () => folders.find((folder) => folder.id === activeFolderId) ?? null,
    [activeFolderId, folders]
  );
  const activeCollectionId = collectionIdFromViewId(activeFolderId);
  const activeStoredCollection = useMemo(
    () => collections.find((collection) => collection.id === activeCollectionId) ?? null,
    [activeCollectionId, collections]
  );
  const activeAggregateFolderId = aggregateFolderIdFromViewId(activeFolderId);
  const activeAggregateFolder = useMemo(
    () => aggregateSnapshot?.folders.find(({ id }) => id === activeAggregateFolderId) ?? null,
    [activeAggregateFolderId, aggregateSnapshot]
  );
  const activeAggregateView = Boolean(
    aggregateSnapshot && (
      activeFolderId === AGGREGATE_ROOT_VIEW_ID || activeAggregateFolder
    )
  );
  useEffect(() => {
    if (loading || loadError) return;
    const builtInView =
      activeFolderId === "inbox" ||
      activeFolderId === RECENT_FOLDER_ID ||
      Boolean(tagNameFromViewId(activeFolderId)) ||
      Boolean(
        aggregateSnapshot && (
          activeFolderId === AGGREGATE_ROOT_VIEW_ID ||
          aggregateSnapshot.folders.some(
            ({ id }) => id === aggregateFolderIdFromViewId(activeFolderId)
          )
        )
      );
    const available = builtInView || folders.some((folder) => folder.id === activeFolderId);
    if (available) return;

    // `all` and saved-collection routes remain valid internal data concepts, but
    // their sidebar entries are intentionally hidden. A stale window therefore
    // returns to the active document's real folder without deleting any data.
    const activeDocumentFolderId = activeDocumentId
      ? documentMap.get(activeDocumentId)?.folderId
      : null;
    if (activeStoredCollection?.sourceAvailable && activeStoredCollection.sourceKind === "folder") {
      setActiveFolderId(activeStoredCollection.sourceId ?? activeDocumentFolderId ?? "inbox");
      return;
    }
    setActiveFolderId(activeDocumentFolderId ?? "inbox");
  }, [
    activeDocumentId,
    activeFolderId,
    activeStoredCollection,
    aggregateSnapshot,
    documentMap,
    folders, loading, loadError
  ]);
  const activeSortMode =
    activeStoredCollection?.sortMode ??
    activeStoredFolder?.sortMode ??
    (activeAggregateView && aggregateSnapshot
      ? aggregateSortModeForView(aggregateSnapshot, activeFolderId)
      : transientSortMode);
  const unsearchedViewDocuments = useMemo(
    () => activeStoredCollection
      ? orderDocumentsForCollection(listedDocuments, activeStoredCollection)
      : activeAggregateView && aggregateSnapshot
        ? aggregateDocumentsForView(listedDocuments, aggregateSnapshot, activeFolderId)
      : sortDocuments(
          filterDocumentsForView(listedDocuments, activeFolderId, "", undefined, folders),
          activeSortMode
        ),
    [
      activeFolderId,
      activeSortMode,
      activeStoredCollection,
      activeAggregateView,
      aggregateSnapshot,
      listedDocuments,
      folders
    ]
  );
  const folderDocuments = useMemo(
    () => searchQuery.trim()
      ? rankDocumentsForHybridSearch(
          searchWholeLibrary ? listedDocuments : unsearchedViewDocuments,
          "all",
          searchQuery,
          semanticHits,
          undefined,
          folders,
          searchFields, editorDisplayPreferences.showDraftTitles
        )
      : unsearchedViewDocuments,
    [folders, searchQuery, searchFields, searchWholeLibrary, listedDocuments, semanticHits, unsearchedViewDocuments, editorDisplayPreferences.showDraftTitles]
  );
  const semanticCandidateCount = useMemo(() => {
    if (!semanticHits.length) return 0;
    const visible = new Set(folderDocuments.map(document => document.id));
    return semanticHits.filter(hit => hit.score >= 0.4 && visible.has(hit.documentId)).length;
  }, [folderDocuments, semanticHits]);
  const selectedFlowDocuments = useMemo(
    () => selectedDocumentsInViewOrder(documents, selectedDocumentIds),
    [documents, selectedDocumentIds]
  );
  const pairDocuments = useMemo(() => quickPair?.ids.flatMap(id => {
    const doc = documentMap.get(id);
    return doc && canPairDocument(doc) ? [doc] : [];
  }) ?? [], [documentMap, quickPair]);
  const visibleFlowDocuments = quickPair ? pairDocuments : selectedFlowOnly ? selectedFlowDocuments : folderDocuments;
  openDocumentIdsRef.current = [...new Set([
    activeDocumentId, previewId, peekOriginRef.current?.documentId, ...pinnedIds,
    quickPair?.origin.activeId, quickPair?.origin.previewId,
    ...(peekOriginRef.current?.documentIds ?? []),
    ...(viewMode === "flow" ? visibleFlowDocuments.map(({ id }) => id) : [])
  ].filter((id): id is string => Boolean(id && documentMap.has(id) && !id.startsWith("draft-"))))];
  temporaryPreviewIdsRef.current = peekOriginRef.current && activeDocumentId &&
    !peekOriginRef.current.documentIds.includes(activeDocumentId) && !pinnedIds.includes(activeDocumentId) && previewId !== activeDocumentId
    ? [activeDocumentId] : [];
  const documentLeases = useOpenDocumentLeases(
    windowLibraryContext?.libraryId ?? null, openDocumentIdsRef.current, windowClosing || librarySwitchBusy || loading, temporaryPreviewIdsRef.current);
  const editDocumentBody = useCallback((documentId: string, body: string) => {
    if (documentMap.get(documentId)?.body === body) return;
    // Writing inside a flow happens on the flow's own tab.
    if (editorDisplayPreferences.multiTabEnabled && viewMode === "single" && !quickPair?.ids.includes(documentId)) {
      setPinnedIds(current => pinDocumentAtStart(current, documentId));
      setPreviewId(current => current === documentId ? null : current);
    }
    updateBody(documentId, body);
  }, [documentMap, editorDisplayPreferences.multiTabEnabled, updateBody, setPreviewId, quickPair, viewMode]);
  const windowVisibleFlowDocuments = useMemo(
    () => visibleFlowDocuments.map((document) =>
      applyWindowDocumentViewState(document, windowDocumentViewStates)
    ),
    [visibleFlowDocuments, windowDocumentViewStates]
  );
  const [flowFindHitIds, setFlowFindHitIds] = useState<string[]>([]);
  const overviewSearchHitDocumentIds = useMemo(
    () => flowFindHitIds.length ? flowFindHitIds : searchQuery.trim() ? folderDocuments.map((document) => document.id) : [],
    [flowFindHitIds, folderDocuments, searchQuery]
  );
  const flowViewKey = quickPair ? `pair:${JSON.stringify(quickPair.ids)}` :
    `${activeFolderId}:${activeSortMode}:${searchQuery}:${selectedFlowOnly ? selectedDocumentIds.join(",") : "all"}`;
  if (!sessionFlowAnchorsRef.current.has(flowViewKey)) {
    sessionFlowAnchorsRef.current.set(
      flowViewKey,
      activeStoredFolder && !quickPair
        ? folderFlowViewStates.find((state) => state.folderId === activeStoredFolder.id) ?? null
        : null
    );
  }
  const restoredFlowAnchorAppliedRef = useRef(false);
  const flowTargetRef = useRef<string | null>(null);
  const enteringFlowRef = useRef<{ from: string | null; left: string | null } | null>(null);
  const flowLeftWithRef = useRef<string | null>(null);
  const flowOriginRef = useRef<string | null>(null);
  const resumeFlowRef = useRef(false);
  const flowFromTopRef = useRef(false);
  // Where the writer wants it, a flow keeps a tab of its own: open until closed, whichever draft is in front.
  const [flowPlaces, setFlowPlaces] = useState<string[]>(createBlankOnOpen ? [] : initialWorkspace?.flowPlaces ?? []);
  const flowOpen = viewMode === "flow" && !quickPair, flowTabsEnabled = editorDisplayPreferences.flowTabsEnabled === true;
  useEffect(() => {
    if (!flowTabsEnabled) { setFlowPlaces(current => current.length ? [] : current); return; }
    // Until the library is read, a tag has nowhere to lead and stands for another place.
    if (flowOpen && !loading) setFlowPlaces(current => current.includes(activeFolderId) ? current : [...current, activeFolderId]);
  }, [flowTabsEnabled, flowOpen, loading, activeFolderId]);
  if (!restoredFlowAnchorAppliedRef.current && !loading) {
    restoredFlowAnchorAppliedRef.current = true;
    const restored = initialWorkspace?.flowAnchor;
    if (restored && !createBlankOnOpen && documentMap.has(restored.anchor.documentId)) {
      sessionFlowAnchorsRef.current.set(restored.key, restored.anchor);
    }
  }
  if (!quickPair && viewMode === "flow" && returningPairAnchor.current) {
    sessionFlowAnchorsRef.current.set(flowViewKey, returningPairAnchor.current);
    returningPairAnchor.current = null;
  }
  // Coming from another draft than the one the flow was left with, start at that draft instead of the old place.
  if (viewMode === "flow" && enteringFlowRef.current) {
    const { from, left } = enteringFlowRef.current;
    enteringFlowRef.current = null;
    if (from !== left && folderDocuments.some(document => document.id === from)) sessionFlowAnchorsRef.current.delete(flowViewKey);
  }
  const initialFlowAnchor = sessionFlowAnchorsRef.current.get(flowViewKey) ?? null;
  const knownTags = useKnownTags(documents);
  /** Null once the place is gone; a tag is gone when no draft here carries it. */
  const placeName = (viewId: string): string | null => {
    if (viewId === ROOT_FOLDER_ID) return ROOT_FOLDER_LABEL;
    if (viewId === RECENT_FOLDER_ID) return "最近修改";
    if (viewId === AGGREGATE_ROOT_VIEW_ID) return "总集";
    const tag = tagNameFromViewId(viewId);
    if (tag) return knownTags.some(name => name.toLocaleLowerCase() === tag.toLocaleLowerCase()) ? `#${tag}` : null;
    const aggregateId = aggregateFolderIdFromViewId(viewId);
    return (aggregateId ? aggregateSnapshot?.folders : folders)?.find(folder => folder.id === (aggregateId ?? viewId))?.name ?? null;
  };
  const activeFolderName = activeStoredCollection
    ? `${activeStoredCollection.name}${activeStoredCollection.sourceAvailable ? "" : " · 来源已失效"}` : placeName(activeFolderId) ?? (tagNameFromViewId(activeFolderId) ? "标签" : "当前文件夹");
  const stableMode = peekOriginRef.current?.viewMode ?? viewMode;
  const stableDocumentId = peekOriginRef.current ? peekOriginRef.current.documentId : activeDocumentId;
  const stableDocument = stableDocumentId ? documentMap.get(stableDocumentId) : null;
  const stableSearch = peekOriginRef.current?.searchQuery ?? searchQuery;
  const rangeTitle = quickPair ? "一图流 · 临时组合" : stableMode !== "flow" ? undefined :
    `一图流 · ${stableSearch && searchWholeLibrary ? "全库" : activeFolderName}${stableSearch ? " · 搜索结果" : ""}${(peekOriginRef.current?.selectedOnly ?? selectedFlowOnly) ? " · 选中项" : ""}`;
  sidebarExpansionSession.captureWorkspace({
    sidebarHidden, sidebarWidth, sidebarScrollTop: sidebarExpansionSession.getScrollTop(), display: editorDisplayPreferences,
    viewMode: quickPair?.origin.viewMode ?? stableMode,
    activeDocumentId: quickPair ? quickPair.origin.activeId : peekOriginRef.current ? peekOriginRef.current.documentId : activeDocumentId,
    activeFolderId: safePair?.origin.folderId ?? originFolderId,
    lastOrdinaryFolderId,
    pinnedIds: pinnedIds.filter(id => documentMap.has(id)),
    flowPlaces: loading ? flowPlaces : flowPlaces.filter(place => placeName(place) !== null),
    documentViews: [...windowDocumentViewStates.values()].filter(view =>
      view.documentId === activeDocumentId || pinnedIds.includes(view.documentId) ||
        quickPair?.ids.includes(view.documentId) || quickPair?.origin.activeId === view.documentId),
    flowAnchor: safePair ? safePair.origin.flowAnchor ?? null : initialFlowAnchor ? { key: flowViewKey, anchor: initialFlowAnchor } : null
  });
  captureSessionRef.current = () => {
    const sidebar = sidebarExpansionSession.exportSnapshot();
    const anchor = sessionFlowAnchorsRef.current.get(flowViewKey);
    return {
    version: 1, sidebar: sidebar?.workspace ? { ...sidebar, workspace: { ...sidebar.workspace,
      viewMode: stableMode, activeDocumentId: peekOriginRef.current ? peekOriginRef.current.documentId : activeDocumentId,
      activeFolderId: originFolderId,
      flowAnchor: anchor ? { key: flowViewKey, anchor } : null } } : sidebar,
    rangeTitle,
    bodies: recoveryBodies(),
    quickPair: safePair,
    temporaryIds: openDocumentIdsRef.current.filter(id => documentMap.get(id)?.temporaryDraft),
    titleDrafts: titleDrafts.snapshot(), sidebarNameDrafts: sidebarNameDrafts.snapshot(),
    search: { query: peekOriginRef.current?.searchQuery ?? searchQuery, fields: searchFields, wholeLibrary: searchWholeLibrary,
      ...(fuzzySearchOverride !== null && { fuzzy: fuzzySearchOverride }) },
    selection: { ids: selectedDocumentIds, mode: documentSelectionMode, flowOnly: selectedFlowOnly },
    previewId: peekOriginRef.current ? peekOriginRef.current.previewId : previewId,
    dialogs: { settings: settingsOpen, aiQueue: aiQueueOpen || !!queueReviewJobId || titleSuggestionOpen || organizationSuggestionOpen || polishSuggestionOpen, transfer: transferOpen },
    panels: { historyId: historyOpen ? historyDocumentId : null, relationsId: relationsTargetId, organizeId: organizeTargetId,
      trash: trashOpen, tagManager: tagManagerOpen, switchLibrary: librarySwitchOpen, aggregateMergeId,
      transferFolderId: transferTargetFolderId,
      // Earlier versions reject unknown sections, so keep the saved session readable for them.
      settingsSection: settingsSection === "library" ? "other" : settingsSection }
    };
  };
  const manualSortingAvailable = Boolean(
    activeStoredFolder || activeStoredCollection?.sourceAvailable || activeAggregateFolder
  ) && !searchQuery && !selectedFlowOnly && !quickPair;
  const manualSortSelectable = Boolean(
    activeStoredFolder ||
    activeStoredCollection?.sourceAvailable ||
    activeAggregateView
  ) && !searchQuery && !selectedFlowOnly && !quickPair;
  const folderTree = useMemo(() => flattenFolderTree(folders), [folders]);
  // A flow with nothing in it has no draft in hand; the one it was opened from only marks the way back.
  const activeDocumentSource = activeDocumentId && !(flowOpen && !visibleFlowDocuments.length)
    ? documentMap.get(activeDocumentId) ?? null
    : null;
  const activeDocument = activeDocumentSource
    ? applyWindowDocumentViewState(activeDocumentSource, windowDocumentViewStates)
    : null;
  const sideVisible = Boolean(sideDraftsOpen && windowLibraryContext && documentLeases.ready && activeDocument && !activeDocument.isDraft);
  const [sideTransferUndoTarget, setSideTransferUndoTarget] = useState<string | null>(null);
  const sideLibraryId = windowLibraryContext?.libraryId;
  const onTransferUndoChange = useCallback((documentId: string, available: boolean) => {
    const key = sideLibraryId + ":" + documentId;
    setSideTransferUndoTarget(current => available ? key : current === key ? null : current);
  }, [sideLibraryId]);
  const sideTransferUndoAvailable = !!activeDocument && sideTransferUndoTarget === sideLibraryId + ":" + activeDocument.id;
  const [sideTransferToast, setSideTransferToast] = useState<{ documentId: string; sideName: string } | null>(null);
  const onSideTransferred = useCallback((documentId: string, sideName: string) => {
    setSidebarUndoToastVisible(false);
    setSideTransferToast({ documentId, sideName });
  }, []);
  // One toast at a time, and only while the text it offers to bring back is the one on screen.
  const sideTransferToastVisible = sideTransferToast !== null && !sidebarUndoToastVisible &&
    sideTransferUndoAvailable && sideTransferToast.documentId === activeDocument?.id;
  useEffect(() => {
    if (!sideTransferToast) return;
    const timer = window.setTimeout(() => setSideTransferToast(null), 12_000);
    return () => window.clearTimeout(timer);
  }, [sideTransferToast]);
  // The column keeps its place while a newly opened draft is being registered.
  const sideColumn = Boolean(windowLibraryContext && activeDocument && !activeDocument.isDraft && !documentLeases.error);
  const sideLayout = useSideDraftLayout(sideDraftsOpen, sidebarHidden, sidebarWidth, sideColumn);
  const sideShown = sideDraftsOpen && sideColumn;
  // A single draft is always read in its own folder, so that is where 「一图流」 and new drafts go.
  useEffect(() => {
    if (viewMode !== "single" || quickPair || peekOriginRef.current || !activeDocument || activeDocument.folderId === activeFolderId) return;
    if (activeDocument.folderId === ROOT_FOLDER_ID || folders.some(folder => folder.id === activeDocument.folderId)) setActiveFolderId(activeDocument.folderId);
  }, [viewMode, quickPair, activeDocument?.id, activeDocument?.folderId, activeFolderId, folders]);
  const windowCount = useWindowCount();
  useScrolledEdge(".workspace", `${viewMode}/${viewMode === "flow" ? activeFolderId : activeDocumentId}`);
  const [toolbarMenu, setToolbarMenu] = useState<{ x: number; y: number } | null>(null);
  const quickHiddenTools = editorDisplayPreferences.quickToolbarHidden ?? [];
  const toggleToolbarItem = (id: QuickToolbarItem) => setEditorDisplayPreferences(current => {
    const hidden = current.quickToolbarHidden ?? [];
    return { ...current, quickToolbarHidden: hidden.includes(id) ? hidden.filter(item => item !== id) : [...hidden, id] };
  });
  const toggleDirectory = useCallback(() => setSidebarHidden(hidden => !hidden), []);
  const toggleSetAsideShown = () => setEditorDisplayPreferences(current => ({ ...current, showSetAside: !current.showSetAside }));
  useEffect(() => showPassages(editorDisplayPreferences.showSetAside === true), [editorDisplayPreferences.showSetAside]);
  creationFolderRef.current = resolveCreationFolder(folders, documentMap,
    peekOriginRef.current ? peekOriginRef.current.documentId : activeDocumentId,
    editorDisplayPreferences.createOutsideResolved);
  const temporaryDraftPath = activeDocument && (activeDocument.temporaryDraft || editorDisplayPreferences.alwaysShowDocumentPath)
    ? documentFolderPath(vaultInfo?.name ?? windowLibraryContext?.libraryName ?? "", activeDocument.folderId, folders) : undefined;
  const quickIdeaMode = viewMode === "flow" ? Boolean(quickPair) : editorDisplayPreferences.quickIdeaMode;
  // Where the open document lives, without the library name every document shares.
  const documentTrail = activeDocument ? documentFolderNames(activeDocument.folderId, folders) : [];
  const quickPage = quickIdeaMode && viewMode === "single";
  const quickToolbarHidden = (item: import("./utils/editorDisplayPreferences").QuickToolbarItem) =>
    Boolean(editorDisplayPreferences.quickToolbarHidden?.includes(item)) || (quickPage && (item === "navigation" || item === "view"));
  useQuietWhileTyping(quickPage);
  const toolbar = useToolbarOverflow();
  const temporaryDraftIndicator = editorDisplayPreferences.temporaryDraftIndicator !== false;
  const singleWindowTitle = stableMode === "single" && !quickPair;
  useWindowDocumentTitle(windowLibraryContext, singleWindowTitle && editorDisplayPreferences.quickIdeaMode,
    rangeTitle ?? (stableDocument ? documentDisplayTitle(stableDocument, editorDisplayPreferences.showDraftTitles) : null),
    singleWindowTitle && temporaryDraftIndicator && Boolean(stableDocument?.temporaryDraft && !stableDocument.body.trim()),
    singleWindowTitle ? stableDocument?.id : undefined,
    !quickPair && stableMode === "flow" && !(stableSearch && searchWholeLibrary) && tagNameFromViewId(activeFolderId) ? activeFolderId : undefined);
  const activeAiTask = aiQueue.jobs.find((job) => !job.options.sideDraft && job.documentId === activeDocumentId && job.status === "running");
  const activeAiFailure = aiQueue.jobs.find((job) =>
    !job.options.sideDraft && job.documentId === activeDocumentId && job.status === "failed" && unreadJobIds.includes(job.id));
  const singleViewAiStatusText = activeAiFailure
    ? `AI 异常 · ${activeAiFailure.error ?? "请打开 AI 队列查看"}`
    : activeAiTask ? `AI · 正在${AI_JOB_KIND_LABELS[activeAiTask.kind]}` : null;
  const activePolishCompleted = Boolean(
    activeDocument && completedPolishDocumentIds.has(activeDocument.id)
  );
  const canSaveCurrentCollection = !searchQuery.trim() && Boolean(
    activeStoredFolder || tagNameFromViewId(activeFolderId)
  );
  const defaultImportFolderId =
    activeStoredCollection?.sourceKind === "folder" && activeStoredCollection.sourceAvailable
      ? activeStoredCollection.sourceId ?? "inbox"
      : activeAggregateView
      ? ROOT_FOLDER_ID
      : activeFolderId === "inbox" || folders.some((folder) => folder.id === activeFolderId)
      ? activeFolderId
      : ROOT_FOLDER_ID;
  const importFolderId = transferTargetFolderId ?? defaultImportFolderId;
  const importDestinations = useMemo(() => {
    const rows = [{ id: ROOT_FOLDER_ID, name: ROOT_FOLDER_LABEL, depth: 0 }];
    const add = (branches: ReturnType<typeof buildSidebarFolderTree>) => { for (const { folder, depth, children } of branches) {
      if (folder.id !== ROOT_FOLDER_ID) { rows.push({ id: folder.id, name: folder.name, depth }); add(children); }
    } };
    if (transferOpen) add(buildSidebarFolderTree(folders));
    return rows;
  }, [folders, transferOpen]);
  const importedAiDocumentIds = useMemo(() => {
    const reports = [importReport, docxImportReport];
    const ids = reports.flatMap((report) => report?.importedDocumentIds ?? []);
    return [...new Set(ids)];
  }, [docxImportReport, importReport]);
  const aiQueueTargetIds = useMemo(() => {
    const selected = selectedFlowDocuments
      .filter((document) => !document.isDraft && document.body.trim())
      .map((document) => document.id);
    if (selected.length > 0) return selected;
    return activeDocument && !activeDocument.isDraft && activeDocument.body.trim()
      ? [activeDocument.id]
      : [];
  }, [activeDocument, selectedFlowDocuments]);
  const modelLibrary = windowLibraryContext?.libraryId;
  const modelMenus = useAiModelMenus(ai, {
    toolbar: activeDocument ? JSON.stringify([modelLibrary, activeDocument.id]) : null,
    manual: aiQueueOpen && aiQueueTargetIds.length ? JSON.stringify([modelLibrary, [...aiQueueTargetIds].sort()]) : null,
    import: transferOpen && !importAiPromptDismissed && importedAiDocumentIds.length
      ? JSON.stringify([modelLibrary, [...importedAiDocumentIds].sort()]) : null,
    settings: settingsOpen && settingsSection === "ai" ? "settings" : null
  }, (provider) => {
    setManageAiInterface({ provider });
    setSettingsSection("ai");
    setSettingsOpen(true);
  });
  useEffect(() => {
    if (!manageAiInterface) return;
    if (!settingsOpen) {
      setManageAiInterface(null);
      return;
    }
    if (settingsSection !== "ai") return;
    const frame = requestAnimationFrame(() => {
      const field = document.getElementById(`ai-interface-${manageAiInterface.provider}`);
      field?.closest("details")?.setAttribute("open", "");
      field?.scrollIntoView({ block: "center" });
      field?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [manageAiInterface, settingsOpen, settingsSection]);
  const aiQueueTargetLabel = selectedDocumentIds.length > 0
    ? `左侧已选择 ${aiQueueTargetIds.length} 篇可处理文档`
    : activeDocument && !activeDocument.isDraft
      ? `当前文档《${displayTitle(activeDocument)}》`
      : "请先打开一篇文档，或在左侧选择多篇";
  const aiQueuePendingCount = aiQueue.jobs.filter((job) =>
    job.status === "queued" || job.status === "running" || job.status === "awaiting_review" || job.status === "failed"
  ).length;
  const nextQueuedAiJob = aiQueue.jobs.find((job) => job.status === "queued") ?? null;
  const aiQueueBlockedReason = !nextQueuedAiJob || aiQueue.processing
    ? null
    : ai.activeTask
      ? "另一项 AI 任务正在运行；完成后会继续。"
      : ai.taskConfigurationError(nextQueuedAiJob.kind, nextQueuedAiJob);
  const queueReviewJob = queueReviewJobId
    ? aiQueue.jobs.find((job) => job.id === queueReviewJobId) ?? null
    : null;
  useEffect(() => {
    if (!queueReviewJobId || !aiQueue.hasSnapshot || queueReviewJob) return;
    setTitleSuggestionOpen(false); setPolishSuggestionOpen(false); setOrganizationSuggestionOpen(false);
    setTitleCandidate(null); setPolishCandidate(null); setOrganizationCandidate(null);
    setQueueReviewJobId(null);
  }, [queueReviewJobId, queueReviewJob, aiQueue.hasSnapshot]);
  const sideReviewTarget = queueReviewJob && sideAiTarget(queueReviewJob);
  const titleSuggestionProvider = queueReviewJob?.kind === "title"
    ? queueReviewJob.provider
    : ai.activeTask?.kind === "title"
      ? ai.activeTask.provider
      : ai.settings.titleProvider;
  const organizationSuggestionProvider = queueReviewJob?.kind === "organization"
    ? queueReviewJob.provider
    : ai.activeTask?.kind === "organization"
      ? ai.activeTask.provider
      : ai.settings.organizationProvider;
  const polishSuggestionProvider = polishCandidate?.provider ?? (
    queueReviewJob?.kind === "polish" ? queueReviewJob.provider : ai.settings.polishProvider
  );
  const aiBulkApplicableJobs = useMemo(
    () => bulkApplicableAiJobs(aiQueue.jobs),
    [aiQueue.jobs]
  );
  const failedSaveStatuses = documents
    .map((document) => ({ document, status: statuses[document.id] }))
    .filter(({ status }) => status?.state === "error");
  const firstSaveError = failedSaveStatuses[0]?.status.message;
  const conflictedSaveStatuses = documents
    .map((document) => ({ document, status: statuses[document.id] }))
    .filter(({ status }) => status?.state === "conflict");
  const firstConflict = conflictedSaveStatuses[0];
  const saveFeedbackStatus = firstConflict?.status ?? failedSaveStatuses[0]?.status;

  const resolveFirstBodyConflict = useCallback(
    async (resolution: "reload" | "overwrite") => {
      if (!firstConflict) return;
      const title = displayTitle(firstConflict.document);
      if (!await ask(resolution === "reload"
        ? { title: `采用其他窗口的《${title}》？`, detail: "本窗口还没保存的文字会丢失。", confirm: "采用", danger: true }
        : { title: `保留本窗口的《${title}》？`, detail: "其他窗口保存的那一版会进入历史。", confirm: "保留" })) return;
      setConflictBusy(true);
      await resolveBodyConflict(firstConflict.document.id, resolution);
      setConflictBusy(false);
    },
    [firstConflict, resolveBodyConflict, displayTitle]
  );

  const refreshEmbeddingIndexStatus = useCallback(async () => {
    setEmbeddingIndexLoading(true);
    setEmbeddingIndexError(null);
    try {
      const status = await getVaultEmbeddingIndexStatus(ai.settings.embeddingModel);
      setEmbeddingIndexStatus(status);
      return status;
    } catch (error) {
      setEmbeddingIndexError(String(error));
      return null;
    } finally {
      setEmbeddingIndexLoading(false);
    }
  }, [ai.settings.embeddingModel]);

  useEffect(() => {
    if (loading || loadError) return;
    void refreshEmbeddingIndexStatus();
  }, [embeddingIndexRevision, loadError, loading, refreshEmbeddingIndexStatus]);

  useEffect(() => {
    if (!loading && !loadError && windowLibraryContext) void scheduleResourceCleanup().catch(() => {});
  }, [loading, loadError, windowLibraryContext?.libraryId, windowLibraryContext?.bindingGeneration]);

  useEmbeddingMaintenance({
    enabled: !loading && !loadError && ai.settings.semanticSearchEnabled,
    context: windowLibraryContext,
    baseUrl: ai.settings.baseUrl,
    model: ai.settings.embeddingModel,
    onReport: report => {
        if (report.status) setEmbeddingIndexStatus(report.status);
        if (report.notice) {
          setEmbeddingIndexError(report.notice);
          setEmbeddingMaintenanceNotice("语义索引自动更新暂未成功，关键词搜索和有效旧索引仍可使用。");
        } else if (report.maintenanceState === "updated" || report.maintenanceState === "up_to_date") {
          setEmbeddingIndexError(null);
          setEmbeddingMaintenanceNotice(null);
        }
        if (report.rebuilt) setEmbeddingIndexRevision((current) => current + 1);
    },
    onError: error => setEmbeddingIndexError(error.replace(/^Error:\s*/, ""))
  });

  useEffect(() => {
    const requestId = ++semanticSearchRequestRef.current;
    const query = searchQuery.trim();
    if (
      !fuzzySearchEnabled || searchFields !== "all" ||
      !ai.settings.embeddingModel ||
      query.length < 2 ||
      !embeddingIndexStatus?.indexedDocumentCount
    ) {
      setSemanticResult(null);
      setSemanticSearchState("idle");
      return;
    }
    setSemanticSearchState("searching");
    const timer = window.setTimeout(() => {
      const documentsAtRequest = searchDocumentMap.current;
      void searchVaultSemantically(
        ai.settings.baseUrl,
        ai.settings.embeddingModel,
        query
      ).then((hits) => {
        if (semanticSearchRequestRef.current !== requestId) return;
        setSemanticResult({ key: semanticKey, hits: hits.flatMap(hit => {
          const doc = documentsAtRequest.get(hit.documentId);
          if (!doc || doc.draftVisible === false || doc.status === "trashed") return [];
          if (hit.endOffset > hit.startOffset) {
            const passage = doc.body.slice(hit.startOffset, hit.endOffset).trim().replace(/\s+/gu, " ");
            const preview = hit.snippet.replace(/…$/u, "");
            if (!preview || !passage.startsWith(preview)) return [];
          }
          return [{ ...hit, sourceBody: doc.body }];
        }) });
        setSemanticSearchState("ready");
      }).catch(() => {
        if (semanticSearchRequestRef.current !== requestId) return;
        setSemanticResult(null);
        setSemanticSearchState("error");
      });
    }, 360);
    return () => {
      window.clearTimeout(timer);
      semanticSearchRequestRef.current++;
    };
  }, [
    ai.settings.baseUrl,
    ai.settings.embeddingModel,
    fuzzySearchEnabled, semanticKey,
    embeddingIndexRevision,
    embeddingIndexStatus?.indexedDocumentCount,
    searchQuery, searchFields
  ]);

  const fuzzySearchHint = !ai.settings.embeddingModel ? "尚未选择本机向量模型"
    : embeddingIndexLoading ? "正在读取本机索引"
    : embeddingIndexBusy ? "正在后台重建本机索引"
    : embeddingIndexError && !embeddingIndexStatus?.indexedDocumentCount ? "无法读取本机索引"
    : !embeddingIndexStatus?.indexedDocumentCount ? "当前库尚未建立语义索引"
    : semanticSearchState === "error" ? "本机语义检索暂不可用"
    : undefined;
  const semanticSearchStatus = !searchQuery.trim()
    ? null
    : searchFields !== "all" ? `关键词检索 · 仅${searchFields === "title" ? "标题" : "正文"}`
    : fuzzySearchEnabled && semanticSearchState === "searching" ? "关键词结果已就绪 · 正在补充语义结果…"
    : fuzzySearchEnabled && semanticSearchState === "ready" ? `混合检索 · ${semanticCandidateCount} 个语义候选`
    : "关键词检索";

  const rebuildEmbeddingIndex = useCallback(async () => {
    if (embeddingIndexBusy || !ai.settings.embeddingModel) return null;
    setEmbeddingIndexBusy(true);
    setEmbeddingIndexError(null);
    try {
      if (!(await flushAll())) {
        setEmbeddingIndexError("仍有文档尚未保存，语义索引没有开始重建。");
        return null;
      }
      const report = await rebuildVaultEmbeddingIndex(
        ai.settings.baseUrl,
        ai.settings.embeddingModel
      );
      setEmbeddingIndexRevision((current) => current + 1);
      return report;
    } catch (error) {
      setEmbeddingIndexError(String(error));
      return null;
    } finally {
      setEmbeddingIndexBusy(false);
    }
  }, [ai.settings.baseUrl, ai.settings.embeddingModel, embeddingIndexBusy, flushAll]);

  const deleteEmbeddingIndex = useCallback(async () => {
    if (embeddingIndexBusy || !embeddingIndexStatus?.storedChunkCount) return null;
    if (!await ask({ title: "删除语义索引？", detail: "文档不受影响，索引可以重新建立。", confirm: "删除" })) return null;
    setEmbeddingIndexBusy(true);
    setEmbeddingIndexError(null);
    try {
      const report = await deleteVaultEmbeddingIndex();
      setSemanticResult(null);
      setEmbeddingIndexRevision((current) => current + 1);
      return report;
    } catch (error) {
      setEmbeddingIndexError(String(error));
      return null;
    } finally {
      setEmbeddingIndexBusy(false);
    }
  }, [embeddingIndexBusy, embeddingIndexStatus?.storedChunkCount]);

  useEffect(() => {
    if (createBlankOnOpen && !loading && !initialSelectionAppliedRef.current) {
      initialSelectionAppliedRef.current = true;
      const folderId = initialFolderId ?? initialWorkspace?.newDocumentFolderId ?? resolveCreationFolder(
        folders, documentMap, initialWorkspace?.activeDocumentId, editorDisplayPreferences.createOutsideResolved);
      void createDraft(folderId).then((draftId) => {
        setSidebarRevealRequest({ id: draftId, kind: "document", space: "library", requestId: crypto.randomUUID() });
        setEditorRevealRequest({ documentId: draftId, anchor: 0, head: 0, requestId: ++editorRevealRequestIdRef.current });
        setActiveFolderId(folderId);
        setSearchQuery("");
        if (editorDisplayPreferences.multiTabEnabled) {
          setPinnedIds(current => pinDocumentAtStart(current, draftId));
        } else setPreviewId(draftId);
        setActiveDocumentId(draftId);
        setViewMode("single");
      }).catch((error) => {
        setWindowActionError(`无法新建文档：${String(error)}`);
      }).finally(() => setInitialSelectionReady(true));
      window.history.replaceState(null, "", `${window.location.pathname}?window=workspace`);
      return;
    }
    if (initialFolderId && !createBlankOnOpen && !loading && !initialSelectionAppliedRef.current) {
      initialSelectionAppliedRef.current = true;
      setActiveFolderId(initialFolderId);
      setInitialSelectionReady(true);
      return;
    }
    if (!shouldInitializeWindowSelection({
      loading,
      selectionAlreadyApplied: initialSelectionAppliedRef.current,
      activeDocumentId,
      documentCount: documents.length
    })) {
      if (!loading && !createBlankOnOpen && (activeDocumentId || documents.length === 0)) {
        initialSelectionAppliedRef.current = true;
        setInitialSelectionReady(true);
      }
      return;
    }
    const requestedDocumentId = (initialSession ? initialWorkspace?.activeDocumentId : initialDocumentId ?? initialWorkspace?.activeDocumentId) ?? null;
    const requestedDocument = requestedDocumentId
      ? documentMap.get(requestedDocumentId) ?? null
      : null;
    const targetDocumentId = requestedDocument?.id ?? (initialSession || initialDocumentId ? null : chooseInitialWindowDocumentId(
      null,
      folderDocuments.length > 0
        ? folderDocuments.map((document) => document.id)
        : listedDocuments.map((document) => document.id)
    ));
    if (!targetDocumentId) {
      initialSelectionAppliedRef.current = true;
      setInitialSelectionReady(true);
      return;
    }
    const targetDocument = documentMap.get(targetDocumentId);
    initialSelectionAppliedRef.current = true;
    const scopeExists = folders.some(folder => folder.id === activeFolderId) || Boolean(activeStoredCollection || activeAggregateFolder) ||
      [ROOT_FOLDER_ID, RECENT_FOLDER_ID, AGGREGATE_ROOT_VIEW_ID].includes(activeFolderId) ||
      documents.some(document => document.tags.includes(tagNameFromViewId(activeFolderId) ?? ""));
    if (targetDocument && ((initialDocumentId && !initialSession) || !initialWorkspace || !requestedDocument || !scopeExists)) setActiveFolderId(targetDocument.folderId);
    if (initialDocumentId && !initialSession && editorDisplayPreferences.multiTabEnabled) setPinnedIds([targetDocumentId]);
    else if (!initialSession) setPreviewId(targetDocumentId);
    setActiveDocumentId(targetDocumentId);
    setInitialSelectionReady(true);
  }, [
    activeDocumentId,
    createBlankOnOpen,
    createDraft,
    documentMap,
    documents,
    folderDocuments,
    initialDocumentId,
    initialFolderId,
    loading
  ]);

  useEffect(() => {
    const documentId = activeDocument?.id;
    if (!documentId || activeDocument.isDraft || ai.polishing) return;
    let cancelled = false;

    void loadPendingPolishCandidate(documentId)
      .then((candidate) => {
        if (cancelled) return;
        setCompletedPolishDocumentIds((current) => {
          const next = new Set(current);
          if (candidate) next.add(documentId);
          else next.delete(documentId);
          return next;
        });
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
    };
  }, [activeDocument?.id, activeDocument?.isDraft, ai.polishing, loadPendingPolishCandidate]);

  const flushActiveDocument = useCallback(async () => {
    if (!(await flushTitleDrafts())) return false;
    return flushDocument(activeDocumentId);
  }, [activeDocumentId, flushDocument, flushTitleDrafts]);

  const captureVisit = useCallback((id: string | null): DocumentVisit | null => {
    if (!id) return null;
    const stored = windowDocumentViewStates.get(id) ?? documentMap.get(id)?.viewState;
    const root = window.document.querySelector<HTMLElement>(".workspace .flow-scroll, .workspace .single-view");
    const editor = root ? editorWithin(root, id) : null;
    const view = stored ? { ...stored, ...(editor ? { anchor: editor.state.selection.main.anchor, head: editor.state.selection.main.head,
      scrollTop: root!.scrollTop, scrollAnchor: captureEditorScrollAnchor(root!, id) } : {}) } : undefined;
    return { documentId: id, view };
  }, [windowDocumentViewStates, documentMap]);
  const recordVisit = useCallback((origin: DocumentVisit | null, documentId: string) => {
    navigationHistory.current.record(origin, captureVisit(documentId) ?? { documentId });
    refreshNavigation(value => value + 1);
  }, [captureVisit]);

  const quickCapture = useCallback(async (presentation: StartupWindowOptions = {}, startupArguments?: string[], creationFolderId?: string) => {
    if (windowTransitionRef.current) return;
    const request = ++newDocumentRequestRef.current;
    const folderId = creationFolderId ?? creationFolderRef.current;
    if (!(await Promise.all([flushActiveDocument(), flushFolderFlowViewStates()])).every(Boolean)) return;
    if (quickPair && !(await flushAll())) return;
    // A close or library switch may have started while the previous body saved.
    if (windowTransitionRef.current) return;
    if (!editorDisplayPreferences.multiTabEnabled) {
      setWindowActionError(null);
      try {
        const { mode, sidebar } = presentation;
        const handed = startupArguments ?? (mode || sidebar ? ["ThoughtRail", ...(mode ? [`--mode=${mode}`] : []), ...(sidebar ? [`--sidebar=${sidebar}`] : [])] : null);
        if (handed) await openWorkspaceWindow(null, { newDocument: true, startupArguments: handed,
          beforeOpen: id => publishSidebarWindowSeed(id, sidebarExpansionSession, undefined, undefined, folderId) });
        else await openWindowWithSidebarState(null, { newDocument: true, creationFolderId: folderId });
      } catch (error) {
        setWindowActionError(`无法在 ThoughtRail 新窗口中新建文档：${String(error)}`);
      }
      return;
    }
    let draftId: string;
    try {
      draftId = await createDraft(folderId);
    } catch (error) {
      setWindowActionError(`无法新建文档：${String(error)}`);
      return;
    }
    // Pin every committed creation, even if a later click finished first.
    // UI pinning deliberately does not call any draft-retention command.
    createdTabRequestsRef.current.set(draftId, request);
    setPinnedIds(current => appendCreatedDocument(current, draftId, createdTabRequestsRef.current));
    if (request !== newDocumentRequestRef.current) return;
    recordVisit(captureVisit(peekOriginRef.current?.documentId ?? activeDocumentId), draftId);
    peekOriginRef.current = null;
    setPreviewGuideHeld(false);
    setActiveFolderId(folderId);
    setSearchQuery("");
    setActiveDocumentId(draftId);
    setSidebarRevealRequest({ id: draftId, kind: "document", space: "library", requestId: crypto.randomUUID() });
    setEditorRevealRequest({ documentId: draftId, anchor: 0, head: 0, requestId: ++editorRevealRequestIdRef.current });
    const nextPresentation = startupPresentation(presentation, { sidebarHidden, viewMode: "single", display: editorDisplayPreferences }, true);
    if (presentation.sidebar) setSidebarHidden(nextPresentation.sidebarHidden);
    if (presentation.mode) setEditorDisplayPreferences(nextPresentation.display);
    setViewMode(nextPresentation.viewMode);
    setDocumentSelectionMode(false);
    setSelectedDocumentIds([]);
    setSelectedFlowOnly(false);
    setReorderModeActive(false);
  }, [
    createDraft,
    openWindowWithSidebarState,
    editorDisplayPreferences, sidebarHidden, sidebarExpansionSession,
    activeDocumentId, captureVisit, recordVisit, quickPair, flushAll,
    flushActiveDocument,
    flushFolderFlowViewStates
  ]);

  useEffect(() => {
    if (loading || loadError) return;
    return receiveLaunchRequests(async (request) => {
      try {
        if (request.error) throw new Error(request.error);
        if (windowTransitionRef.current) throw new Error("当前窗口正在关闭或切换库，请在完成后重试新建。");
        const targeted = request.arguments.some(arg => /^--library-(?:id|path)(?:=|$)/.test(arg));
        if (request.options?.folderPath) {
          if (!(await flushActiveDocument()) || !(await flushFolderFlowViewStates())) return;
          await openWorkspaceWindow(null, { newDocument: Boolean(request.options.newDocument), startupArguments: request.arguments,
            beforeOpen: id => publishSidebarWindowSeed(id, sidebarExpansionSession) });
          return;
        }
        const folderId = creationFolderRef.current;
        if (!targeted) { await quickCapture(request.options ?? {}, request.arguments, folderId); return; }
        await openWorkspaceWindow(null, { newDocument: true, startupArguments: request.arguments,
          beforeOpen: (id) => publishSidebarWindowSeed(id, sidebarExpansionSession, undefined, undefined, folderId) });
      } catch (error) { setWindowActionError(`无法处理启动请求：${String(error)}`); }
    });
  }, [loading, loadError, quickCapture, sidebarExpansionSession]);

  const endPeek = useCallback(() => {
    setPreviewGuideHeld(false);
    const origin = peekOriginRef.current;
    if (origin) {
      peekOriginRef.current = null;
      setActiveDocumentId(origin.documentId);
      setPreviewIdState(origin.previewId);
      setActiveFolderId(origin.folderId);
      setViewMode(origin.viewMode);
      setSearchQuery(origin.searchQuery);
      setSelectedDocumentIds(origin.selectedIds);
      setSelectedFlowOnly(origin.selectedOnly);
    }
  }, []);

  const navigateDocumentSafely = useCallback(async (documentId: string, commit: () => void, recordHistory = true) => {
    if (windowTransitionRef.current) return false;
    if (documentId === activeDocumentId && !peekOriginRef.current) { commit(); return true; }
    const originId = peekOriginRef.current?.documentId ?? activeDocumentId;
    const originVisit = captureVisit(originId);
    const closesOrigin = !editorDisplayPreferences.multiTabEnabled && viewMode === "single" &&
      Boolean(originId && originId !== documentId);
    windowTransitionRef.current = true;
    setWindowClosing(true);
    setWindowActionError(null);
    try {
      if (!(await flushActiveDocument()) || !(await flushFolderFlowViewStates())) return false;
      if (quickPair && !quickPair.ids.includes(documentId) && !(await flushAll())) return false;
      if (originId && originId !== activeDocumentId && !(await flushDocument(originId))) return false;
      const opened = [...new Set([...openDocumentIdsRef.current, ...(originId ? [originId] : [])])];
      let receipt: { deletedIds: string[]; warnings: string[] } | undefined;
      if (closesOrigin && originId) {
        await registerWindowDocuments(opened, temporaryPreviewIdsRef.current);
        receipt = await replaceWindowDocument(originId,
          [...new Set([...opened.filter(id => id !== originId), documentId])],
          editorDisplayPreferences.autoDiscardClearedDrafts, temporaryPreviewIdsRef.current.filter(id => id !== documentId));
      } else {
        // Prepare the target before changing UI; failed reads leave the old page intact.
        await registerWindowDocuments([...new Set([...opened, documentId])], temporaryPreviewIdsRef.current.filter(id => id !== documentId));
      }
      peekOriginRef.current = null;
      setPreviewGuideHeld(false);
      // Scroll capture is frame-coalesced. The position visible just before
      // switching is also the one to remember for an ordinary tab reopen.
      if (viewMode === "single" && originVisit?.view && originVisit.documentId !== documentId) {
        const { anchor, head, scrollTop, scrollAnchor } = originVisit.view;
        updateWindowViewState(originVisit.documentId, { anchor, head, scrollTop, scrollAnchor });
      }
      if (recordHistory) recordVisit(originVisit, documentId);
      if (quickPair && !quickPair.ids.includes(documentId)) setQuickPair(undefined);
      commit();
      if (receipt) {
        if (receipt.warnings.length) setWindowActionError(receipt.warnings.join("；"));
        void broadcastVaultChange(originId!, "library").catch(error =>
          setWindowActionError(`文档已关闭，但同步通知失败：${String(error)}`));
        void syncFromVault();
      }
      return true;
    } catch (error) {
      setWindowActionError(`没有切换文档：${String(error)}`);
      return false;
    } finally {
      windowTransitionRef.current = false;
      setWindowClosing(false);
    }
  }, [activeDocumentId, documentMap, editorDisplayPreferences.multiTabEnabled,
    editorDisplayPreferences.autoDiscardClearedDrafts, flushActiveDocument, flushDocument,
    flushFolderFlowViewStates, flushAll, syncFromVault, viewMode, captureVisit, recordVisit, updateWindowViewState, quickPair]);

  const activateDocument = useCallback(async (documentId: string) => {
    if (documentId === activeDocumentId) return;
    await navigateDocumentSafely(documentId, () => setActiveDocumentId(documentId));
  }, [activeDocumentId, navigateDocumentSafely]);

  const commitDocumentPreview = useCallback((documentId: string, searchMatch?: DocumentSearchMatch, folderId?: string, alone = false) => {
    const current = searchDocumentMap.current.get(documentId);
    if (searchMatch && (!current || current.draftVisible === false || current.status === "trashed")) return;
    const onStale = () => setFolderActionNotice("正文已更改，请重新选择要定位的命中。");
    let reveal: EditorRevealRequest | null = null;
    if (current && searchMatch?.documentStart != null && searchMatch.documentEnd != null) {
      const range = resolveEditorReveal({ anchor: searchMatch.documentStart, head: searchMatch.documentEnd,
        sourceBody: searchMatch.sourceBody }, current.body);
      if (!range) { onStale(); return; }
      reveal = { documentId, ...range, sourceBody: current.body, requestId: ++editorRevealRequestIdRef.current, onStale };
    }
    setSidebarRevealRequest(null);
    const inFlow = !alone && viewMode === "flow" && (folderDocuments.some(doc => doc.id === documentId) || visibleFlowDocuments.some(doc => doc.id === documentId));
    if (inFlow) {
      if (!visibleFlowDocuments.some(doc => doc.id === documentId)) setSelectedFlowOnly(false);
      setFlowNavigation({ documentId, requestId: crypto.randomUUID() });
    } else if (viewMode === "flow") {
      // Not on this page: it opens by itself, and the flow waits on its tab.
      flowLeftWithRef.current = activeDocumentId;
      setSearchQuery("");
      setSelectedFlowOnly(false);
      setViewMode("single");
    }
    if (reveal && viewMode !== "flow") setViewMode("single");
    setEditorRevealRequest(reveal);
    if (folderId !== undefined) {
      if (folders.some(folder => folder.id === folderId)) lastOrdinaryFolderRef.current = folderId;
      setActiveFolderId(folderId);
      setDocumentSelectionMode(false);
      setSelectedDocumentIds([]);
      setSelectedFlowOnly(false);
      setReorderModeActive(false);
    }
    if (!inFlow) setPreviewId(documentId);
    setActiveDocumentId(documentId);
  }, [folders, setPreviewId, viewMode, folderDocuments, visibleFlowDocuments, setFolderActionNotice, activeDocumentId]);

  const travelDocuments = useCallback(async (direction: -1 | 1) => {
    if (windowTransitionRef.current) return;
    const history = navigationHistory.current;
    const index = history.target(direction, id => documentMap.has(id));
    if (index === null) return;
    const target = history.entries[index];
    const origin = captureVisit(peekOriginRef.current?.documentId ?? activeDocumentId);
    const mode = peekOriginRef.current?.viewMode ?? viewMode;
    const success = await navigateDocumentSafely(target.documentId, () => {
      setViewMode(mode);
      if (target.view) setWindowDocumentViewStates(current => new Map(current).set(target.documentId, { ...target.view!, updatedAt: Date.now() }));
      commitDocumentPreview(target.documentId, undefined, mode === "flow" && !folderDocuments.some(d => d.id === target.documentId) ? documentMap.get(target.documentId)?.folderId : undefined);
      if (mode === "flow") setFlowNavigation({ documentId: target.documentId, requestId: crypto.randomUUID(), readingAnchor: target.view?.scrollAnchor });
    }, false);
    if (success) { history.arrive(index, origin); refreshNavigation(value => value + 1); }
  }, [captureVisit, activeDocumentId, viewMode, documentMap, folderDocuments, navigateDocumentSafely, commitDocumentPreview]);

  const previewDocument = useCallback(async (documentId: string, searchMatch?: DocumentSearchMatch) => {
    const targetFolder = viewMode === "flow" && !folderDocuments.some(doc => doc.id === documentId)
      ? documentMap.get(documentId)?.folderId : undefined;
    await navigateDocumentSafely(documentId, () => commitDocumentPreview(documentId, searchMatch, targetFolder));
  }, [navigateDocumentSafely, commitDocumentPreview, viewMode, folderDocuments, documentMap]);

  const navigateTreeDocument = useCallback(async (folderId: string, documentId: string, searchMatch?: DocumentSearchMatch) => {
    if (documentMap.get(documentId)?.folderId !== folderId) return;
    await navigateDocumentSafely(documentId, () => commitDocumentPreview(documentId, searchMatch,
      viewMode === "flow" && folderDocuments.some(doc => doc.id === documentId) ? undefined : folderId));
  }, [documentMap, navigateDocumentSafely, commitDocumentPreview, viewMode, folderDocuments]);

  const navigateAggregateDocument = useCallback(async (viewId: string, documentId: string, searchMatch?: DocumentSearchMatch) => {
    if (!aggregateSnapshot || !isAggregateViewId(viewId) ||
        !aggregateDocumentsForView(documents, aggregateSnapshot, viewId).some(document => document.id === documentId)) return;
    await navigateDocumentSafely(documentId, () => commitDocumentPreview(documentId, searchMatch,
      viewMode === "flow" && folderDocuments.some(doc => doc.id === documentId) ? undefined : viewId));
  }, [aggregateSnapshot, documents, navigateDocumentSafely, commitDocumentPreview, viewMode, folderDocuments]);

  const navigateTagDocument = useCallback(async (viewId: string, documentId: string, searchMatch?: DocumentSearchMatch) => {
    const tag = tagNameFromViewId(viewId)?.toLocaleLowerCase();
    if (!tag || !documentMap.get(documentId)?.tags.some(value => value.toLocaleLowerCase() === tag)) return;
    await navigateDocumentSafely(documentId, () => commitDocumentPreview(documentId, searchMatch,
      viewMode === "flow" && folderDocuments.some(doc => doc.id === documentId) ? undefined : viewId));
  }, [documentMap, navigateDocumentSafely, commitDocumentPreview, viewMode, folderDocuments]);

  const keepPreviewTab = useCallback((documentId: string) => {
    setPinnedIds(current => pinDocumentAtStart(current, documentId));
    setPreviewId(current => current === documentId ? null : current);
  }, [setPreviewId]);

  const pinDocument = useCallback(async (documentId: string) => {
    if (!editorDisplayPreferences.multiTabEnabled) { await previewDocument(documentId); return; }
    await navigateDocumentSafely(documentId, () => {
      keepPreviewTab(documentId);
      setActiveDocumentId(documentId);
    });
  }, [editorDisplayPreferences.multiTabEnabled, navigateDocumentSafely, previewDocument, keepPreviewTab]);

  const openCompleteWindow = useCallback(
    async (documentId: string) => {
      const document = documentMap.get(documentId);
      if (!document || document.isDraft) return;
      setWindowActionError(null);
      const saved = await flushDocument(document.id);
      if (!saved) {
        setWindowActionError(
          statuses[document.id]?.message ?? "正文尚未安全保存，ThoughtRail 新窗口没有打开。"
        );
        return;
      }
      try {
        await openWindowWithSidebarState(document.id);
      } catch (error) {
        setWindowActionError(`无法打开 ThoughtRail 新窗口：${String(error)}`);
      }
    },
    [documentMap, flushDocument, statuses, openWindowWithSidebarState]
  );

  const resumeEditorAfterClose = useRef<{
    documentId: string;
    anchor: number;
    head: number;
    scrollTop: number;
  } | null>(null);
  useEffect(() => {
    const saved = resumeEditorAfterClose.current;
    if (!saved || windowClosing) return;
    if (saved.documentId !== activeDocumentId || documentLeases.error) {
      resumeEditorAfterClose.current = null;
      return;
    }
    if (!documentLeases.ready) return;
    resumeEditorAfterClose.current = null;
    if (document.activeElement !== document.body || !document.hasFocus() || document.querySelector('[aria-modal="true"]')) return;
    const root = document.querySelector<HTMLElement>(".workspace .single-view");
    const editor = root && editorWithin(root, saved.documentId);
    if (!root || !editor) return;
    const length = editor.state.doc.length;
    editor.dispatch({ selection: { anchor: Math.min(saved.anchor, length), head: Math.min(saved.head, length) } });
    editor.focus();
    root.scrollTop = saved.scrollTop;
  }, [activeDocumentId, windowClosing, documentLeases.ready, documentLeases.error]);

  const closePinnedDocument = useCallback(
    async (documentId: string) => {
      if (windowTransitionRef.current) return;
      // Closing any tab temporarily makes this window inert. Changing its set of
      // registered documents can also remount the active CodeMirror editor.
      const root = document.querySelector<HTMLElement>(".workspace .single-view");
      if (root && activeDocumentId && activeDocumentId !== documentId) {
        const editor = editorWithin(root, activeDocumentId);
        if (editor?.hasFocus) {
          const { anchor, head } = editor.state.selection.main;
          resumeEditorAfterClose.current = { documentId: activeDocumentId, anchor, head, scrollTop: root.scrollTop };
        }
      }
      windowTransitionRef.current = true;
      setWindowClosing(true);
      try {
        if (!(await flushTitleDrafts()) || !(await flushDocument(documentId))) return;
        await registerWindowDocuments(openDocumentIdsRef.current, temporaryPreviewIdsRef.current);
        const receipt = await closeDocumentTab(documentId, editorDisplayPreferences.autoDiscardClearedDrafts);
        if (!receipt.deletedIds.includes(documentId)) {
          await invoke("remember_closed_tab", { documentId, viewState: windowDocumentViewStates.get(documentId) ?? null,
            bindingGeneration: windowLibraryContext?.bindingGeneration }).catch(error =>
            console.warn("无法登记最近关闭的标签", error));
        }
        setPinnedIds((current) => current.filter((id) => id !== documentId));
        setPreviewId((current) => current === documentId ? null : current);
        if (activeDocumentId === documentId && viewMode === "single") setActiveDocumentId(neighbourTab(orderedDocumentTabIds(previewId, pinnedIds, documentMap), documentId));
        if (receipt.warnings.length) setWindowActionError(receipt.warnings.join("；"));
        await broadcastVaultChange(documentId, "library");
        await syncFromVault();
      } catch (error) {
        setWindowActionError(`文档关闭未完成：${String(error)}`);
      } finally {
        windowTransitionRef.current = false;
        setWindowClosing(false);
      }
    },
    [activeDocumentId, documentMap, flushDocument, flushTitleDrafts, pinnedIds, previewId, viewMode, editorDisplayPreferences.autoDiscardClearedDrafts, syncFromVault, windowDocumentViewStates, windowLibraryContext?.bindingGeneration]
  );

  const changeFolder = useCallback(
    async (folderId: string) => {
      if (!(await Promise.all([flushActiveDocument(), flushFolderFlowViewStates()])).every(Boolean)) return false;
      if (quickPair && !(await flushAll())) return false;
      setQuickPair(undefined);
      if (folders.some(folder => folder.id === folderId)) lastOrdinaryFolderRef.current = folderId;
      // A jump made in the place being left must not run again in the next one.
      clearEditorNavigation();
      setActiveFolderId(folderId);
      setDocumentSelectionMode(false);
      setSelectedDocumentIds([]);
      setSelectedFlowOnly(false);
      setReorderModeActive(false);
      return true;
    },
    [
      flushActiveDocument,
      flushFolderFlowViewStates,
      folders, quickPair, flushAll, clearEditorNavigation,
    ]
  );

  const changeSearchQuery = useCallback((query: string) => {
    void flushFolderFlowViewStates();
    if (viewMode === "flow") clearEditorNavigation();
    setSearchQuery(query);
    setDocumentSelectionMode(false);
    setSelectedDocumentIds([]);
    setSelectedFlowOnly(false);
    setReorderModeActive(false);
  }, [flushFolderFlowViewStates, viewMode, clearEditorNavigation]);

  const changeSearchWholeLibrary = useCallback((enabled: boolean) => {
    if (viewMode === "flow" && searchQuery.trim()) clearEditorNavigation();
    setSearchWholeLibrary(enabled);
  }, [viewMode, searchQuery, clearEditorNavigation]);

  const changeDocumentSelectionMode = useCallback((active: boolean) => {
    setDocumentSelectionMode(active);
    if (active) setReorderModeActive(false);
    if (!active) {
      setSelectedDocumentIds([]);
      setSelectedFlowOnly(false);
    }
  }, []);
  useDocumentSelectionDismissal(documentSelectionMode && !previewGuideHeld, () => changeDocumentSelectionMode(false));
  useEffect(() => {
    if (documentSelectionMode && selectedDocumentIds.length === 0) changeDocumentSelectionMode(false);
  }, [documentSelectionMode, selectedDocumentIds.length, changeDocumentSelectionMode]);

  const toggleSelectedDocument = useCallback((documentId: string) => {
    setSelectedDocumentIds((current) => toggleDocumentSelection(current, documentId));
  }, []);

  const startQuickPair = async (ids: string[]) => {
    if (windowTransitionRef.current || ids.length !== 2 || ids[0] === ids[1]) return;
    if (!ids.every(id => { const doc = documentMap.get(id); return doc && canPairDocument(doc); })) {
      setWindowActionError("请选择当前库中的两篇可用文档。");
      return;
    }
    windowTransitionRef.current = true;
    setWindowClosing(true);
    try {
      if (!(await flushTitleDrafts()) || !(await flushAll()) || !(await flushFolderFlowViewStates())) return;
      await registerWindowDocuments([...new Set([...openDocumentIdsRef.current, ...ids])], temporaryPreviewIdsRef.current);
      const previous = peekOriginRef.current;
      const anchor = sessionFlowAnchorsRef.current.get(flowViewKey);
      const origin = quickPair?.origin ?? {
        viewMode: previous?.viewMode ?? viewMode, activeId: previous ? previous.documentId : activeDocumentId,
        previewId: previous ? previous.previewId : previewId, folderId: previous?.folderId ?? activeFolderId,
        search: { query: previous?.searchQuery ?? searchQuery, fields: searchFields, wholeLibrary: searchWholeLibrary,
          ...(fuzzySearchOverride !== null && { fuzzy: fuzzySearchOverride }) },
        flowAnchor: anchor ? { key: flowViewKey, anchor } : null,
        selection: { ids: previous?.selectedIds ?? selectedDocumentIds, mode: documentSelectionMode,
          flowOnly: previous?.selectedOnly ?? selectedFlowOnly }
      };
      if (viewMode === "single" && activeDocumentId) {
        const visit = captureVisit(activeDocumentId);
        if (visit?.view) updateWindowViewState(activeDocumentId, visit.view);
      }
      peekOriginRef.current = null;
      setPreviewGuideHeld(false);
      clearEditorNavigation();
      setPairPickerOpen(false);
      setQuickPair({ ids: [ids[0], ids[1]], origin });
      setViewMode("flow");
      setActiveDocumentId(ids[0]);
      setPreviewId(ids[0]);
      setFlowNavigation({ documentId: ids[0], requestId: crypto.randomUUID(), focusEditor: true });
      setSelectedDocumentIds([]);
      setDocumentSelectionMode(false);
      setSelectedFlowOnly(false);
      setReorderModeActive(false);
    } catch (error) {
      setWindowActionError(`临时拼接未完成：${String(error)}`);
    } finally {
      windowTransitionRef.current = false;
      setWindowClosing(false);
    }
  };

  const restoreQuickPairOrigin = useCallback((pair: QuickDocumentPair) => {
    const { origin } = pair;
    const available = (id: string | null) => Boolean(id && documentMap.has(id));
    const activeId = origin.activeId === null || available(origin.activeId) ? origin.activeId :
      pair.ids.find(id => available(id)) ?? null;
    const selected = origin.selection.ids.filter(available);
    returningPairAnchor.current = origin.viewMode === "flow" && origin.flowAnchor && available(origin.flowAnchor.anchor.documentId)
      ? origin.flowAnchor.anchor : null;
    clearEditorNavigation();
    setQuickPair(undefined);
    setActiveFolderId(origin.folderId);
    setViewMode(origin.viewMode);
    setActiveDocumentId(activeId);
    setPreviewId(available(origin.previewId) ? origin.previewId : null);
    setSearchQuery(origin.search.query);
    setSearchFields(origin.search.fields);
    setSearchWholeLibrary(origin.search.wholeLibrary);
    setFuzzySearchOverride(origin.search.fuzzy ?? null);
    setSelectedDocumentIds(selected);
    setDocumentSelectionMode(origin.selection.mode && selected.length > 0);
    setSelectedFlowOnly(origin.selection.flowOnly && selected.length > 0);
  }, [clearEditorNavigation, documentMap, setPreviewId]);

  const dissolveQuickPair = async () => {
    if (!quickPair || windowTransitionRef.current) return;
    windowTransitionRef.current = true;
    setWindowClosing(true);
    try {
      if (await flushTitleDrafts() && await flushAll()) restoreQuickPairOrigin(quickPair);
    } catch (error) {
      setWindowActionError(`组合尚未解散：${String(error)}`);
    } finally {
      windowTransitionRef.current = false;
      setWindowClosing(false);
    }
  };

  useEffect(() => {
    if (!quickPair || loading || loadError || !initialSelectionReady || peekOriginRef.current) return;
    if (viewMode !== "flow") setQuickPair(undefined);
    else if (pairDocuments.length < 2) restoreQuickPairOrigin(quickPair);
  }, [quickPair, pairDocuments.length, loading, loadError, initialSelectionReady, viewMode, restoreQuickPairOrigin]);

  const showSelectedDocuments = useCallback(async () => {
    if (selectedFlowDocuments.length === 0) return;
    if (!(await Promise.all([flushActiveDocument(), flushFolderFlowViewStates()])).every(Boolean)) return;
    if (quickPair && !(await flushAll())) return;
    const firstSelected = selectedFlowDocuments[0];
    setQuickPair(undefined);
    setSelectedFlowOnly(true);
    setViewMode("flow");
    if (!selectedDocumentIds.includes(activeDocumentId ?? "")) setActiveDocumentId(firstSelected.id);
  }, [
    activeDocumentId,
    flushActiveDocument,
    flushFolderFlowViewStates,
    selectedDocumentIds,
    selectedFlowDocuments, quickPair, flushAll
  ]);

  useEffect(() => {
    if (!selectedFlowOnly || peekOriginRef.current) return;
    // The choice belongs to the flow it was made for, whichever way that was left.
    if (viewMode !== "flow" || selectedFlowDocuments.length === 0) {
      setSelectedFlowOnly(false);
      return;
    }
    if (selectedFlowDocuments.some((document) => document.id === activeDocumentId)) return;
    setActiveDocumentId(selectedFlowDocuments[0].id);
  }, [activeDocumentId, selectedFlowDocuments, selectedFlowOnly, viewMode]);

  function peekDocument(documentId: string, fromAggregate = false) {
    if (windowTransitionRef.current || !documentMap.has(documentId)) return;
    aggregatePeek.current = fromAggregate;
    if (!peekOriginRef.current) peekOriginRef.current = {
      documentId: activeDocumentId, folderId: activeFolderId, previewId, viewMode,
      searchQuery, selectedIds: selectedDocumentIds, selectedOnly: selectedFlowOnly, documentIds: [...openDocumentIdsRef.current]
    };
    setActiveDocumentId(documentId);
    setViewMode("single");
  }

  const activateFromFlow = useCallback(
    async (documentId: string) => {
      if (quickPair?.ids.includes(documentId)) { setActiveDocumentId(documentId); return; }
      await navigateDocumentSafely(documentId, () => setActiveDocumentId(documentId));
    },
    [navigateDocumentSafely, quickPair]
  );

  const closeFlowSearch = useCallback(() => {
    // As in the single-document panel, typing continues at the match that was found.
    const fromPanel = document.activeElement?.closest(".floating-search-panel");
    setFlowSearchOpen(false);
    const hitView = resetSearchHit();
    if (!fromPanel) return;
    const scroll = document.querySelector<HTMLElement>(".flow-scroll");
    (hitView ?? (scroll && activeDocumentId ? editorWithin(scroll, activeDocumentId) : null))?.focus();
  }, [activeDocumentId]);

  const revealFlowSearchMatch = useCallback((match: FlowSearchMatch) => {
    recordVisit(captureVisit(activeDocumentId), match.documentId);
    editorRevealRequestIdRef.current += 1;
    setEditorRevealRequest({
      documentId: match.documentId,
      anchor: match.anchor,
      head: match.head,
      requestId: editorRevealRequestIdRef.current
    });
    setActiveDocumentId(match.documentId);
  }, [recordVisit, captureVisit, activeDocumentId]);

  const replaceFlowSearchMatches = useCallback(async (
    replacements: readonly FlowReplacePlanItem[],
    matchCount: number
  ) => {
    if (flowReplaceBusy || replacements.length === 0) return false;
    setFlowReplaceBusy(true);
    setFlowReplaceError(null);
    setFlowReplaceNotice(null);
    try {
      if (!(await flushAll())) {
        setFlowReplaceError("仍有正文未能安全保存，因此没有执行批量替换。");
        return false;
      }
      await replaceVaultDocumentsAtomically(
        replacements.map(({ documentId, expectedBody, newBody }) => ({
          documentId,
          expectedBody,
          newBody
        }))
      );
      void broadcastVaultChange(null, "library").catch((error) => {
        console.warn("批量替换已提交，但未能立即通知其他窗口", error);
      });
      try {
        await reloadDocuments();
        setFlowReplaceNotice(
          `已替换 ${matchCount} 处`
        );
      } catch (error) {
        console.warn("批量替换已提交，但当前窗口未能立即刷新", error);
        setFlowReplaceNotice(
          `已替换 ${matchCount} 处；这扇窗口没有刷新，重新打开文档后可见。`, true
        );
      }
      return true;
    } catch (error) {
      setFlowReplaceError(
        String(error).replace(/^BATCH_REPLACE_CONFLICT:/, "")
      );
      return false;
    } finally {
      setFlowReplaceBusy(false);
    }
  }, [flowReplaceBusy, flushAll, reloadDocuments]);

  const trackFlowViewport = useCallback((documentId: string) => {
    setActiveDocumentId((current) => (current === documentId ? current : documentId));
  }, []);

  const trackFlowAnchor = useCallback(
    (anchor: FlowViewAnchor) => {
      sessionFlowAnchorsRef.current.set(flowViewKey, anchor);
    },
    [flowViewKey]
  );

  const changeViewMode = useCallback(
    async (mode: ViewMode): Promise<boolean> => {
      if (windowTransitionRef.current) return false;
      if (mode === viewMode && !quickPair) return true;
      windowTransitionRef.current = true;
      setWindowClosing(true);
      const showMode = () => {
        clearEditorNavigation();
        setQuickPair(undefined);
        if (mode === "flow" && !flowTargetRef.current) flowFromTopRef.current = false;
        if (mode === "flow" && flowTargetRef.current) {
          setSearchQuery("");
          setActiveFolderId(flowTargetRef.current);
          if (folders.some(folder => folder.id === flowTargetRef.current)) lastOrdinaryFolderRef.current = flowTargetRef.current;
          setSelectedFlowOnly(false); setReorderModeActive(false);
        }
        if (mode === "flow" && viewMode !== "flow") {
          flowOriginRef.current = activeDocumentId;
          // Back on its tab, a flow stands where it was left; opened afresh, it starts at the draft being written.
          enteringFlowRef.current = resumeFlowRef.current ? null : { from: activeDocumentId, left: flowLeftWithRef.current };
        } else if (mode !== "flow") { flowLeftWithRef.current = activeDocumentId; setPreviewId(activeDocumentId); }
        setViewMode(mode);
      };
      try {
        if (!(await Promise.all([flushActiveDocument(), flushFolderFlowViewStates()])).every(Boolean)) return false;
        if (quickPair && !(await flushAll())) return false;
        if (mode === "flow" && !quickPair && !editorDisplayPreferences.multiTabEnabled && !peekOriginRef.current &&
            editorDisplayPreferences.autoDiscardClearedDrafts && activeDocument?.temporaryDraft && !activeDocument.body.trim()) {
          await registerWindowDocuments(openDocumentIdsRef.current, temporaryPreviewIdsRef.current);
          // The existing transaction rechecks current body, qualification and peers.
          // A nonqualifying document is left untouched, including its session state.
          const receipt = await closeDocumentTab(activeDocument.id, true, true);
          if (receipt.deletedIds.includes(activeDocument.id)) {
            setActiveDocumentId(null);
            setPreviewId(null);
            setPinnedIds(current => current.filter(id => id !== activeDocument.id));
            showMode();
            await broadcastVaultChange(activeDocument.id, "delete");
            await syncFromVault();
          }
          if (receipt.warnings.length) setWindowActionError(receipt.warnings.join("；"));
        }
        showMode();
        return true;
      } catch (error) {
        setWindowActionError(`切换一图流未完成：${String(error)}`);
        return false;
      } finally {
        windowTransitionRef.current = false;
        setWindowClosing(false);
      }
    },
    [activeDocument, activeDocumentId, clearEditorNavigation, editorDisplayPreferences.autoDiscardClearedDrafts, editorDisplayPreferences.multiTabEnabled,
      flushActiveDocument, flushFolderFlowViewStates, flushAll, quickPair, syncFromVault, viewMode]
  );

  // Quick record leaves only the page. The directory comes back on the way out, unless it was already away.
  const directoryBeforeQuick = useRef((!windowId || startupOptions.sidebar === "hide") && editorDisplayPreferences.quickIdeaMode && sidebarHidden);
  /** Reads one place as a page. From a single draft the way back is the same draft. */
  const openFlow = async (viewId: string, asPlace = false) => {
    flowFromTopRef.current = asPlace;
    if (asPlace) resumeFlowRef.current = true;
    if (viewMode === "flow") {
      const opened = await changeFolder(viewId);
      if (opened) setSearchQuery("");
      resumeFlowRef.current = false;
      return opened;
    }
    flowTargetRef.current = viewId;
    const opened = await changeViewMode("flow");
    flowTargetRef.current = null;
    if (asPlace) resumeFlowRef.current = false;
    return opened;
  };

  /** From a flow to one draft on its own; the flow waits on its tab. */
  const leaveFlowTo = async (documentId: string) => {
    if (documentId === activeDocumentId) return changeViewMode("single");
    return navigateDocumentSafely(documentId, () => {
      clearEditorNavigation();
      flowLeftWithRef.current = activeDocumentId;
      setSearchQuery("");
      setSelectedFlowOnly(false);
      setViewMode("single");
      setPreviewId(documentId);
      setActiveDocumentId(documentId);
    });
  };
  const showFlowTab = async (place: string) => {
    if (flowOpen && place === activeFolderId) return true;
    resumeFlowRef.current = true;
    try { return await openFlow(place); } finally { resumeFlowRef.current = false; }
  };
  const closeFlowTab = async (place: string) => {
    if (windowTransitionRef.current) return;
    // Back to the draft it was opened from. If that has been closed meanwhile, to a tab that is still open; with none left, to an empty page.
    const open = orderedDocumentTabIds(previewId, pinnedIds, documentMap), origin = open.find(id => id === flowOriginRef.current) ?? open.at(-1);
    const other = flowPlaces.filter(item => item !== place && placeName(item) !== null).at(-1);
    if (flowOpen && place === activeFolderId) {
      if (!(await (origin ? leaveFlowTo(origin) : other ? showFlowTab(other) : changeViewMode("single")))) return;
      if (!origin && !other) { setPreviewId(null); setActiveDocumentId(null); }
    }
    setFlowPlaces(current => current.filter(item => item !== place));
  };
  const activateTab = (id: string) => flowTabPlace(id) !== null ? showFlowTab(flowTabPlace(id)!) : flowOpen ? leaveFlowTo(id) : activateDocument(id);

  const toggleQuickIdeaMode = useCallback(() => {
    const entering = !editorDisplayPreferences.quickIdeaMode;
    if (entering) directoryBeforeQuick.current = !sidebarHidden;
    if (entering) setSidebarHidden(true);
    else if (directoryBeforeQuick.current) setSidebarHidden(false);
    setEditorDisplayPreferences(current => ({ ...current, quickIdeaMode: entering }));
  }, [editorDisplayPreferences.quickIdeaMode, sidebarHidden]);

  // Focus hides the workspace around a draft; leaving gives back whatever was there, a flow included.
  const focusFromFlow = useRef<{ place: string; query: string; selected: string[] | null; preview: string | null; shown: string | null } | null>(null);
  const enterFocus = async () => {
    const origin = flowOpen ? { place: activeFolderId, query: searchQuery, selected: selectedFlowOnly ? selectedDocumentIds : null, preview: previewId, shown: activeDocumentId } : null;
    if (!(await (viewMode === "single" ? settleLabels() : changeViewMode("single")))) return;
    focusFromFlow.current = origin;
    if (!editorDisplayPreferences.quickIdeaMode) toggleQuickIdeaMode();
  };
  const leaveFocus = async () => {
    const origin = focusFromFlow.current;
    if (origin && placeName(origin.place) !== null) {
      resumeFlowRef.current = true;
      try { if (!(await openFlow(origin.place))) return; } finally { resumeFlowRef.current = false; }
      setSearchQuery(origin.query);
      if (origin.selected) { setSelectedDocumentIds(origin.selected); setSelectedFlowOnly(true); }
      // Focus showed the draft being read on the preview tab. Unless another one has come there since, the tab gets its own back.
      if (previewId === origin.shown || previewId === null && pinnedIds.includes(origin.shown ?? "")) setPreviewId(origin.preview);
    }
    focusFromFlow.current = null;
    toggleQuickIdeaMode();
  };
  const captureInFocus = () => {
    if (!editorDisplayPreferences.quickIdeaMode) directoryBeforeQuick.current = !sidebarHidden;
    void quickCapture({ mode: "quick", sidebar: "hide" });
  };

  const toggleMultiTabMode = useCallback(async () => {
    if (singleViewPreferenceBusy) return;
    if (!editorDisplayPreferences.multiTabEnabled) {
      setEditorDisplayPreferences((current) => ({ ...current, multiTabEnabled: true }));
      return;
    }

    setSingleViewPreferenceBusy(true);
    try {
      if (!(await flushAll())) return;
      setPinnedIds([]);
      setEditorDisplayPreferences((current) => ({ ...current, multiTabEnabled: false }));
    } finally {
      setSingleViewPreferenceBusy(false);
    }
  }, [editorDisplayPreferences.multiTabEnabled, flushAll, singleViewPreferenceBusy]);

  const changeDocumentSortMode = useCallback(
    async (sortMode: DocumentSortMode) => {
      if (sortMode === "manual" && !manualSortSelectable) return;
      setReorderModeActive(false);
      setSortError(null);
      try {
        await flushFolderFlowViewStates();
        if (activeStoredCollection) {
          await setCollectionSortMode(activeStoredCollection.id, sortMode);
        } else if (activeStoredFolder) {
          await setFolderSortMode(activeStoredFolder.id, sortMode);
        } else if (activeAggregateView) {
          await setAggregateSortMode(activeAggregateFolder?.id ?? null, sortMode);
        } else {
          setTransientSortMode(sortMode);
        }
      } catch (error) {
        setSortError(`排序方式保存失败：${String(error)}`);
      }
    },
    [
      activeStoredCollection,
      activeStoredFolder,
      activeAggregateFolder,
      activeAggregateView,
      flushFolderFlowViewStates,
      manualSortSelectable,
      setCollectionSortMode,
      setAggregateSortMode,
      setFolderSortMode
    ]
  );

  const changeSidebarFolderSortMode = useCallback(
    async (folderId: string, sortMode: DocumentSortMode) => {
      setReorderModeActive(false);
      setSortError(null);
      try {
        await flushFolderFlowViewStates();
        await setFolderSortMode(folderId, sortMode);
      } catch (error) {
        setSortError(`排序方式保存失败：${String(error)}`);
      }
    },
    [flushFolderFlowViewStates, setFolderSortMode]
  );

  const changeSidebarAggregateSortMode = useCallback(
    async (folderId: string | null, sortMode: DocumentSortMode) => {
      setReorderModeActive(false);
      setSortError(null);
      try {
        await flushFolderFlowViewStates();
        await setAggregateSortMode(folderId, sortMode);
      } catch (error) {
        setSortError(`总集排序方式保存失败：${String(error)}`);
        throw error;
      }
    },
    [flushFolderFlowViewStates, setAggregateSortMode]
  );

  const changeReorderMode = useCallback(
    async (active: boolean) => {
      if (!active) {
        setReorderModeActive(false);
        return;
      }
      if (
        (!activeStoredFolder && !activeStoredCollection && !activeAggregateFolder) ||
        !manualSortingAvailable ||
        documentSelectionMode ||
        reorderBusy
      ) {
        return;
      }

      setSortError(null);
      if (activeSortMode !== "manual") {
        if (!await askManualOrder(activeStoredCollection?.name ?? activeStoredFolder?.name ?? activeAggregateFolder?.name ?? "", activeSortMode)) return;

        setReorderBusy(true);
        try {
          const orderedDocumentIds = folderDocuments.map((document) => document.id);
          const receipt = activeStoredCollection
            ? await reorderCollectionDocuments(activeStoredCollection.id, orderedDocumentIds)
            : activeAggregateFolder
              ? await reorderAggregateDocuments(activeAggregateFolder.id, orderedDocumentIds)
            : await reorderDocuments(activeStoredFolder!.id, orderedDocumentIds);
          if (!receipt) throw new Error("仍有正文未能安全保存，原手动顺序未被覆盖");
        } catch (error) {
          setSortError(`无法开始手动排序：${String(error)}`);
          return;
        } finally {
          setReorderBusy(false);
        }
      }
      setReorderModeActive(true);
    },
    [
      activeSortMode,
      activeStoredCollection,
      activeStoredFolder,
      activeAggregateFolder,
      documentSelectionMode,
      folderDocuments,
      manualSortingAvailable,
      reorderBusy,
      reorderCollectionDocuments,
      reorderAggregateDocuments,
      reorderDocuments
    ]
  );

  const reorderFlowDocuments = useCallback(
    async (
      draggedDocumentId: string,
      targetDocumentId: string,
      placement: "before" | "after"
    ) => {
      if (
        (!activeStoredFolder && !activeStoredCollection && !activeAggregateFolder) ||
        !manualSortingAvailable ||
        !reorderModeActive ||
        reorderBusy
      ) return;
      const currentIds = folderDocuments.map((document) => document.id);
      const orderedDocumentIds = moveDocumentRelative(
        currentIds,
        draggedDocumentId,
        targetDocumentId,
        placement
      );
      if (orderedDocumentIds === currentIds) return;

      setSortError(null);
      setReorderBusy(true);
      const undoInput = activeStoredFolder
        ? buildDocumentReorderUndo(folders, documents, activeStoredFolder.id, orderedDocumentIds)
        : null;
      try {
        const receipt = activeStoredCollection
          ? await reorderCollectionDocuments(activeStoredCollection.id, orderedDocumentIds)
          : activeAggregateFolder
            ? await reorderAggregateDocuments(activeAggregateFolder.id, orderedDocumentIds)
          : await reorderDocuments(activeStoredFolder!.id, orderedDocumentIds);
        if (!receipt) throw new Error("仍有正文未能安全保存，顺序没有写入磁盘");
        if (undoInput) {
          pushSidebarUndo({
            id: crypto.randomUUID(),
            kind: "tree",
            label: "调整文档顺序",
            input: undoInput
          });
        }
      } catch (error) {
        setSortError(`手动顺序保存失败：${String(error)}`);
      } finally {
        setReorderBusy(false);
      }
    },
    [
      activeStoredCollection,
      activeStoredFolder,
      activeAggregateFolder,
      documents,
      folderDocuments,
      folders,
      manualSortingAvailable,
      reorderModeActive,
      reorderBusy,
      reorderCollectionDocuments,
      reorderAggregateDocuments,
      reorderDocuments,
      pushSidebarUndo
    ]
  );

  const documentMoveBusyRef = useRef(false);
  const folderMoveTargets = useMemo<FolderMoveShortcutTarget[]>(() => {
    const pathFor = (id: string, items: readonly { id: string; name: string; parentId: string | null }[]) => {
      const segments: string[] = [];
      const visited = new Set<string>();
      let current = items.find(item => item.id === id);
      while (current && !visited.has(current.id)) {
        segments.unshift(current.id === ROOT_FOLDER_ID ? ROOT_FOLDER_LABEL : current.name);
        visited.add(current.id);
        current = items.find(item => item.id === current?.parentId);
      }
      return segments;
    };
    return [
      ...folders.map(folder => {
        const path = pathFor(folder.id, folders);
        return { folderId: folder.id, operation: "library" as const, path, label: `想法库 / ${path.join(" / ")}` };
      }),
      ...(aggregateSnapshot?.folders ?? []).map(folder => {
        const path = pathFor(folder.id, aggregateSnapshot!.folders);
        return { folderId: folder.id, operation: "aggregate" as const, path, label: `总集归属 / ${path.join(" / ")}` };
      })
    ];
  }, [folders, aggregateSnapshot]);
  const commitDocumentMove = useCallback(async (input: MoveDocumentsInput, destinationNotice?: string) => {
    if (documentMoveBusyRef.current || !input.documents.length) return;
    documentMoveBusyRef.current = true;
    setReorderBusy(true);
    setSortError(null);
    try {
      if (!(await flushTitleDrafts())) throw new Error("仍有标题或文件操作未完成，本次移动未执行。");
      const receipt = await moveDocuments(input);
      if (!receipt) throw new Error("仍有正文未能安全保存，本次移动未执行。");
      if (!input.orderedItems && receipt.documentIds.length) setSidebarRevealRequest({
        id: receipt.documentIds[0], kind: "document", space: input.space, requestId: crypto.randomUUID()
      });
      if (receipt.documentIds.length) pushSidebarUndo({
        id: crypto.randomUUID(), kind: "documentMove",
        label: `${input.space === "aggregate" ? "调整总集归属" : "移动"} ${receipt.documentIds.length} 篇文档`,
        notice: `${destinationNotice ?? (input.space === "aggregate" ? "已调整总集归属" : "已移入") + "：" + documentFolderPath(vaultInfo?.name ?? "", input.targetFolderId, input.space === "library" ? folders : aggregateSnapshot?.folders ?? [])} · ${receipt.documentIds.length === 1 ? displayTitle(documentMap.get(receipt.documentIds[0]), "1 篇文档") : receipt.documentIds.length + " 篇"}`,
        input: receipt.undo
      });
      return receipt;
    } finally {
      documentMoveBusyRef.current = false;
      setReorderBusy(false);
    }
  }, [flushTitleDrafts, moveDocuments, pushSidebarUndo, vaultInfo?.name, folders, aggregateSnapshot, documentMap, displayTitle]);

  const dropDocuments = useCallback(async (
    space: DocumentMoveSpace, dragged: TreeReorderItem, target: PointerTreeDropTarget
  ) => {
    if (reorderBusy || documentMoveBusyRef.current) return;
    try {
      const plan = planDocumentDrop({ space, folders, documents, aggregate: aggregateSnapshot },
        dragged.documentIds ?? [dragged.id], target, dragged.documentOrder);
      if (!plan) return;
      if (plan.input.orderedItems && plan.targetSortMode !== "manual" && !await askManualOrder("目标文件夹", plan.targetSortMode)) return;
      await commitDocumentMove(plan.input);
    } catch (error) {
      const message = `文档移动失败：${String(error)}`;
      setSortError(message);
      setWindowActionError(message);
    }
  }, [reorderBusy, folders, documents, aggregateSnapshot, commitDocumentMove]);

  const moveSidebarTreeItem = useCallback(
    async (dragged: TreeReorderItem, target: PointerTreeDropTarget) => {
      if (dragged.kind === "document") return dropDocuments("library", dragged, target);
      if (reorderBusy) return;
      const plan = planSidebarTreeMove(folders, documents, dragged, target);
      if (!plan) return;

      if (plan.targetSortMode !== "manual") {
        const targetFolder = plan.targetParentId
          ? folders.find((folder) => folder.id === plan.targetParentId)
          : null;
        const label = plan.targetParentId === ROOT_FOLDER_ID
          ? ROOT_FOLDER_LABEL
          : targetFolder?.name ?? "想法库根层";
        if (!await askManualOrder(label, plan.targetSortMode)) return;
      }

      setSortError(null);
      setReorderBusy(true);
      const undoInput = buildSidebarTreeMoveUndo(folders, documents, dragged, plan);
      try {
        const receipt = await moveLibraryTreeItem(
          dragged as LibraryTreeItemRef,
          plan.targetParentId,
          plan.orderedItems
        );
        if (!receipt) throw new Error("仍有正文未能安全保存，目录改动没有写入磁盘");
        const itemLabel = folders.find((folder) => folder.id === dragged.id)?.name ?? "文件夹";
        pushSidebarUndo({
          id: crypto.randomUUID(),
          kind: "tree",
          label: `移动「${itemLabel}」`,
          input: undoInput
        });
      } catch (error) {
        const message = `目录移动失败：${String(error)}`;
        setSortError(message);
        setWindowActionError(message);
      } finally {
        setReorderBusy(false);
      }
    },
    [
      activeDocumentId,
      activeFolderId,
      documents,
      folders,
      moveLibraryTreeItem,
      dropDocuments,
      pushSidebarUndo,
      reorderBusy
    ]
  );

  const moveSidebarAggregateTreeItem = useCallback(
    async (dragged: TreeReorderItem, target: PointerTreeDropTarget) => {
      if (dragged.kind === "document") return dropDocuments("aggregate", dragged, target);
      if (reorderBusy || !aggregateSnapshot) return;
      const plan = planAggregateTreeMove(aggregateSnapshot, documents, dragged, target);
      if (!plan) return;

      if (plan.targetSortMode !== "manual") {
        const targetFolder = plan.targetParentId
          ? aggregateSnapshot.folders.find(({ id }) => id === plan.targetParentId)
          : null;
        if (!await askManualOrder(targetFolder?.name ?? "总集", plan.targetSortMode)) return;
      }

      setSortError(null);
      setReorderBusy(true);
      try {
        const receipt = await moveAggregateTreeItem(
          dragged as LibraryTreeItemRef,
          plan.sourceParentId,
          plan.targetParentId,
          plan.orderedItems
        );
        if (!receipt) throw new Error("仍有正文未能安全保存，总集目录改动没有写入磁盘");
      } catch (error) {
        const message = `总集目录移动失败：${String(error)}`;
        setSortError(message);
        setWindowActionError(message);
      } finally {
        setReorderBusy(false);
      }
    },
    [
      activeDocumentId,
      activeFolderId,
      aggregateSnapshot,
      documents,
      moveAggregateTreeItem,
      dropDocuments,
      reorderBusy
    ]
  );

  const historyDocument = historyDocumentId
    ? documentMap.get(historyDocumentId) ?? null
    : null;
  const closeHistory = useCallback(() => { ++historyRequestRef.current; setHistoryLoading(false); setHistoryOpen(false); setHistoryDocumentId(null); }, []);
  const historyVisible = historyOpen && historyDocument !== null;
  // Going somewhere from the directory leaves the trash, as it leaves a history.
  const trashPlace = `${activeDocumentId}/${activeFolderId}/${viewMode}`;
  const trashOpenedAt = useRef(trashPlace);
  useEffect(() => {
    if (!trashOpen) { trashOpenedAt.current = trashPlace; return; }
    if (trashOpenedAt.current !== trashPlace) setTrashOpen(false);
  }, [trashOpen, trashPlace]);
  // One page over the text at a time: the trash takes the place of a history, which could otherwise still be worked from behind it.
  useEffect(() => { if (trashOpen) closeHistory(); }, [trashOpen, closeHistory]);
  // History replaces the page of the document it belongs to; opening another one leaves it, even while it is being read.
  useEffect(() => {
    if (historyDocumentId && activeDocumentId !== historyDocumentId) closeHistory();
  }, [activeDocumentId]);

  const openHistory = useCallback(async (documentId: string | null | undefined) => {
    if (!documentId) return;
    const document = documentMap.get(documentId);
    if (!document || document.isDraft) return;
    if (activeDocumentId !== document.id &&
        !(await navigateDocumentSafely(document.id, () => commitDocumentPreview(document.id)))) return;
    setTrashOpen(false);
    setHistoryDocumentId(document.id);
    const request = ++historyRequestRef.current;
    setHistoryLoading(true);
    setHistoryError(null);
    // Versions of the draft looked at before must not stand under this one's name, not even when reading fails.
    setRevisions([]); setTitleRevisions([]); setOrganizationRevisions([]);
    try {
      const [bodyHistory, titleHistory, organizationHistory] = await Promise.all([
        loadRevisions(document.id),
        loadTitleRevisions(document.id),
        loadOrganizationRevisions(document.id)
      ]);
      if (historyRequestRef.current !== request) return;
      // Nothing to look back at is a sentence, not a page.
      if (!bodyHistory.length && !titleHistory.length && !organizationHistory.length) { setFolderActionNotice("这篇还没有历史"); return; }
      setHistoryOpen(true);
      setRevisions(bodyHistory);
      setTitleRevisions(titleHistory);
      setOrganizationRevisions(organizationHistory);
    } catch (error) {
      if (historyRequestRef.current === request) { setHistoryError(String(error)); setHistoryOpen(true); }
    } finally {
      if (historyRequestRef.current === request) setHistoryLoading(false);
    }
  }, [
    activeDocumentId,
    documentMap,
    navigateDocumentSafely,
    commitDocumentPreview,
    loadRevisions,
    loadTitleRevisions,
    loadOrganizationRevisions
  ]);

  const openDocumentRelations = useCallback(async (documentId: string | null | undefined) => {
    if (!documentId) return;
    const document = documentMap.get(documentId);
    if (!document || document.isDraft) return;
    const requestId = ++relationsRequestRef.current;
    setRelationsTargetId(document.id);
    setDocumentRelations([]);
    setRelationsLoading(true);
    setRelationsError(null);
    try {
      const relations = await loadDocumentRelations(document.id);
      if (requestId !== relationsRequestRef.current) return;
      if (!relations) {
        setRelationsError("正文尚未安全保存，文档关系没有打开。");
        return;
      }
      setDocumentRelations(relations);
    } catch (error) {
      if (requestId === relationsRequestRef.current) setRelationsError(String(error));
    } finally {
      if (requestId === relationsRequestRef.current) setRelationsLoading(false);
    }
  }, [documentMap, loadDocumentRelations]);

  const addDocumentRelation = useCallback(async (
    relationType: DocumentRelationType,
    targetDocumentId: string,
    incoming = false
  ): Promise<boolean> => {
    if (!relationsTargetId || relationsBusy) return false;
    // By the time this comes back another document's relations may be on screen.
    const request = relationsRequestRef.current, fail = (message: string) =>
      (relationsRequestRef.current === request ? setRelationsError : setWindowActionError)(message);
    setRelationsBusy(true);
    setRelationsError(null);
    try {
      const created = await (incoming
        ? createDocumentRelation(targetDocumentId, relationsTargetId, relationType)
        : createDocumentRelation(relationsTargetId, targetDocumentId, relationType));
      if (!created) {
        fail("正文尚未安全保存，关系没有建立。");
        return false;
      }
      // The receipt describes the relation from its own start; read it again from this side.
      const relations = incoming ? await loadDocumentRelations(relationsTargetId) : null;
      if (relationsRequestRef.current === request) setDocumentRelations((current) => relations ?? [...current, created]);
      return true;
    } catch (error) {
      fail(String(error));
      return false;
    } finally {
      setRelationsBusy(false);
    }
  }, [
    createDocumentRelation,
    loadDocumentRelations,
    relationsBusy,
    relationsTargetId
  ]);

  const removeExistingDocumentRelation = useCallback(async (
    relationId: string
  ): Promise<boolean> => {
    if (relationsBusy) return false;
    const request = relationsRequestRef.current, fail = (message: string) =>
      (relationsRequestRef.current === request ? setRelationsError : setWindowActionError)(message);
    setRelationsBusy(true);
    setRelationsError(null);
    try {
      const removed = await removeDocumentRelation(relationId);
      if (!removed) {
        fail("正文尚未安全保存，关系没有移除。");
        return false;
      }
      setDocumentRelations((current) => current.filter((relation) => relation.id !== relationId));
      return true;
    } catch (error) {
      fail(String(error));
      return false;
    } finally {
      setRelationsBusy(false);
    }
  }, [relationsBusy, removeDocumentRelation]);

  // What the open draft is tied to, read once it has been on screen for a moment.
  const [pageRelations, setPageRelations] = useState<{ id: string; list: DocumentRelation[] } | null>(null);
  const pageRelationId = viewMode === "single" && !relationsTargetId && activeDocument && !activeDocument.isDraft ? activeDocument.id : null;
  useEffect(() => {
    if (!pageRelationId) return;
    let current = true, timer = 0;
    const read = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void listVaultDocumentRelations(pageRelationId).then(list => { if (current) setPageRelations({ id: pageRelationId, list }); }, () => undefined);
      }, 200);
    };
    read();
    // Another window has changed something, perhaps these.
    window.addEventListener("thoughtrail:paragraph-references-changed", read);
    return () => { current = false; window.clearTimeout(timer); window.removeEventListener("thoughtrail:paragraph-references-changed", read); };
  }, [pageRelationId]);

  /** Labels and relations of one document, edited in place. */
  const openDocumentInfo = useCallback((documentId: string) => {
    const document = documentMap.get(documentId);
    if (!document || document.isDraft) return;
    setOrganizeError(null);
    setOrganizeTargetId(documentId);
    void openDocumentRelations(documentId);
  }, [documentMap, openDocumentRelations]);
  const closeDocumentInfo = useCallback(() => {
    relationsRequestRef.current += 1;
    setOrganizeTargetId(null);
    setOrganizeError(null);
    setRelationsTargetId(null);
    setDocumentRelations([]);
    setRelationsError(null);
  }, []);

  const openRelatedDocument = useCallback(async (documentId: string) => {
    const document = documentMap.get(documentId);
    if (!document) {
      setRelationsError("关联文档已经不可用；可以移除这项关系。");
      return;
    }
    relationsRequestRef.current += 1;
    setRelationsTargetId(null);
    setDocumentRelations([]);
    setRelationsError(null);
    await navigateDocumentSafely(document.id, () => {
      commitDocumentPreview(document.id, undefined, document.folderId, true);
      setSearchQuery("");
    });
  }, [documentMap, navigateDocumentSafely, commitDocumentPreview]);

  const openRelatedDocumentInTrash = useCallback(() => {
    relationsRequestRef.current += 1;
    setRelationsTargetId(null);
    setDocumentRelations([]);
    setRelationsError(null);
    setTrashActionError(null);
    setTrashActionNotice("恢复这篇文档后，原来的关系会重新可用。", true);
    setTrashOpen(true);
  }, []);

  /** Restoring may outlast the page it was asked from; then the window says what went wrong. */
  const historyFailure = () => {
    const request = historyRequestRef.current;
    setHistoryError(null);
    return (message: string) => (historyRequestRef.current === request ? setHistoryError : setWindowActionError)(message);
  };
  const restoreFromHistory = useCallback(
    async (revisionId: string, expectedBody: string): Promise<boolean> => {
      if (!historyDocumentId) return false;
      const fail = historyFailure();
      try {
        const restored = await restoreRevision(historyDocumentId, revisionId, expectedBody);
        if (!restored) fail("恢复失败，当前正文没有改变。");
        return Boolean(restored);
      } catch (error) { fail(String(error)); return false; }
    },
    [historyDocumentId, restoreRevision]
  );

  const restoreTitleFromHistory = useCallback(
    async (revisionId: string): Promise<boolean> => {
      if (!historyDocumentId) return false;
      const fail = historyFailure();
      try {
        const restored = await restoreTitleRevision(historyDocumentId, revisionId);
        if (!restored) fail("标题恢复失败，当前标题没有改变。");
        return Boolean(restored);
      } catch (error) { fail(String(error)); return false; }
    },
    [historyDocumentId, restoreTitleRevision]
  );

  const restoreOrganizationFromHistory = useCallback(
    async (revisionId: string): Promise<boolean> => {
      if (!historyDocumentId) return false;
      const fail = historyFailure();
      try {
        const restored = await restoreOrganizationRevision(historyDocumentId, revisionId);
        if (!restored) fail("整理恢复失败，当前类型、系列和标签没有改变。");
        return Boolean(restored);
      } catch (error) { fail(String(error)); return false; }
    },
    [historyDocumentId, restoreOrganizationRevision]
  );

  const moveLibraryDocumentToTrash = useCallback(async (documentId: string) => {
    const document = documentMap.get(documentId);
    if (!document) return;
    setWindowActionError(null);
    const result = await trashDocument(document.id);
    if (!result.trashed) { setWindowActionError(`《${displayTitle(document)}》未能移入回收站，请检查保存异常。`); return; }
    if (!document.isDraft && result.document?.updatedAt !== undefined) {
      pushSidebarUndo({
        id: crypto.randomUUID(),
        kind: "trash",
        label: `将《${displayTitle(document)}》移入回收站`,
        direction: "restore",
        versions: [{ documentId: document.id, expectedUpdatedAt: result.document.updatedAt }],
        previousActiveDocumentId: activeDocumentId
      });
    }
    setPinnedIds((current) => current.filter((id) => id !== document.id));
    if (previewId === document.id) setPreviewId(null);
    if (activeDocumentId === document.id) {
      setActiveDocumentId(viewMode === "single" && editorDisplayPreferences.multiTabEnabled
        ? neighbourTab(orderedDocumentTabIds(previewId, pinnedIds, documentMap), document.id) : null);
    }
    if (historyDocumentId === document.id) {
      setHistoryOpen(false);
      setHistoryDocumentId(null);
    }
  }, [
    activeDocumentId,
    previewId,
    pinnedIds,
    viewMode,
    editorDisplayPreferences.multiTabEnabled,
    documentMap,
    documents,
    folderDocuments,
    historyDocumentId,
    displayTitle,
    pushSidebarUndo,
    trashDocument
  ]);

  const restoreFromTrash = useCallback(
    async (documentId: string) => {
      setTrashActionError(null);
      setTrashActionNotice(null);
      setRestoringTrashId(documentId);
      try {
        const restored = await restoreTrashedDocument(documentId);
        if (!restored) return;
        // Undoing the deletion would now fail: the document has already come back another way.
        const isStale = (entry: SidebarHistoryEntry) => entry.kind === "trash" && entry.direction === "restore" &&
          entry.versions.some(version => version.documentId === documentId);
        if (sidebarUndoEntries.some(isStale)) {
          setSidebarUndoEntries(entries => entries.filter(entry => !isStale(entry)));
          setSidebarUndoToastVisible(false);
        }
        setTrashOpen(false);
        setActiveFolderId(restored.folderId);
        setPreviewId(restored.id);
        setActiveDocumentId(restored.id);
        setViewMode("single");
      } catch (error) {
        setTrashActionError(String(error));
      } finally {
        setRestoringTrashId(null);
      }
    },
    [restoreTrashedDocument, sidebarUndoEntries]
  );

  const trashPurgeBusyRef = useRef(false);
  const permanentlyDeleteFromTrash = useCallback(async (documentIds: string[]) => {
    const ids = [...new Set(documentIds)];
    if (!ids.length || trashPurgeBusyRef.current) return;
    trashPurgeBusyRef.current = true;
    setTrashActionError(null);
    setTrashActionNotice(null);
    setDeletingTrashId(ids[0]);
    const deleted: string[] = [], failures: string[] = [], warnings: string[] = [];
    try {
      for (const id of ids) {
        setDeletingTrashId(id);
        try {
          const receipt = await permanentlyDeleteTrashedDocument(id);
          deleted.push(id);
          if (receipt.assetCleanupWarning) warnings.push(receipt.assetCleanupWarning);
        } catch (error) {
          failures.push(`${displayTitle(trashedDocuments.find(item => item.id === id), id)}：${String(error)}`);
        }
      }
      await reloadImageAssets();
      setSemanticResult(null);
      setEmbeddingIndexRevision((current) => current + 1);
      if (deleted.length) setTrashActionNotice(`已彻底删除 ${deleted.length} 篇${warnings.length ? `；${warnings.join("；")}` : ""}`, !!warnings.length);
      if (failures.length) setTrashActionError(`${failures.length} 篇未删除：${failures.join("；")}`);
    } catch (error) {
      setTrashActionError(`已删除 ${deleted.length} 篇，但刷新失败：${String(error)}${failures.length ? `；${failures.join("；")}` : ""}`);
    } finally {
      setDeletingTrashId(null);
      trashPurgeBusyRef.current = false;
    }
  }, [permanentlyDeleteTrashedDocument, reloadImageAssets, trashedDocuments, displayTitle]);

  const createManualBackup = useCallback(async () => {
    const saved = await flushAll();
    if (saved) await backup.create();
  }, [backup, flushAll]);

  const changeAiBatchPreferences = useCallback((preferences: AiBatchPreferences) => {
    setAiBatchPreferences(preferences);
    persistAiBatchPreferences(preferences);
  }, []);

  const changeAiQueueViewOrder = useCallback((order: AiQueueViewOrder) => {
    setAiQueueViewOrder(order);
    persistAiQueueViewOrder(order);
  }, []);

  const deleteAiQueueHistory = useCallback(async (jobIds: string[]) => {
    if (jobIds.length === 0 || aiQueue.actionBusy) return;
    setAiBulkApplyNotice(null);
    try {
      const receipt = await aiQueue.deleteHistory(jobIds);
      const discarded = receipt.discardedPolishCandidateCount > 0
        ? `；已丢弃 ${receipt.discardedPolishCandidateCount} 个未应用候选`
        : "";
      setAiBulkApplyNotice(`已删除 ${receipt.deletedJobCount} 项任务${discarded}。`);
    } catch {
      // 队列 hook 会保留后端的终态校验或并发变化错误。
    }
  }, [aiQueue]);

  const enqueueAiDocuments = useCallback(async (
    documentIds: string[],
    source: "manual" | "import"
  ) => {
    const selection = source === "manual" ? modelMenus.manual : modelMenus.imported;
    const tasks = buildAiJobTasks(aiBatchPreferences, ai.settings, selection.choices);
    if (tasks.length === 0) throw new Error("请至少选择一种 AI 操作。");
    const invalidTask = tasks.find((task) => ai.taskConfigurationError(task.kind, task));
    if (invalidTask) {
      throw new Error(ai.taskConfigurationError(invalidTask.kind, invalidTask) ?? "AI 任务配置无效。");
    }
    const cloudTasks = tasks.filter((task) => task.provider !== "ollama");
    if (cloudTasks.length > 0) {
      const summary = cloudTasks
        .map((task) => `${task.kind === "title" ? "标题" : task.kind === "polish" ? "润色" : "整理"}：${AI_PROVIDER_LABELS[task.provider]} / ${task.model}`)
        .join("\n");
      if (!await ask({ title: `把 ${documentIds.length} 篇正文发送到云端？`, detail: summary, confirm: "发送" })) return null;
    }
    const saved = await flushAll();
    if (!saved) throw new Error("仍有文档未能安全保存，本批文档没有加入 AI 队列。");
    const receipt = await aiQueue.enqueue(documentIds, tasks, source, aiBatchPreferences.executionMode);
    if (receipt.createdJobCount > 0) selection.consume(tasks.map((task) => task.kind));
    return receipt;
  }, [ai, aiBatchPreferences, aiQueue, flushAll, modelMenus.manual, modelMenus.imported]);

  const enqueueCurrentAiSelection = useCallback(async () => {
    if (aiQueueTargetIds.length === 0) return;
    setEnqueueModelError(null);
    try {
      await enqueueAiDocuments(aiQueueTargetIds, "manual");
    } catch (error) {
      setEnqueueModelError(String(error));
    }
  }, [aiQueueTargetIds, enqueueAiDocuments]);

  const enqueueImportedDocuments = useCallback(async () => {
    if (importedAiDocumentIds.length === 0) return;
    const visibility = transferVisibility.current;
    setTransferError(null);
    setImportAiQueueNotice(null);
    try {
      const receipt = await enqueueAiDocuments(importedAiDocumentIds, "import");
      if (!receipt || visibility !== transferVisibility.current) return;
      setImportAiPromptDismissed(true);
      const duplicateNotice = receipt.duplicateJobCount > 0
        ? `；${receipt.duplicateJobCount} 项已有未处理任务，未重复加入`
        : "";
      setImportAiQueueNotice(`已加入 ${receipt.createdJobCount} 项 AI 任务${duplicateNotice}。可关闭本窗口，队列会在后台串行处理。`);
    } catch (error) {
      if (visibility === transferVisibility.current) setTransferError(String(error));
    }
  }, [enqueueAiDocuments, importedAiDocumentIds]);

  const deferImportedAi = useCallback(() => {
    setImportAiPromptDismissed(true);
    setImportAiQueueNotice("本次未加入 AI 队列；导入报告仍保留，之后可在左侧选择这些文档再批量加入。");
  }, []);

  const releaseAiBatch = useCallback(async (batchId: string) => {
    setAiBulkApplyNotice(null);
    try {
      await aiQueue.releaseBatch(batchId);
      setAiBulkApplyNotice("本批剩余任务已改为连续生成；生成结果仍不会自动应用。");
    } catch {
      // 队列 hook 会在面板中保留具体错误。
    }
  }, [aiQueue]);

  const applyAiQueueResultsInBulk = useCallback(async () => {
    if (aiBulkApplying || aiQueue.processing || aiBulkApplicableJobs.length === 0) return;
    if (ai.activeTask) {
      setAiBulkApplyNotice("另一项 AI 任务正在生成；完成后即可批量应用现有结果。", true);
      return;
    }
    const titleCount = aiBulkApplicableJobs.filter((job) => job.kind === "title").length;
    const organizationCount = aiBulkApplicableJobs.length - titleCount;
    if (!await ask({
      title: `应用 ${[titleCount && `${titleCount} 个标题`, organizationCount && `${organizationCount} 份标签整理`].filter(Boolean).join("和")}？`,
      detail: "润色需要逐篇确认，不在其中。", confirm: "应用"
    })) return;
    setAiBulkApplying(true);
    setAiBulkApplyNotice(null);
    const failures: string[] = [];
    let appliedCount = 0;
    try {
      const saved = await flushAll();
      if (!saved) throw new Error("仍有文档未能安全保存，没有批量应用任何 AI 结果。");
      for (const job of aiBulkApplicableJobs) {
        try {
          if (job.kind === "organization") {
            const result = organizationResultFromAiJob(job);
            if (!result) throw new Error("保存的标签结果格式无效");
            const applied = await applyAiOrganization({
              documentId: job.documentId,
              expectedUpdatedAt: result.preparation.document.updatedAt ?? 0,
              expectedSnapshotToken: result.preparation.snapshotToken,
              documentType: result.proposal.documentType,
              seriesName: result.proposal.seriesName,
              tags: result.proposal.tags,
              aiJobId: job.id,
              force: false
            });
            if (!applied) throw new Error("文档未能安全保存");
          } else {
            const candidate = titleCandidateFromAiJob(job);
            if (!candidate) throw new Error("保存的标题结果格式无效");
            const applied = await applyQueuedAiTitle(
              job.id,
              job.documentId,
              candidate.title,
              false
            );
            if (!applied) throw new Error("文档未能安全保存");
          }
          appliedCount += 1;
        } catch (error) {
          failures.push(`《${shownTitle(job.documentTitle)}》${job.kind === "title" ? "标题" : "标签"}：${String(error)}`);
        }
      }
      await aiQueue.refresh();
      setAiBulkApplyNotice(
        failures.length === 0
          ? `已批量应用 ${appliedCount} 项；润色结果仍保留为逐篇确认。`
          : `已应用 ${appliedCount} 项，${failures.length} 项因冲突或无效结果被保留。` +
            ` ${failures.slice(0, 2).join("；")}${failures.length > 2 ? "；其余请逐项查看" : ""}`, failures.length > 0
      );
    } catch (error) {
      setAiBulkApplyNotice(String(error), true);
    } finally {
      setAiBulkApplying(false);
    }
  }, [
    ai.activeTask,
    aiBulkApplicableJobs,
    aiBulkApplying,
    aiQueue,
    applyAiOrganization,
    applyQueuedAiTitle,
    flushAll
  ]);

  const runImport = useCallback(
    async (source: "files" | "folder") => {
      const visibility = transferVisibility.current;
      setTransferBusy(true);
      setTransferError(null);
      setDocxImportReport(null);
      setImportAiPromptDismissed(false);
      setImportAiQueueNotice(null);
      try {
        const saved = await flushAll();
        if (!saved) throw new Error("仍有文档未保存，请先重试保存后再导入。");
        const report =
          source === "files"
            ? await importTextFiles(importFolderId, allowDuplicateImports)
            : await importTextFolder(
                transferTargetFolderId && transferTargetFolderId !== ROOT_FOLDER_ID
                  ? transferTargetFolderId
                  : null,
                allowDuplicateImports
              );
        if (visibility === transferVisibility.current) setImportReport(report);
        if (report.cancelled || report.importedCount === 0) return;

        const refreshedDocuments = await reloadDocuments();
        void broadcastVaultChange(null, "library").catch((error) => {
          console.warn("导入已完成，但未能立即通知其他窗口", error);
        });
        const importedId = report.items.find((item) => item.documentId)?.documentId ?? null;
        if (visibility !== transferVisibility.current) return;
        const importedDocument = importedId
          ? refreshedDocuments.find((document) => document.id === importedId) ?? null
          : null;
        if (importedDocument) await navigateDocumentSafely(importedDocument.id, () => {
          if (visibility !== transferVisibility.current) return;
          commitDocumentPreview(importedDocument.id, undefined,
            source === "folder" && report.rootFolderId ? report.rootFolderId : importFolderId, true);
          setSearchQuery("");
        });
      } catch (error) {
        if (visibility === transferVisibility.current) setTransferError(String(error));
      } finally {
        setTransferBusy(false);
      }
    },
    [allowDuplicateImports, flushAll, importFolderId, reloadDocuments, transferTargetFolderId, navigateDocumentSafely, commitDocumentPreview]
  );

  const runDocxImport = useCallback(async () => {
    const visibility = transferVisibility.current;
    setTransferBusy(true);
    setTransferError(null);
    setImportReport(null);
    setImportAiPromptDismissed(false);
    setImportAiQueueNotice(null);
    try {
      const saved = await flushAll();
      if (!saved) throw new Error("仍有文档未保存，请先重试保存后再迁移 DOCX。");
      const report = await importDocxFiles(importFolderId, allowDuplicateImports);
      if (visibility === transferVisibility.current) setDocxImportReport(report);
      if (report.cancelled || report.importedCount === 0) return;

      const refreshedDocuments = await reloadDocuments();
      void broadcastVaultChange(null, "library").catch((error) => {
        console.warn("DOCX 迁移已完成，但未能立即通知其他窗口", error);
      });
      const importedId = report.items.find((item) => item.documentId)?.documentId ?? null;
      if (visibility !== transferVisibility.current) return;
      const importedDocument = importedId
        ? refreshedDocuments.find((document) => document.id === importedId) ?? null
        : null;
      if (importedDocument) await navigateDocumentSafely(importedDocument.id, () => {
        if (visibility !== transferVisibility.current) return;
        commitDocumentPreview(importedDocument.id, undefined, importFolderId, true);
        setSearchQuery("");
      });
    } catch (error) {
      if (visibility === transferVisibility.current) setTransferError(String(error));
    } finally {
      setTransferBusy(false);
    }
  }, [allowDuplicateImports, flushAll, importFolderId, reloadDocuments, navigateDocumentSafely, commitDocumentPreview]);

  useEffect(() => {
    if (!exportNotice) return;
    const timer = window.setTimeout(() => setExportNotice(null), 12_000);
    return () => window.clearTimeout(timer);
  }, [exportNotice]);

  const openFolderImport = useCallback((folderId: string) => {
    setTransferTargetFolderId(folderId);
    setTransferError(null);
    setImportReport(null);
    setDocxImportReport(null);
    setImportAiPromptDismissed(false);
    setImportAiQueueNotice(null);
    setTransferOpen(true);
  }, []);

  const exportActiveDocument = useCallback(async () => {
    if (!activeDocument || activeDocument.isDraft) return;
    const visibility = transferVisibility.current;
    setExportNotice(null);
    try {
      const saved = await flushDocument(activeDocument.id);
      if (!saved) throw new Error("当前文档尚未保存，暂不能导出。");
      const report = await exportDocumentMarkdown(activeDocument.id, editorDisplayPreferences.convertMarkdownExtensions !== false, editorDisplayPreferences.exportSetAside);
      if (visibility === transferVisibility.current && !report.cancelled) setExportNotice(exportSummary(report));
    } catch (error) {
      if (visibility === transferVisibility.current) setWindowActionError(`导出失败：${String(error)}`);
    }
  }, [activeDocument, flushDocument, editorDisplayPreferences.convertMarkdownExtensions, editorDisplayPreferences.exportSetAside]);

  const runFolderAction = useCallback(async (input: FolderActionInput) => {
    if (documentMoveBusyRef.current || windowTransitionRef.current) return;
    documentMoveBusyRef.current = true;
    setReorderBusy(true);
    try {
      if (!(await flushTitleDrafts())) throw new Error("仍有标题或文件操作未完成。");
      const receipt = await performFolderAction(input);
      if (!receipt) throw new Error("仍有正文未保存，操作未执行。");
      setSidebarRevealRequest({ id: receipt.folderId, kind: "folder", space: "library", requestId: crypto.randomUUID() });
      if (receipt.undo) pushSidebarUndo({ id: crypto.randomUUID(), kind: "folderAction",
        label: input.action === "complete" ? "移入已解决" : input.action === "collect" ? "新建文件夹并收纳文档" : "新建文件夹",
        input: receipt.undo });
    } catch (error) { setWindowActionError(String(error)); }
    finally { documentMoveBusyRef.current = false; setReorderBusy(false); }
  }, [flushTitleDrafts, performFolderAction, pushSidebarUndo]);

  const completeDocument = useCallback((id: string) => {
    const doc = documentMap.get(id);
    if (doc && !doc.isDraft) return runFolderAction({ action: "complete", documentId: id, expectedFolderId: doc.folderId });
  }, [documentMap, runFolderAction]);

  const collectDocumentInNewFolder = useCallback((id: string, name: string) => {
    const doc = documentMap.get(id);
    if (doc && !doc.isDraft) return runFolderAction({ action: "collect", name, documentId: id, expectedFolderId: doc.folderId });
  }, [documentMap, runFolderAction]);

  const createLibraryFolder = useCallback(
    async (name: string, parentId: string | null) => {
      const created = await createFolder(name, parentId);
      setSidebarRevealRequest({ id: created.id, kind: "folder", space: "library", requestId: crypto.randomUUID() });
      if (created.updatedAt !== undefined) {
        pushSidebarUndo({
          id: crypto.randomUUID(),
          kind: "createdFolder",
          label: `新建文件夹「${created.name}」`,
          input: undoCreatedFolderInput(created),
          folder: recreateFolderSnapshot(created)
        });
      }
    },
    [createFolder, pushSidebarUndo]
  );

  const renameLibraryFolder = useCallback(
    async (folderId: string, name: string) => {
      const before = folders.find((folder) => folder.id === folderId);
      const renamed = await renameFolder(folderId, name);
      if (before && before.name !== renamed.name && renamed.updatedAt !== undefined) {
        pushSidebarUndo({
          id: crypto.randomUUID(),
          kind: "folderRename",
          label: `重命名文件夹「${renamed.name}」`,
          input: {
            folderId,
            expectedName: renamed.name,
            expectedParentId: renamed.parentId,
            expectedUpdatedAt: renamed.updatedAt,
            restoreName: before.name
          }
        });
      }
    },
    [folders, pushSidebarUndo, renameFolder]
  );

  const deleteLibraryFolder = useCallback(
    async (folderId: string) => {
      const saved = await flushAll();
      if (!saved) throw new Error("仍有文档未保存，文件夹暂未删除。请先重试保存。");
      await deleteFolder(folderId);
      if (activeFolderId === folderId) {
        const firstMoved = documents.find((document) => document.folderId === folderId) ?? null;
        setActiveFolderId("inbox");
        setPreviewId(firstMoved?.id ?? null);
        setActiveDocumentId(firstMoved?.id ?? null);
      }
    },
    [activeFolderId, deleteFolder, documents, flushAll]
  );

  const saveCurrentCollection = useCallback(async () => {
    if (searchQuery.trim()) {
      setWindowActionError("搜索词不能存进集合，请先清空搜索。");
      return;
    }
    const activeTag = tagNameFromViewId(activeFolderId);
    const sourceKind = activeStoredFolder ? "folder" : activeTag ? "tag" : null;
    const sourceValue = activeStoredFolder?.id ?? activeTag;
    const sourceLabel = activeStoredFolder?.name ?? (activeTag ? `#${activeTag}` : null);
    if (!sourceKind || !sourceValue || !sourceLabel) {
      setWindowActionError("请先打开一个文件夹或标签，再存为集合。");
      return;
    }
    const name = await askText({ title: "存为集合", initial: sourceLabel, confirm: "保存" });
    if (!name) return;
    try {
      const created = await createCollection(
        name,
        sourceKind,
        sourceValue,
        folderDocuments.filter((document) => !document.isDraft).map((document) => document.id)
      );
      if (!created) {
        setWindowActionError("仍有文档未能保存，集合没有创建。");
        return;
      }
      setActiveFolderId(collectionViewId(created.id));
      setReorderModeActive(false);
    } catch (error) {
      setWindowActionError(String(error));
    }
  }, [
    activeFolderId,
    activeStoredFolder,
    createCollection,
    folderDocuments,
    searchQuery
  ]);

  const renameSavedCollection = useCallback(
    async (collectionId: string, name: string) => {
      await renameCollection(collectionId, name);
    },
    [renameCollection]
  );

  const deleteSavedCollection = useCallback(
    async (collectionId: string) => {
      await Promise.all([flushActiveDocument(), flushFolderFlowViewStates()]);
      await deleteCollection(collectionId);
      if (activeCollectionId !== collectionId) return;
      const firstDocument = sortDocuments(documents, transientSortMode)[0] ?? null;
      setActiveFolderId(firstDocument?.folderId ?? "inbox");
      setPreviewId(firstDocument?.id ?? null);
      setActiveDocumentId(firstDocument?.id ?? null);
      setDocumentSelectionMode(false);
      setSelectedDocumentIds([]);
      setSelectedFlowOnly(false);
      setReorderModeActive(false);
    },
    [
      activeCollectionId,
      deleteCollection,
      documents,
      flushActiveDocument,
      flushFolderFlowViewStates,
      transientSortMode
    ]
  );

  const moveSelectedDocuments = useCallback(async (
    space: DocumentMoveSpace, documentIds: string[], folderId: string, notify = false
  ) => {
    if (reorderBusy || !documentIds.length) return;
    try {
      const input = prepareDocumentMove({ space, folders, documents, aggregate: aggregateSnapshot },
        documentIds, folderId);
      const path = notify ? documentFolderPath(vaultInfo?.name ?? windowLibraryContext?.libraryName ?? "", folderId,
        space === "library" ? folders : aggregateSnapshot?.folders ?? []) : undefined;
      await commitDocumentMove(input, path ? `${space === "library" ? "已移入" : "已调整总集归属"}：${path}` : undefined);
    } catch (error) {
      const message = `文档移动失败：${String(error)}`;
      setSortError(message);
      setWindowActionError(message);
    }
  }, [reorderBusy, folders, documents, aggregateSnapshot, commitDocumentMove, vaultInfo?.name, windowLibraryContext?.libraryName]);

  const moveLibraryDocument = useCallback((documentId: string, folderId: string) =>
    moveSelectedDocuments("library", [documentId], folderId), [moveSelectedDocuments]);

  const openBatchTagDialog = useCallback((documentIds: string[]) => {
    const validIds = [...new Set(documentIds)].filter((id) => {
      const document = documentMap.get(id);
      return Boolean(document && !document.isDraft);
    });
    if (validIds.length === 0) return;
    setBatchTagDocumentIds(validIds);
    setBatchTagError(null);
  }, [documentMap]);

  const confirmBatchTags = useCallback(async (tags: string[]) => {
    if (batchTagBusy || batchTagDocumentIds.length === 0) return;
    setBatchTagBusy(true);
    setBatchTagError(null);
    const failures: string[] = [];
    for (const documentId of batchTagDocumentIds) {
      try {
        const updated = await addManualTags(documentId, tags);
        if (!updated) failures.push(`${displayTitle(documentMap.get(documentId), documentId)}：正文未能安全保存`);
      } catch (error) {
        failures.push(`${displayTitle(documentMap.get(documentId), documentId)}：${String(error).replace(/^Error:\s*/, "")}`);
      }
    }
    setBatchTagBusy(false);
    if (failures.length > 0) {
      setBatchTagError(`有 ${failures.length} 篇未完成。${failures.slice(0, 2).join("；")}${failures.length > 2 ? "；…" : ""}`);
      return;
    }
    setBatchTagDocumentIds([]);
  }, [addManualTags, batchTagBusy, batchTagDocumentIds, documentMap, displayTitle]);

  const openAiQueueForDocuments = useCallback((documentIds: string[]) => {
    const validIds = [...new Set(documentIds)].filter((id) => {
      const document = documentMap.get(id);
      return Boolean(document && !document.isDraft && document.body.trim());
    });
    if (validIds.length === 0) {
      setWindowActionError("所选文档都没有正文，不能交给 AI。");
      return;
    }
    setDocumentSelectionMode(true);
    setSelectedDocumentIds(validIds);
    setAiQueueOpen(true);
  }, [documentMap]);

  /** A failure has to be read and closed; a finished export only says where it went. */
  const announceExport = useCallback((report: Pick<ExportMarkdownScopeReport, "exportedCount" | "failedCount" | "directoryIssues"> &
    { directory: string | null; items: { status: string; message: string | null }[] }) => {
    const notes = [...new Set(report.items.flatMap(item => item.status === "exported" && item.message ? [item.message] : []))];
    const done = [`已导出 ${report.exportedCount} 篇到 ${report.directory}`, ...notes].join(" · ");
    if (!report.failedCount) { setExportNotice(done); return; }
    const reason = report.items.find(item => item.status === "failed")?.message ?? report.directoryIssues[0] ?? "未知错误";
    setWindowActionError(`${report.failedCount} 篇没有导出：${reason}。${done}`);
  }, []);

  const exportLibraryDocuments = useCallback(async (documentIds: string[]) => {
    const visibility = transferVisibility.current;
    const validIds = [...new Set(documentIds)].filter((id) => {
      const document = documentMap.get(id);
      return Boolean(document && !document.isDraft);
    });
    if (validIds.length === 0 || !(await flushAll())) return;
    try {
      const report = await exportDocumentsMarkdown(validIds, editorDisplayPreferences.convertMarkdownExtensions !== false, editorDisplayPreferences.exportSetAside);
      if (report.cancelled || visibility !== transferVisibility.current) return;
      announceExport({ ...report, directoryIssues: [] });
    } catch (error) {
      if (visibility === transferVisibility.current) setWindowActionError(`导出失败：${String(error)}`);
    }
  }, [documentMap, flushAll, announceExport, editorDisplayPreferences.convertMarkdownExtensions, editorDisplayPreferences.exportSetAside]);

  const exportLibraryScope = useCallback(async (
    scope: MarkdownExportScope,
    announce = true
  ) => {
    const visibility = transferVisibility.current;
    if (libraryExportBusy || !(await flushAll())) return;
    setLibraryExportBusy(true);
    setLibraryExportError(null);
    try {
      const report = await exportMarkdownScope(scope, editorDisplayPreferences.convertMarkdownExtensions !== false, editorDisplayPreferences.exportSetAside);
      if (report.cancelled || visibility !== transferVisibility.current) return;
      setLibraryExportReport(report);
      if (announce) announceExport({ ...report, directory: report.rootDirectory });
    } catch (error) {
      if (visibility !== transferVisibility.current) return;
      const message = String(error);
      setLibraryExportError(message);
      if (announce) setWindowActionError(`导出失败：${message}`);
    } finally {
      setLibraryExportBusy(false);
    }
  }, [flushAll, libraryExportBusy, announceExport, editorDisplayPreferences.convertMarkdownExtensions, editorDisplayPreferences.exportSetAside]);

  const moveLibraryDocuments = useCallback((documentIds: string[], folderId: string) =>
    moveSelectedDocuments("library", documentIds, folderId), [moveSelectedDocuments]);

  const trashLibraryDocuments = useCallback(async (documentIds: string[]) => {
    const ids = [...new Set(documentIds)].filter((id) => documentMap.has(id));
    if (ids.length === 0) return;
    const failures: string[] = [];
    const movedIds: string[] = [];
    const reversibleDocuments: Array<{
      document: ThoughtDocument;
      version: CheckedTrashDocumentVersion;
    }> = [];
    for (const documentId of ids) {
      try {
        const document = documentMap.get(documentId);
        const result = await trashDocument(documentId);
        if (!result.trashed) {
          failures.push(displayTitle(document, documentId));
          continue;
        }
        movedIds.push(documentId);
        if (document && !document.isDraft && result.document?.updatedAt !== undefined) {
          reversibleDocuments.push({
            document,
            version: {
              documentId,
              expectedUpdatedAt: result.document.updatedAt
            }
          });
        }
      } catch {
        failures.push(displayTitle(documentMap.get(documentId), documentId));
      }
    }
    setPinnedIds((current) => current.filter((id) => !movedIds.includes(id)));
    if (activeDocumentId && movedIds.includes(activeDocumentId)) {
      setPreviewId(null);
      setActiveDocumentId(null);
    }
    if (historyDocumentId && movedIds.includes(historyDocumentId)) {
      setHistoryOpen(false);
      setHistoryDocumentId(null);
    }
    setSelectedDocumentIds([]);
    setDocumentSelectionMode(false);
    setSelectedFlowOnly(false);
    if (reversibleDocuments.length > 0) {
      pushSidebarUndo({
        id: crypto.randomUUID(),
        kind: "trash",
        label: reversibleDocuments.length === 1
          ? `将《${displayTitle(reversibleDocuments[0].document)}》移入回收站`
          : `将 ${reversibleDocuments.length} 篇文档移入回收站`,
        direction: "restore",
        versions: reversibleDocuments.map(({ version }) => version),
        previousActiveDocumentId: activeDocumentId
      });
    }
    if (failures.length > 0) {
      setWindowActionError(`${failures.length} 篇未能移入回收站：${failures.slice(0, 3).join("、")}`);
    }
  }, [
    activeDocumentId,
    documentMap,
    documents,
    historyDocumentId,
    displayTitle,
    pushSidebarUndo,
    trashDocument
  ]);

  const focusQueuedDocument = useCallback(async (documentId: string, viewState?: DocumentViewState) => {
    const document = documentMap.get(documentId);
    if (!document) return false;
    return navigateDocumentSafely(documentId, () => {
      if (viewState?.documentId === documentId) {
        setWindowDocumentViewStates(current => new Map(current).set(documentId, { ...viewState, updatedAt: Date.now() }));
      }
      commitDocumentPreview(documentId, undefined, document.folderId, true);
      setSearchQuery("");
    });
  }, [documentMap, navigateDocumentSafely, commitDocumentPreview]);

  const applySavedLayout = async (requestId: string) => {
    if (windowTransitionRef.current) throw new Error("当前窗口正在保存或切换，请稍后再恢复布局。");
    windowTransitionRef.current = true;
    setWindowClosing(true);
    try {
      const result = await runSafeLibraryTransition({
        prepareQueue: aiQueue.prepareForLibrarySwitch,
        resumeQueue: aiQueue.resumeAfterWindowCloseCancelled,
        prepareLocalAi: ai.prepareForWindowTransition,
        resumeLocalAi: ai.resumeAfterWindowTransitionCancelled,
        flushVault: async () => await prepareWindowContentTransition() && await flushFolderFlowViewStates(),
        switchLibrary: async () => {
          await flushReadBaseline();
          await windowSession.flush();
          await acceptWorkspaceLayout(requestId);
        }
      });
      if (!result.ok) throw new Error(result.error);
      window.location.reload();
    } catch (error) {
      windowTransitionRef.current = false;
      setWindowClosing(false);
      throw error;
    }
  };
  const workspaceWindows = useWorkspaceWindows(!loading && !loadError && initialSelectionReady ? windowLibraryContext : null, {
    openDocument: async (id, view) => {
      const opened = await focusQueuedDocument(id, view);
      if (opened) requestAnimationFrame(() => {
        if (!document.querySelector('[role="dialog"][aria-modal="true"]')) {
          document.querySelector<HTMLElement>(`.cm-editor[data-editor-document-id="${CSS.escape(id)}"] .cm-content`)?.focus({ preventScroll: true });
        }
      });
      return opened;
    },
    applyLayout: applySavedLayout,
    flushSession: windowSession.flush, reportError: setWindowActionError
  });

  useEffect(() => {
    if (!windowLibraryContext || loading || loadError) return;
    return registerParagraphWorkspace({
      libraryId: windowLibraryContext.libraryId, generation: windowLibraryContext.bindingGeneration,
      flush: flushAll,
      notice: setFolderActionNotice, error: setWindowActionError,
      reveal: async (location, stillVisible) => {
        const target = documentMap.get(location.documentId);
        if (!target || !stillVisible()) return false;
        const folder = viewMode === "flow" && !folderDocuments.some(doc => doc.id === target.id) ? target.folderId : undefined;
        const opened = await navigateDocumentSafely(target.id, () => {
          if (!stillVisible()) return;
          commitDocumentPreview(target.id, undefined, folder);
          if (!location.sideId) setEditorRevealRequest({
            documentId: target.id, anchor: location.from, head: location.to, sourceBody: location.sourceBody,
            requestId: ++editorRevealRequestIdRef.current, onStale: () => setFolderActionNotice("原段刚刚发生变化，请再点一次引用。")
          });
        });
        if (opened && location.sideId) requestAnimationFrame(() => stillVisible() && window.dispatchEvent(
          new CustomEvent("thoughtrail:open-side-draft", { detail: { ...location, libraryId: windowLibraryContext.libraryId } })
        ));
        return opened && stillVisible();
      }
    });
  }, [windowLibraryContext, loading, loadError, flushAll, documentMap, viewMode, folderDocuments,
    navigateDocumentSafely, commitDocumentPreview, setFolderActionNotice]);

  const titleProposalBusy = windowClosing || !!ai.activeTask || aiQueue.jobs.some(job => job.status === "queued" || job.status === "running");
  const proposeTitles = useProposedTitles({ libraryId:windowLibraryContext?.libraryId, documents,
    settings:ai.settings, models:ai.models, auto:(!manualAcceptance || (manualAcceptance.authorLibrary && !!manualAcceptance.idleDraftId)) && !!editorDisplayPreferences.autoDraftTitles,
    automaticSample: manualAcceptance?.authorLibrary ? manualAcceptance.idleDraftId ?? undefined : undefined,
    busy:titleProposalBusy, refresh:syncFromVault });
  const libraryTitles = useLibraryTitleRun({ libraryId:windowLibraryContext?.libraryId, documents,
    settings:ai.settings, models:ai.models, busy:titleProposalBusy, refresh:syncFromVault,
    notify:setFolderActionNotice, reportError:setWindowActionError });

  const showProposedTitleResult = useCallback(async (ids: string[], sampleResult?: () => Promise<string>) => {
    const simulated = import.meta.env.MODE === "manual-acceptance" && !!sampleResult;
    setFolderActionNotice(simulated ? "正在模拟拟题…" : "正在用本机模型拟定标题…", true);
    try {
      const count = await proposeTitles(ids, false, sampleResult);
      setFolderActionNotice(count ? `已拟定 ${count} 个标题` : simulated
        ? "没有写入模拟标题。若样稿已有拟题，可修改正文再试。" : "当前没有可拟定的标题，或本机 AI 正忙");
    } catch (error) { setFolderActionNotice(null); throw error; }
  }, [proposeTitles, setFolderActionNotice]);

  const folderDocumentAction = useCallback(async (folderId: string, action: "empty" | "number" | "date" | "propose", singleId?: string) => {
    if (folderActionBusy.current) return;
    folderActionBusy.current = true;
    try {
      if (!(await flushTitleDrafts()) || !(await flushAll())) throw new Error("请先处理未保存输入");
      if (action === "empty") {
        type Candidate = {id:string; title:string; updatedAt:number};
        const candidates = await invoke<Candidate[]>("folder_empty_documents",{folderId,selected:null});
        if (!candidates.length) { setFolderActionNotice("没有可以清理的完全空白文档"); return; }
        if (!await ask({ title: `回收 ${candidates.length} 篇空白文档？`, detail: candidates.map(item => shownTitle(item.title)).join("\n"), confirm: "回收" })) return;
        const selected = candidates.map(item => ({documentId:item.id, expectedUpdatedAt:item.updatedAt}));
        const moved = await invoke<Candidate[]>("folder_empty_documents", {folderId,selected});
        pushSidebarUndo({id:crypto.randomUUID(),kind:"trash",label:`回收 ${moved.length} 篇空白文档`, direction:"restore",
          versions:moved.map(item=>({documentId:item.id,expectedUpdatedAt:item.updatedAt})),previousActiveDocumentId:activeDocumentId});
        await broadcastVaultChange(null,"trash"); await syncFromVault(); return;
      }
      const stored = singleId ? [await getVaultDocument(singleId)] : await listVaultDocuments();
      const targets = stored.filter(doc => doc.folderId === folderId &&
        (singleId ? doc.id === singleId : doc.titleOrigin === "temporary" && !doc.titleLocked));
      if (singleId && targets[0]?.title !== documentMap.get(singleId)?.title) {
        throw new Error("文档已移动或标题已变化，请查看后重新命名");
      }
      if (action === "propose") {
        await showProposedTitleResult(targets.filter(doc => !doc.proposedTitle && doc.body.trim()).map(doc => doc.id));
        return;
      }
      if (!targets.length) { setFolderActionNotice("当前文件夹没有待命名文档"); return; }
      const versions = targets.map(doc=>({documentId:doc.id,expectedUpdatedAt:doc.updatedAt}));
      const changes = await invoke<UndoDocumentTitleInput[]>("name_folder_documents",{folderId,documents:versions,useDate:action==="date",onlyUntitled:!singleId});
      pushSidebarUndo({id:crypto.randomUUID(),kind:"folderTitles",label:`为 ${changes.length} 篇文档命名`,changes});
      await broadcastVaultChange(null,"title"); await syncFromVault();
    } catch (error) { setFolderActionNotice(null); setWindowActionError(String(error)); }
    finally { folderActionBusy.current = false; }
  }, [activeDocumentId, documentMap, flushAll, flushTitleDrafts, showProposedTitleResult, pushSidebarUndo, syncFromVault, setFolderActionNotice]);

  const adoptableProposalCount = useMemo(() => adoptableProposals(documents).length, [documents]);
  const openProposedTitleReview = useCallback(() => {
    libraryTitles.dismissResult();
    setProposedTitleReviewOpen(true);
  }, [libraryTitles.dismissResult]);
  /** Adopts only proposals the author saw that still describe the stored document; one undo step for the batch. */
  const adoptProposedTitles = useCallback(async (shown: ThoughtDocument[]): Promise<AdoptionResult> => {
    const libraryId = windowLibraryContext?.libraryId;
    if (!libraryId) throw new Error("窗口尚未打开想法库");
    if (!(await flushTitleDrafts()) || !(await flushAll())) throw new Error("请先处理未保存的输入，再采纳标题");
    const versions = unchangedSinceShown(shown, new Map((await listVaultDocuments()).map(doc => [doc.id, doc])));
    const changes = versions.length
      ? await invoke<UndoDocumentTitleInput[]>("adopt_proposed_titles", { documents: versions, libraryId }) : [];
    if (changes.length) {
      const id = crypto.randomUUID();
      reviewAdoptionUndo.current = id;
      pushSidebarUndo({ id, kind: "folderTitles",
        label: changes.length === 1 ? `采纳拟定标题《${changes[0].expectedTitle}》` : `采纳 ${changes.length} 个拟定标题`, changes });
      await broadcastVaultChange(null, "title");
    }
    await syncFromVault();
    return { adopted: changes.length, skipped: shown.length - changes.length };
  }, [windowLibraryContext?.libraryId, flushTitleDrafts, flushAll, pushSidebarUndo, syncFromVault]);
  // The toast's timer may have run out while the list was open; closing it offers the undo again.
  const closeProposedTitleReview = useCallback(() => {
    setProposedTitleReviewOpen(false);
    const adoption = reviewAdoptionUndo.current;
    reviewAdoptionUndo.current = null;
    if (adoption && sidebarUndoEntries.at(-1)?.id === adoption) {
      setSidebarToastAction("undo");
      setSidebarUndoToastVisible(true);
    }
  }, [sidebarUndoEntries]);
  const setShowDraftTitles = useCallback((showDraftTitles: boolean) =>
    setEditorDisplayPreferences(current => ({ ...current, showDraftTitles })), [setEditorDisplayPreferences]);

  const openAiQueueReview = useCallback(async (job: AiJob) => {
    if (job.status !== "awaiting_review" && !(job.status === "applied" && job.kind === "polish")) return;
    if (job.options.sideDraft) {
      acknowledgeJob(job.id);
      setAiQueueOpen(false);
      setQueueReviewJobId(job.id);
      return;
    }
    if (!(await focusQueuedDocument(job.documentId))) {
      setWindowActionError("这篇文档不在列表里了，请先从回收站恢复。");
      return;
    }
    acknowledgeJob(job.id);
    setAiQueueOpen(false);
    setQueueReviewJobId(job.id);
    if (job.kind === "title") {
      setTitleTargetId(job.documentId);
      setTitleCandidate(titleCandidateFromAiJob(job));
      setTitleForceApplyAvailable(job.sourceTitle !== documentMap.get(job.documentId)?.title);
      setTitleActionError(
        titleCandidateFromAiJob(job) ? null : "保存的标题结果格式无效；原文未被修改，可拒绝后重试。"
      );
      setTitleSuggestionOpen(true);
      return;
    }
    if (job.kind === "organization") {
      const result = organizationResultFromAiJob(job);
      setOrganizationTargetId(job.documentId);
      setOrganizationCandidate(result?.proposal ?? null);
      setOrganizationPreparation(result?.preparation ?? null);
      setOrganizationForceApplyAvailable(Boolean(
        result && !organizationPreparationMatchesDocument(
          result.preparation,
          documentMap.get(job.documentId)
        )
      ));
      setOrganizationActionError(
        result ? null : "保存的标签整理结果格式无效；原文未被修改，可拒绝后重试。"
      );
      setOrganizationSuggestionOpen(true);
      return;
    }
    const expectedCandidateId = polishCandidateIdFromAiJob(job);
    setPolishTargetId(job.documentId);
    setPolishCandidate(null);
    setPolishActionError(null);
    setPolishSuggestionOpen(true);
    try {
      const stored = job.status === "applied"
        ? await loadLatestAppliedPolishCandidate(job.documentId)
        : await loadPendingPolishCandidate(job.documentId);
      if (!stored || stored.id !== expectedCandidateId) {
        setPolishActionError("保存的润色候选已经被其他候选替代；原文未被修改，可放弃此结果后重试。");
        return;
      }
      setPolishCandidate(stored);
      if (stored.originalBody !== documentMap.get(job.documentId)?.body) {
        setPolishActionError("正文在候选生成后已经变化；旧建议仍可查看，但不能覆盖新正文。");
      }
    } catch (error) {
      setPolishActionError(String(error));
    }
  }, [documentMap, focusQueuedDocument, loadPendingPolishCandidate, loadLatestAppliedPolishCandidate, acknowledgeJob]);

  const requestToolbarTask = useCallback(async (kind: AiJob["kind"], documentId: string, regenerate = false) => {
    const source = documentMap.get(documentId);
    if (!source || source.isDraft) return;
    try {
      const snapshot = await aiQueue.refresh();
      const previous = latestDocumentTask(snapshot.jobs, documentId, kind);
      if (previous && (!regenerate || previous.status === "queued" || previous.status === "running")) {
        if (previous.status === "awaiting_review" || (previous.status === "applied" && kind === "polish")) await openAiQueueReview(previous);
        else {
          setAiQueueFocusJobId(previous.id);
          setAiQueueOpen(true);
        }
        return;
      }
      if (!source.body.trim()) return;
      const selection = activeDocumentId === documentId ? modelMenus.toolbar.choices[kind] : undefined;
      const configurationError = ai.taskConfigurationError(kind, selection);
      if (configurationError) {
        if (documentId === activeDocumentId && !(selection?.model ?? ai.settings[`${kind}Model`]).trim()) {
          // The AI menu opens underneath, so the task is one click away once a model is chosen.
          setQuickAiMenuRequest({ pick: kind });
        } else {
          setManageAiInterface({ provider: selection?.provider ?? ai.settings[`${kind}Provider`] });
          setSettingsSection("ai");
          setSettingsOpen(true);
        }
        return;
      }
      const task = buildAiJobTasks({
        title: kind === "title", polish: kind === "polish", organization: kind === "organization",
        executionMode: "continuous"
      }, ai.settings, selection ? { [kind]: selection } : {})[0];
      if (kind === "polish") {
        task.options = { ...task.options, selection: await captureQueuedPolishSelection(
          applyWindowDocumentViewState(source, windowDocumentViewStates)
        ) };
      }
      if (!(await flushDocument(documentId))) throw new Error("正文尚未安全保存，AI 任务没有入队。");
      if (previous?.status === "awaiting_review") await aiQueue.resolve(previous.id, "rejected");
      // Failed attempts are retried explicitly from the queue, preserving their original range.
      // Regenerate creates a new request with the currently selected body/range.
      const receipt = await aiQueue.enqueue([documentId], [task], "manual", "continuous");
      if (selection && receipt.createdJobCount > 0) modelMenus.toolbar.consume([kind]);
      const next = latestDocumentTask((await aiQueue.refresh()).jobs, documentId, kind);
      setAiQueueFocusJobId(next?.id ?? null);
      setTitleSuggestionOpen(false); setPolishSuggestionOpen(false); setOrganizationSuggestionOpen(false);
      setQueueReviewJobId(null);
      setAiQueueOpen(true);
    } catch (error) {
      setWindowActionError(String(error));
      setAiQueueOpen(true);
    }
  }, [documentMap, aiQueue, ai, openAiQueueReview, flushDocument, windowDocumentViewStates, activeDocumentId, modelMenus.toolbar]);

  const runTitleGeneration = useCallback((id: string) => requestToolbarTask("title", id, true), [requestToolbarTask]);
  const requestAiTitle = useCallback(() => {
    if (activeDocument) void requestToolbarTask("title", activeDocument.id);
  }, [activeDocument, requestToolbarTask]);

  const confirmAiTitle = useCallback(async (force = false) => {
    if (!titleTargetId || !titleCandidate || titleApplying) return;
    if (force && !await ask({ title: "应用旧的标题建议？", detail: "生成之后，正文或标题又改过。", confirm: "应用" })) return;
    const returnToQueue = Boolean(queueReviewJobId);
    setTitleApplying(true);
    setTitleActionError(null);
    try {
      const applied = queueReviewJobId
        ? await applyQueuedAiTitle(queueReviewJobId, titleTargetId, titleCandidate.title, force)
        : await applyAiTitle(titleTargetId, titleCandidate.title);
      if (!applied) {
        setTitleActionError("标题没有应用：正文仍有未保存内容。");
        return;
      }
      if (queueReviewJobId) await aiQueue.refresh();
      setTitleSuggestionOpen(false);
      setTitleTargetId(null);
      setTitleCandidate(null);
      setQueueReviewJobId(null);
      setTitleForceApplyAvailable(false);
      if (returnToQueue) setAiQueueOpen(true);
    } catch (error) {
      const message = String(error);
      setTitleActionError(message);
      if (queueReviewJobId && sourceMessage(error).includes(untranslated("已经变化"))) {
        setTitleForceApplyAvailable(true);
      }
    } finally {
      setTitleApplying(false);
    }
  }, [
    aiQueue,
    applyAiTitle,
    applyQueuedAiTitle,
    queueReviewJobId,
    titleApplying,
    titleCandidate,
    titleTargetId
  ]);

  const openManualTitle = useCallback(
    async (documentId: string) => {
      const document = documentMap.get(documentId);
      if (!document || document.isDraft) return;
      await navigateDocumentSafely(documentId, () => {
      // Keep the current flow range if it already contains the context-menu target.
      if (viewMode === "flow" && !visibleFlowDocuments.some(({ id }) => id === documentId)) {
        setActiveFolderId(document.folderId);
        setSearchQuery("");
        setSelectedFlowOnly(false);
        setDocumentSelectionMode(false);
        setSelectedDocumentIds([]);
        setReorderModeActive(false);
      }
      setEditorRevealRequest(null);
      if (viewMode !== "flow") setPreviewId(document.id);
      setActiveDocumentId(document.id);
      titleDrafts.start(document.id, displayTitle(document));
      });
    },
    [documentMap, viewMode, visibleFlowDocuments, titleDrafts.start, navigateDocumentSafely, displayTitle]
  );

  const saveManualOrganization = useCallback(
    async (input: ManualOrganizationInput, base: ManualOrganizationInput): Promise<boolean> => {
      if (organizeSaving) return false;
      setOrganizeSaving(true);
      setOrganizeError(null);
      try {
        const updated = await updateManualOrganization(input, base);
        if (!updated) {
          setOrganizeError("没有保存：正文还有未保存的内容。");
          return false;
        }
        return true;
      } catch (error) {
        setOrganizeError(String(error));
        return false;
      } finally {
        setOrganizeSaving(false);
      }
    },
    [organizeSaving, updateManualOrganization]
  );

  const saveDocumentTags = async (documentId: string, tags: string[], base: readonly string[]) => {
    const target = documentMap.get(documentId);
    if (!target) return false;
    try {
      const saved = await updateManualOrganization({ ...organizationOf(target), tags }, { ...organizationOf(target), tags: [...base] });
      if (!saved) setWindowActionError("标签没有保存：正文还有未保存的内容。");
      return !!saved;
    } catch (error) { setWindowActionError(`标签没有保存：${String(error)}`); return false; }
  };

  const runOrganizationGeneration = useCallback((id: string) => requestToolbarTask("organization", id, true), [requestToolbarTask]);
  const requestAiOrganization = useCallback(() => {
    if (activeDocument) void requestToolbarTask("organization", activeDocument.id);
  }, [activeDocument, requestToolbarTask]);

  const confirmAiOrganization = useCallback(async (force = false, selectedTags?: string[]) => {
    if (
      !organizationTargetId ||
      !organizationCandidate ||
      !organizationPreparation ||
      organizationApplying
    ) return;
    const stale =
      !organizationPreparationMatchesDocument(
        organizationPreparation,
        documentMap.get(organizationTargetId)
      );
    if (stale && !force) {
      setOrganizationActionError(
        queueReviewJobId
          ? "文档在候选生成后已经变化。建议重新生成；也可以明确选择无视变化仍应用。"
          : "文档在候选生成后已经变化。这份旧建议仍可查看，但不能覆盖新状态，请重新生成。"
      );
      setOrganizationForceApplyAvailable(Boolean(queueReviewJobId));
      return;
    }
    if (force && !await ask({ title: "应用旧的标签整理？", detail: "生成之后，正文或标签又改过。", confirm: "应用" })) return;
    const returnToQueue = Boolean(queueReviewJobId);
    setOrganizationApplying(true);
    setOrganizationActionError(null);
    try {
      const applied = await applyAiOrganization({
        documentId: organizationTargetId,
        expectedUpdatedAt: organizationPreparation.document.updatedAt ?? 0,
        expectedSnapshotToken: organizationPreparation.snapshotToken,
        documentType: organizationCandidate.documentType,
        seriesName: organizationCandidate.seriesName,
        tags: organizationCandidate.tags.filter((tag) => !selectedTags || selectedTags.includes(tag)),
        aiJobId: queueReviewJobId,
        force
      });
      if (!applied) {
        setOrganizationActionError("整理没有应用：正文仍有未保存内容。");
        return;
      }
      if (queueReviewJobId) await aiQueue.refresh();
      setOrganizationSuggestionOpen(false);
      setOrganizationTargetId(null);
      setOrganizationCandidate(null);
      setOrganizationPreparation(null);
      setQueueReviewJobId(null);
      setOrganizationForceApplyAvailable(false);
      if (returnToQueue) setAiQueueOpen(true);
    } catch (error) {
      const message = String(error);
      setOrganizationActionError(message);
      if (queueReviewJobId && (sourceMessage(error).includes(untranslated("已经变化")) || sourceMessage(error).includes(untranslated("已被修改")))) {
        setOrganizationForceApplyAvailable(true);
      }
    } finally {
      setOrganizationApplying(false);
    }
  }, [
    applyAiOrganization,
    aiQueue,
    documentMap,
    organizationApplying,
    organizationCandidate,
    organizationPreparation,
    organizationTargetId,
    queueReviewJobId
  ]);

  const refreshTagManager = useCallback(async () => {
    const request = ++tagManagerRequestRef.current;
    const [tags, revisions] = await Promise.all([loadTags(), loadTagMergeRevisions()]);
    if (request !== tagManagerRequestRef.current) return;
    setManagedTags(tags);
    setTagMergeRevisions(revisions);
  }, [loadTagMergeRevisions, loadTags]);

  const openTagManager = useCallback(async () => {
    setTagManagerOpen(true);
    setTagManagerLoading(true);
    setTagManagerError(null);
    try {
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerLoading(false);
    }
  }, [refreshTagManager]);

  const runTagMerge = useCallback(async (sourceTagId: string, targetTagId: string) => {
    if (tagManagerBusy) return;
    setTagManagerBusy(true);
    setTagManagerError(null);
    try {
      const result = await mergeTags(sourceTagId, targetTagId);
      if (!result) {
        setTagManagerError("仍有文档尚未保存，标签没有融合。");
        return;
      }
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerBusy(false);
    }
  }, [mergeTags, refreshTagManager, tagManagerBusy]);

  const runTagRename = useCallback(async (tagId: string, name: string) => {
    if (tagManagerBusy) return;
    setTagManagerBusy(true);
    setTagManagerError(null);
    try {
      const result = await renameTag(tagId, name);
      if (!result) {
        setTagManagerError("仍有文档尚未保存，标签没有重命名。");
        return;
      }
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerBusy(false);
    }
  }, [refreshTagManager, renameTag, tagManagerBusy]);

  const runTagAliasAdd = useCallback(async (tagId: string, alias: string) => {
    if (tagManagerBusy) return;
    setTagManagerBusy(true);
    setTagManagerError(null);
    try {
      const result = await addTagAlias(tagId, alias);
      if (!result) {
        setTagManagerError("仍有文档尚未保存，别名没有添加。");
        return;
      }
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerBusy(false);
    }
  }, [addTagAlias, refreshTagManager, tagManagerBusy]);

  const runTagAliasRemove = useCallback(async (tagId: string, alias: string) => {
    if (tagManagerBusy) return;
    setTagManagerBusy(true);
    setTagManagerError(null);
    try {
      const result = await removeTagAlias(tagId, alias);
      if (!result) {
        setTagManagerError("仍有文档尚未保存，别名没有移除。");
        return;
      }
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerBusy(false);
    }
  }, [refreshTagManager, removeTagAlias, tagManagerBusy]);

  const runTagMergeUndo = useCallback(async (revisionId: string) => {
    if (tagManagerBusy) return;
    setTagManagerBusy(true);
    setTagManagerError(null);
    try {
      const result = await undoTagMerge(revisionId);
      if (!result) {
        setTagManagerError("仍有文档尚未保存，融合没有撤回。");
        return;
      }
      await refreshTagManager();
    } catch (error) {
      setTagManagerError(String(error));
    } finally {
      setTagManagerBusy(false);
    }
  }, [refreshTagManager, tagManagerBusy, undoTagMerge]);

  const runPolishGeneration = useCallback((id: string) => requestToolbarTask("polish", id, true), [requestToolbarTask]);
  const requestPolish = useCallback(async () => {
    if (!activeDocument || activeDocument.isDraft) return;
    try {
      const latest = latestDocumentTask((await aiQueue.refresh()).jobs, activeDocument.id, "polish");
      if (latest) { await requestToolbarTask("polish", activeDocument.id); return; }
      // Previously saved standalone candidates remain reviewable after the entry migration.
      const stored = await loadPendingPolishCandidate(activeDocument.id)
        ?? await loadLatestAppliedPolishCandidate(activeDocument.id);
      if (stored) {
        setQueueReviewJobId(null); setPolishTargetId(activeDocument.id);
        setPolishCandidate(stored); setPolishActionError(null); setPolishSuggestionOpen(true);
        return;
      }
      await requestToolbarTask("polish", activeDocument.id);
    } catch (error) { setWindowActionError(String(error)); }
  }, [activeDocument, aiQueue, requestToolbarTask, loadPendingPolishCandidate, loadLatestAppliedPolishCandidate]);

  const confirmPolish = useCallback(
    async (replacementText: string) => {
      if (!polishTargetId || !polishCandidate || polishApplying) return;
      const linkedAiJobId = queueReviewJobId ?? polishCandidate.aiJobId ?? null;
      const returnToQueue = Boolean(queueReviewJobId);
      const newBody =
        polishCandidate.originalBody.slice(0, polishCandidate.selectionStart) +
        replacementText +
        polishCandidate.originalBody.slice(polishCandidate.selectionEnd);
      setPolishApplying(true);
      setPolishActionError(null);
      try {
        const applied = polishCandidate.status === "applied"
          ? await reapplyPolishCandidate(polishTargetId, polishCandidate.id, newBody)
          : await applyAiPolish(
              polishTargetId,
              polishCandidate.originalBody,
              newBody,
              polishCandidate.id,
              linkedAiJobId
            );
        if (!applied) {
          setPolishActionError("润色没有应用：正文仍有未保存内容。");
          return;
        }
        if (linkedAiJobId) await aiQueue.refresh();
        setPolishSuggestionOpen(false);
        setPolishTargetId(null);
        setPolishCandidate(null);
        setQueueReviewJobId(null);
        if (returnToQueue) setAiQueueOpen(true);
        setCompletedPolishDocumentIds((current) => {
          const next = new Set(current);
          next.delete(polishTargetId);
          return next;
        });
      } catch (error) {
        setPolishActionError(String(error));
      } finally {
        setPolishApplying(false);
      }
    },
    [
      aiQueue,
      applyAiPolish,
      polishApplying,
      polishCandidate,
      polishTargetId,
      queueReviewJobId,
      reapplyPolishCandidate
    ]
  );

  const discardCurrentPolish = useCallback(async () => {
    if (!polishCandidate || polishCandidate.status !== "pending" || polishApplying) return;
    const returnToQueue = Boolean(queueReviewJobId);
    setPolishApplying(true);
    setPolishActionError(null);
    try {
      await discardPolishCandidate(polishCandidate.id);
      const linkedAiJobId = queueReviewJobId ?? polishCandidate.aiJobId ?? null;
      if (linkedAiJobId) await aiQueue.resolve(linkedAiJobId, "rejected");
      setPolishSuggestionOpen(false);
      setPolishTargetId(null);
      setPolishCandidate(null);
      setQueueReviewJobId(null);
      if (returnToQueue) setAiQueueOpen(true);
      setCompletedPolishDocumentIds((current) => {
        const next = new Set(current);
        next.delete(polishCandidate.documentId);
        return next;
      });
    } catch (error) {
      setPolishActionError(String(error));
    } finally {
      setPolishApplying(false);
    }
  }, [aiQueue, discardPolishCandidate, polishApplying, polishCandidate, queueReviewJobId]);

  const acknowledgeCurrentPolish = useCallback(async () => {
    if (
      !polishTargetId ||
      !polishCandidate ||
      polishCandidate.status !== "pending" ||
      polishApplying
    ) return;
    const linkedAiJobId = queueReviewJobId ?? polishCandidate.aiJobId ?? null;
    const returnToQueue = Boolean(queueReviewJobId);
    setPolishApplying(true);
    setPolishActionError(null);
    try {
      const acknowledged = await acknowledgePolishCandidate(
        polishTargetId,
        polishCandidate.id,
        linkedAiJobId
      );
      if (!acknowledged) {
        setPolishActionError("润色结果没有确认：正文仍有未保存内容。");
        return;
      }
      if (linkedAiJobId) await aiQueue.refresh();
      setPolishSuggestionOpen(false);
      setPolishTargetId(null);
      setPolishCandidate(null);
      setQueueReviewJobId(null);
      if (returnToQueue) setAiQueueOpen(true);
      setCompletedPolishDocumentIds((current) => {
        const next = new Set(current);
        next.delete(polishTargetId);
        return next;
      });
    } catch (error) {
      setPolishActionError(String(error));
    } finally {
      setPolishApplying(false);
    }
  }, [
    acknowledgePolishCandidate,
    aiQueue,
    polishApplying,
    polishCandidate,
    polishTargetId,
    queueReviewJobId
  ]);

  const rejectQueueReview = useCallback(async (kind: AiJob["kind"]) => {
    const jobId = queueReviewJobId;
    if (!jobId) return true;
    try {
      await aiQueue.resolve(jobId, "rejected");
      setQueueReviewJobId(null);
      return true;
    } catch (error) {
      const message = String(error);
      if (kind === "title") setTitleActionError(message);
      else if (kind === "organization") setOrganizationActionError(message);
      else setPolishActionError(message);
      return false;
    }
  }, [aiQueue, queueReviewJobId]);

  const regenerateQueueReview = useCallback(async (kind: AiJob["kind"], documentId: string) => {
    await requestToolbarTask(kind, documentId, true);
  }, [requestToolbarTask]);

  const dismissAiReview = (kind: AiJob["kind"]) => {
    if (kind === "title") { if (titleApplying) return; setTitleSuggestionOpen(false); }
    if (kind === "polish") { if (polishApplying) return; setPolishSuggestionOpen(false); }
    if (kind === "organization") { if (organizationApplying) return; setOrganizationSuggestionOpen(false); }
    setQueueReviewJobId(null);
    if (queueReviewJobId) setAiQueueOpen(true);
  };

  // The one in front counts before its place is recorded, and a place that is gone takes its tab with it.
  const flowTabs = quickPair || !flowTabsEnabled ? [] : (flowOpen && !flowPlaces.includes(activeFolderId) ? [...flowPlaces, activeFolderId] : flowPlaces)
    .filter(place => flowOpen && place === activeFolderId || placeName(place) !== null);
  const flowName = searchQuery.trim() ? `${searchWholeLibrary ? "全库" : activeFolderName} · 搜索「${searchQuery.trim()}」`
    : selectedFlowOnly ? `${activeFolderName} · 仅显示选中项` : activeFolderName;
  // Named by where it leads: the folder of the draft in front, which need not be that of any flow already open, or the draft being read.
  const flowCommand = !flowOpen ? `一图流 · ${flowName} · ${folderDocuments.length} 篇` : activeDocument ? `回到单篇 · ${displayTitle(activeDocument)}` : "回到单篇";
  const flowHint = !flowOpen ? `把「${flowName}」的 ${folderDocuments.length} 篇连成一页` : activeDocument ? `回到单篇，只看正在读的《${displayTitle(activeDocument)}》` : "回到单篇";
  useCloseTabShortcut({
    enabled: flowOpen || editorDisplayPreferences.multiTabEnabled && viewMode === "single",
    activeTabId: flowOpen ? flowTabId(activeFolderId) : activeDocumentId && (pinnedIds.includes(activeDocumentId) || previewId === activeDocumentId)
      ? activeDocumentId : null,
    shortcut: shortcutPreferences.closeDocumentTab,
    blocked: () => Boolean(windowTransitionRef.current),
    onClose: (id) => { void (flowTabPlace(id) !== null ? closeFlowTab(flowTabPlace(id)!) : closePinnedDocument(id)); }
  });

  useCycleTabShortcut({
    enabled: flowOpen || viewMode === "single" && (editorDisplayPreferences.multiTabEnabled || flowTabs.length > 0),
    tabIds: [...orderedDocumentTabIds(previewId, pinnedIds, documentMap), ...flowTabs.map(flowTabId)],
    activeTabId: flowOpen ? flowTabId(activeFolderId) : activeDocumentId,
    nextShortcut: shortcutPreferences.nextDocumentTab,
    previousShortcut: shortcutPreferences.previousDocumentTab,
    blocked: () => Boolean(windowTransitionRef.current),
    onActivate: activateTab,
    onError: error => setWindowActionError(`没有切换标签：${String(error)}`)
  });

  const panelsRestoredRef = useRef(false);
  useEffect(() => {
    if (panelsRestoredRef.current || loading || !initialSelectionReady) return;
    panelsRestoredRef.current = true;
    const panels = initialSession?.panels;
    if (!panels) return;
    if (panels.historyId) void openHistory(panels.historyId);
    const infoId = panels.organizeId ?? panels.relationsId;
    if (infoId) openDocumentInfo(infoId);
    if (panels.tagManager) void openTagManager();
    if (panels.switchLibrary) openLibrarySwitcher();
  }, [initialSession, loading, initialSelectionReady, openHistory, openDocumentInfo, openTagManager, openLibrarySwitcher]);

  useEditorSearchShortcuts({
    active: Boolean(activeDocument), flow: viewMode === "flow",
    blocked: () => Boolean(windowTransitionRef.current),
    onFlowSearch: (action) => {
      setFlowReplaceNotice(null);
      setFlowReplaceError(null);
      setFlowSearchOpen(true);
      setFlowReplaceExpanded(action === "replace");
      setFlowSearchFocusRequest((current) => ({
        action, requestId: (current?.requestId ?? 0) + 1
      }));
    }
  });

  const trashOpenDocument = useCallback(async (id: string) => {
    try { if (await flushTitleDrafts()) await moveLibraryDocumentToTrash(id); }
    catch (error) { setWindowActionError(`删除失败：${String(error)}`); }
  }, [flushTitleDrafts, moveLibraryDocumentToTrash]);
  useEffect(() => {
    const handleDocumentCommand = (event: KeyboardEvent) => {
      if (windowTransitionRef.current || event.defaultPrevented || event.repeat || event.isComposing || event.key === "Process") return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input,textarea,select,[role="menu"],.floating-search-panel,.side-draft-panel') ||
        (target?.isContentEditable && !target.closest('.cm-editor'))) return;
      const id = target?.closest<HTMLElement>('[data-reorder-document-id]')?.dataset.reorderDocumentId ?? activeDocument?.id;
      if (!id || !documentMap.has(id)) return;
      if (shortcutMatchesEvent(shortcutPreferences.retainDocument, event)) {
        event.preventDefault(); event.stopPropagation();
        void (async () => {
          try { if (await flushTitleDrafts()) await retainDocument(id); }
          catch (error) { setWindowActionError(`无法保留当前文档：${String(error)}`); }
        })();
      } else if (shortcutMatchesEvent(shortcutPreferences.completeDocument, event)) {
        event.preventDefault(); event.stopPropagation();
        void completeDocument(id);
      } else if (shortcutMatchesEvent(shortcutPreferences.trashDocument, event)) {
        event.preventDefault(); event.stopPropagation();
        void trashOpenDocument(id);
      }
    };
    window.addEventListener("keydown", handleDocumentCommand, true);
    return () => window.removeEventListener("keydown", handleDocumentCommand, true);
  }, [activeDocument?.id, documentMap, flushTitleDrafts, retainDocument, completeDocument, trashOpenDocument, shortcutPreferences, displayTitle]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (windowTransitionRef.current || event.defaultPrevented) return;
      if (event.repeat || event.isComposing || event.key === "Process") return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (event.key === "Escape" && document.querySelector('.floating-search-panel, [role="menu"]')) return;
      // A side draft's history closes itself first.
      if (event.key === "Escape" && document.querySelector(".side-draft-panel .history-view") &&
        (event.target === document.body || (event.target as Element | null)?.closest?.(".side-draft-panel"))) return;
      if (event.key === "Escape" && peekOriginRef.current) { event.preventDefault(); endPeek(); return; }
      if (event.key === "Escape" && quickPage && !documentSelectionMode) { event.preventDefault(); void leaveFocus(); return; }
      if (event.key === "Escape" && documentSelectionMode) {
        event.preventDefault();
        changeDocumentSelectionMode(false);
        return;
      }
      const target = event.target as HTMLElement | null;
      const moveBinding = !event.defaultPrevented && findFolderMoveShortcutBinding(
        event, folderMoveBindings, shortcutPreferences);
      const insideSideDraft = !!target?.closest(".side-draft-panel");
      if (!insideSideDraft && moveBinding && moveBinding.libraryId === windowLibraryContext?.libraryId) {
        const ids = documentMoveShortcutTargets(target, activeDocument?.id ?? null,
          documentSelectionMode ? selectedDocumentIds : []);
        if (ids.length) {
          event.preventDefault();
          void moveSelectedDocuments(moveBinding.operation, ids, moveBinding.folderId, true);
          return;
        }
      }
      const editingControl =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.tagName === "SELECT";
      if (shouldHandleSidebarUndo(event, target)) {
        event.preventDefault();
        void undoLatestSidebarOperation();
        return;
      }
      if (shouldHandleSidebarRedo(
        event,
        target,
        [shortcutPreferences.redo, shortcutPreferences.alternateRedo]
      )) {
        event.preventDefault();
        void redoLatestSidebarOperation();
        return;
      }
      const matches = (id: Exclude<keyof ShortcutPreferences, "linePrefixes">) =>
        shortcutMatchesEvent(shortcutPreferences[id], event);

      if (matches("markDiagnosticMoment")) {
        event.preventDefault();
        setDiagnosticMarkOpen(true);
        return;
      }

      if (!editingControl && matches("toggleDraftTitles")) {
        event.preventDefault(); setEditorDisplayPreferences(current => ({...current, showDraftTitles:!current.showDraftTitles})); return;
      }
      if (!editingControl && !insideSideDraft && activeDocument && (matches("nameByNumber") || matches("nameByDate"))) {
        event.preventDefault(); void folderDocumentAction(activeDocument.folderId, matches("nameByDate") ? "date" : "number", activeDocument.id); return;
      }
      if (matches("navigateBack") || matches("navigateForward")) {
        if (editingControl || event.repeat) return;
        event.preventDefault();
        void travelDocuments(matches("navigateBack") ? -1 : 1);
        return;
      }
      if (matches("previewGuide")) {
        event.preventDefault();
        setPreviewGuideHeld(true);
        return;
      }
      if (matches("newDocument")) {
        event.preventDefault();
        void quickCapture();
        return;
      }
      if (matches("toggleSidebar")) {
        event.preventDefault();
        toggleDirectory();
        return;
      }
      if (matches("focusMode")) {
        event.preventDefault();
        void (quickPage ? leaveFocus() : enterFocus());
        return;
      }
      if (matches("openFlow")) {
        event.preventDefault();
        if (!quickPair) void changeViewMode(viewMode === "flow" ? "single" : "flow");
        return;
      }
      if (matches("toggleSideDraft")) {
        event.preventDefault();
        if (activeDocument && !activeDocument.isDraft && documentLeases.ready) toggleSideDrafts();
        return;
      }
      if (matches("commandPalette")) {
        event.preventDefault();
        setPaletteOpen(true);
        return;
      }
      if (matches("focusSearch")) {
        event.preventDefault();
        if (sidebarHidden) toggleDirectory();
        window.dispatchEvent(new Event("thoughtrail:focus-search"));
        return;
      }
      if (matches("switchLibrary")) {
        event.preventDefault();
        openLibrarySwitcher();
        return;
      }
      if (insideSideDraft || editingControl || !activeDocument || activeDocument.isDraft) return;
      if (matches("editTitle")) {
        event.preventDefault();
        openManualTitle(activeDocument.id);
      } else if (matches("generateTitle") && !titleSuggestionOpen) {
        event.preventDefault();
        requestAiTitle();
      } else if (matches("polish")) {
        event.preventDefault();
        void requestPolish();
      } else if (matches("organize") && !organizationSuggestionOpen) {
        event.preventDefault();
        requestAiOrganization();
      }
    }
    function handleKeyUp(event: KeyboardEvent) {
      if (
        previewGuideHeld &&
        previewShortcutReleasedByKeyboardEvent(shortcutPreferences.previewGuide, event)
      ) endPeek();
    }
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", endPeek);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", endPeek);
    };
  }, [
    activeDocument, folderDocumentAction, setEditorDisplayPreferences,
    changeDocumentSelectionMode,
    documentSelectionMode,
    endPeek,
    openManualTitle,
    openLibrarySwitcher,
    organizationSuggestionOpen,
    previewGuideHeld, travelDocuments,
    quickCapture,
    toggleQuickIdeaMode, quickPage,
    viewMode, activeFolderId, knownTags, changeViewMode, quickPair, activeDocument, documentLeases.ready,
    requestAiOrganization,
    requestAiTitle,
    requestPolish,
    redoLatestSidebarOperation,
    shortcutPreferences,
    folderMoveBindings,
    windowLibraryContext?.libraryId,
    selectedDocumentIds,
    moveSelectedDocuments,
    sidebarHidden, toggleDirectory,
    titleSuggestionOpen,
    undoLatestSidebarOperation
  ]);

  useEffect(() => {
    if (initialSelectionReady && !loading && (!activeDocument || documentLeases.ready || documentLeases.error)) workspaceContentPainted(viewMode === "single" && !documentLeases.error ? activeDocument?.id ?? null : null);
  }, [initialSelectionReady, loading, activeDocument, viewMode, documentLeases.ready, documentLeases.error]);

  // Gate only the first layout. Later refreshes and lease changes must not
  // unmount a live editor or erase its undo/selection state.
  if (!initialLayoutShownRef.current) {
    if (!loadError && (!initialSelectionReady || loading ||
      (activeDocument && !documentLeases.ready && !documentLeases.error))) return <WindowLoading />;
    initialLayoutShownRef.current = true;
  }

  // An empty folder on screen is where its own button writes; elsewhere the open document decides.
  const emptyFolderId = viewMode === "flow" && activeStoredFolder && !searchQuery.trim() ? activeStoredFolder.id : undefined;
  const emptyStateModel = resolveWorkspaceEmptyState({
    creationFolderName: folders.find(folder => folder.id === (emptyFolderId ?? creationFolderRef.current))?.name ?? ROOT_FOLDER_LABEL,
    loading,
    loadError,
    query: searchQuery,
    selectedFlowOnly,
    activeFolderId,
    activeFolderName,
    totalDocumentCount: listedDocuments.length,
    noActiveTab: viewMode === "single" && !activeDocument
  });
  const runEmptyStateAction = (kind: WorkspaceEmptyActionKind) => {
    switch (kind) {
      case "clearSearch":
        changeSearchQuery("");
        break;
      case "showAllDocuments":
        setSelectedFlowOnly(false);
        break;
      case "quickCapture":
        void quickCapture({}, undefined, emptyFolderId);
        break;
      case "import":
        openFolderImport(importFolderId);
        break;
    }
  };
  const emptyStateAction = (action: typeof emptyStateModel.primaryAction) => action
    ? { label: action.label, onClick: () => runEmptyStateAction(action.kind) }
    : undefined;

  const workspaceEmptyState = (
    <WorkspaceEmptyState
      title={emptyStateModel.title}
      description={emptyStateModel.description}
      primaryAction={emptyStateAction(emptyStateModel.primaryAction)}
      secondaryAction={emptyStateAction(emptyStateModel.secondaryAction)}
    />
  );
  const sidebarToastEntry = sidebarToastAction === "undo"
    ? sidebarUndoEntries.at(-1)
    : sidebarRedoEntries.at(-1);

  // A task without a model is a choice still open, shown where the choice is made. Only a chosen one that cannot run is a problem.
  const tasksWithModel = AI_TASKS.filter(kind => ai.settings?.[`${kind}Model`]?.trim());
  const configurationProblems = ai.configurationState === "error"
    ? summarizeAiProblems(tasksWithModel.flatMap(kind => {
      const reason = ai.taskConfigurationError?.(kind);
      return reason ? [{ label: AI_JOB_KIND_LABELS[kind], reason }] : [];
    })) : "";
  const localProblem = ai.settings?.embeddingModel?.trim() || tasksWithModel.some(kind => ai.settings[`${kind}Provider`] === "ollama") ? ai.connectionError : null;
  const warningScope = windowLibraryContext?.libraryId ?? "loading";
  const appWarnings: AppWarning[] = [
    ...(configurationProblems || localProblem ? [{ id: "ai-configuration", title: "AI 配置与连接",
      message: [...new Set([configurationProblems, localProblem].filter(Boolean))].join("\n"), section: "ai" as const }] : []),
    ...(ai.error ? [{id:"ai-action",title:"AI 操作",message:ai.error,section:"ai" as const}] : []),
    ...aiQueue.jobs.filter(job => job.status === "failed" && unreadJobIds.includes(job.id)).map(job => ({
      id: `ai-job:${warningScope}:${job.id}:${job.attemptCount}`, title: `${AI_JOB_KIND_LABELS[job.kind]}失败 · ${shownTitle(job.documentTitle)}`,
      message: job.error || "任务未成功完成，可在 AI 处理队列中查看和重试。", section: "ai" as const
    })),
    ...(backup.warning ? [{ id: `backup:${warningScope}`, title: "数据库备份提醒", message: backup.warning, section: "backup" as const }] : []),
    ...(backup.error ? [{ id: `backup-action:${warningScope}`, title: "备份操作未完成", message: backup.error, section: "backup" as const }] : [])
  ];
  const visibleWarnings = appWarnings.filter(warning => !warningDismissals.isDismissed(warning));
  const aiWarnings = appWarnings.filter(warning => warning.section === "ai");
  const activeAiWarnings = visibleWarnings.filter(warning => warning.section === "ai");
  const warningNotices = (warnings: AppWarning[], action?: { label: string; run: () => void }) => <WarningNotices warnings={warnings} action={action}
    isDismissed={warningDismissals.isDismissed} onDismiss={warning => {
      warningDismissals.dismiss(warning);
      const job = aiQueue.jobs.find(job => warning.id === `ai-job:${warningScope}:${job.id}:${job.attemptCount}`);
      if (job) acknowledgeJob(job.id);
    }} onRestore={warningDismissals.restore} />;
  const settingsWarnings = visibleWarnings.filter(warning => warning.section !== "ai");
  const openSettings = () => {
    // A narrow window lists the sections first; otherwise go straight to the last one used.
    setSettingsSection(settingsFitsTwoPanes() ? lastSettingsSection.current : null);
    setSettingsOpen(true);
  };
  const leaveSettingsSection = () => {
    if (!settingsFitsTwoPanes()) setSettingsSection(null);
    else setSettingsVisit(visit => visit + 1);
  };
  const openToolbarTransfer = () => { setTransferTargetFolderId(defaultImportFolderId); setTransferError(null); setTransferOpen(true); };
  const organizeDocument = (documentId: string) => { if (!editTagsInPlace(documentId)) openDocumentInfo(documentId); };
  const openToolbarOrganize = () => { if (activeDocument) organizeDocument(activeDocument.id); };
  const showTag = (tag: string) => {
    setSidebarHidden(false); setSearchQuery("");
    setSidebarRevealRequest({ kind: "tag", space: "library", id: tagViewId(tag), requestId: crypto.randomUUID() });
  };
  const locateInSidebar = (id: string) => {
    setSidebarHidden(false); setSearchQuery(""); setSearchWholeLibrary(false);
    setSidebarRevealRequest({ kind: "document", space: "library", id, requestId: crypto.randomUUID(), collapseOthers: editorDisplayPreferences.collapseOnLocate });
  };
  const infoAnchor = () => organizeTargetId === activeDocumentId
    && document.querySelector(viewMode === "flow" ? ".flow-card.is-active .flow-card__meta" : ".workspace .document-meta")
    || document.querySelector(`.sidebar [data-reorder-id="${organizeTargetId}"]`) || document.querySelector(".workspace-menu");
  const closeToolbarWindows = () => { void closeAllWindows().catch(error => setWindowActionError(String(error))); };
  // Under a history or the trash the draft is out of sight: no command may act on it.
  const textCovered = historyVisible || trashOpen;
  const documentActionsDisabled = !activeDocument || Boolean(activeDocument.isDraft) || textCovered;
  const requestSideTransfer = (undo: boolean) => {
    if (!activeDocument || textCovered || !windowLibraryContext?.libraryId) return;
    window.dispatchEvent(new CustomEvent("thoughtrail:side-transfer", {
      detail: {documentId: activeDocument.id, libraryId: windowLibraryContext.libraryId, undo}
    }));
  };
  const sideTransferCommands = [
    {label: "全文移到新侧稿", hint: "原正文会清空，可撤回", icon: "import" as const, disabled: documentActionsDisabled || !documentLeases.ready || !activeDocument?.body,
      run: () => requestSideTransfer(false)},
    ...(sideTransferUndoAvailable ? [{label: "撤回全文转移", icon: "history" as const, disabled: textCovered, run: () => requestSideTransfer(true)}] : [])
  ];
  const insertReference = () => {
    const side = lastSideEditor.current;
    const target = sideVisible && side && side.ownerId === activeDocument?.id ? side.editorId : activeDocument?.id;
    if (!target || !insertFileReference(target)) setWindowActionError("请先显示要插入文件的文档正文，再插入文件引用。");
  };
  const travelTarget = (direction: -1 | 1) => navigationHistory.current.target(direction, id => documentMap.has(id)) === null;
  const documentCommands: WorkspaceMenuItem[] = [
    { tool: "history", label: "历史", icon: "history", run: () => void openHistory(activeDocument?.id), disabled: documentActionsDisabled },
    { tool: "organize", label: "标签与关系", icon: "tag", run: openToolbarOrganize, disabled: documentActionsDisabled },
    { tool: "transfer", label: "导出 Markdown…", icon: "export", run: () => void exportActiveDocument(), disabled: documentActionsDisabled },
    { label: "移入回收站", icon: "trash", shortcut: shortcutPreferences.trashDocument, run: () => { if (activeDocument) void trashOpenDocument(activeDocument.id); }, disabled: documentActionsDisabled }
  ];
  const pairCommand: WorkspaceMenuItem = { tool: "pair", label: "拼接两篇…", icon: "link", run: () => setPairPickerOpen(true), disabled: pairCandidates.length < 2 };
  const closeWindowsCommand: WorkspaceMenuItem = { tool: "more", label: "关闭全部窗口", icon: "windows", run: closeToolbarWindows };
  // Tools the user took off the toolbar, or that no longer fit, stay reachable from the menu.
  const off = (id: QuickToolbarItem) => quickToolbarHidden(id) || toolbar.overflow.some(folded => folded === id);
  const leftToggle = !quickToolbarHidden("sidebar"), rightToggle = !quickToolbarHidden("sideDrafts");
  const foldedCommands: (WorkspaceMenuItem | false)[] = [
    !leftToggle && { tool: "sidebar", label: sidebarHidden ? "打开目录" : "收起目录", icon: "sidebar", run: toggleDirectory },
    off("navigation") && { tool: "navigation", label: "返回上一文档", icon: "chevronLeft", run: () => void travelDocuments(-1), disabled: travelTarget(-1) },
    off("navigation") && { label: "前进到下一文档", icon: "chevronRight", run: () => void travelDocuments(1), disabled: travelTarget(1) },
    off("view") && !quickPair && { tool: "view", label: flowCommand, hint: flowHint, icon: "stack", shortcut: shortcutPreferences.openFlow, run: () => void changeViewMode(flowOpen ? "single" : "flow") },
    off("ai") && { tool: "ai", label: "AI…", icon: "sparkle", run: () => setQuickAiMenuRequest({}) },
    !rightToggle && !sideShown && { tool: "sideDrafts", label: "侧稿", icon: "panelRight", run: toggleSideDrafts, disabled: documentActionsDisabled || !documentLeases.ready },
    toolbar.overflow.includes("dissolve") && { label: "解散组合", run: () => void dissolveQuickPair() },
    toolbar.overflow.includes("notification") && { label: "AI 新通知", run: () => setAiQueueOpen(true) }
  ];
  const pinnedCommands = [...documentCommands, pairCommand, closeWindowsCommand].filter(item => item.tool && !quickToolbarHidden(item.tool));
  const openSettingsAt = (section: AppSettingsSection) => { setSettingsSection(section); setSettingsOpen(true); };
  const paletteCommands = (): PaletteCommand[] => [
    { label: "新建文档", icon: "plus", shortcut: shortcutPreferences.newDocument, run: () => void quickCapture() },
    { label: quickPair && viewMode === "flow" ? "退出一图流" : flowCommand, icon: viewMode === "flow" ? "page" : "stack", words: "退出一图流 连成一页 单篇 连续阅读", shortcut: shortcutPreferences.openFlow, run: () => void changeViewMode(viewMode === "flow" ? "single" : "flow") },
    { label: "新建并专注", icon: "quick", words: "快速记录 记一条", run: captureInFocus },
    { label: quickPage ? "退出专注" : "专注", icon: quickPage ? "exitQuick" : "focus", words: "快速记录模式 全屏", shortcut: shortcutPreferences.focusMode, disabled: !activeDocument, run: () => void (quickPage ? leaveFocus() : enterFocus()) },
    { label: sideShown ? "收起侧稿" : "打开侧稿", icon: "panelRight", shortcut: shortcutPreferences.toggleSideDraft, disabled: documentActionsDisabled || !documentLeases.ready, run: toggleSideDrafts },
    { label: editorDisplayPreferences.showSetAside ? "隐藏收进侧稿的段落" : "显示收进侧稿的段落", icon: "panelRight", words: "半透明 隐藏 摘录 正文", run: toggleSetAsideShown },
    ...documentCommands.map(item => item.tool === "organize" ? { ...item, words: "整理 分类 系列 类型 续作" } : item.tool === "transfer" ? { ...item, words: "导出 markdown" } : item),
    { label: "导入…", icon: "import", words: "txt markdown word docx 文件夹", run: openToolbarTransfer },
    { label: "插入文件引用…", icon: "link", words: "附件", disabled: documentActionsDisabled, run: insertReference },
    { label: "在正文中查找", icon: "search", shortcut: "Ctrl+F", disabled: !activeDocument || textCovered, run: () => dispatchEditorSearchRequest("find") },
    { label: "在正文中替换", icon: "search", shortcut: "Ctrl+H", disabled: !activeDocument || textCovered, run: () => dispatchEditorSearchRequest("replace") },
    { label: "生成标题", icon: "sparkle", words: "ai 拟题", shortcut: shortcutPreferences.generateTitle, disabled: documentActionsDisabled, run: requestAiTitle },
    { label: "润色", icon: "sparkle", words: "ai", shortcut: shortcutPreferences.polish, disabled: documentActionsDisabled, run: () => void requestPolish() },
    { label: "整理标签", icon: "sparkle", words: "ai 分类", shortcut: shortcutPreferences.organize, disabled: documentActionsDisabled, run: requestAiOrganization },
    { label: "AI 处理队列", icon: "sparkle", run: () => setAiQueueOpen(true) },
    { label: "给未命名的文档拟题", icon: "sparkle", words: "ai 标题 全库", disabled: !windowLibraryContext?.libraryId || !!libraryTitles.view, run: () => void libraryTitles.start() },
    { label: "采纳拟定标题…", icon: "sparkle", words: "ai 标题", disabled: !adoptableProposalCount, run: openProposedTitleReview },
    pairCommand, ...sideTransferCommands,
    { label: "移入「已解决」", icon: "check", words: "完成", shortcut: shortcutPreferences.completeDocument, disabled: documentActionsDisabled, run: () => { if (activeDocument) void completeDocument(activeDocument.id); } },
    { label: "工具栏上的按钮…", icon: "settings", words: "自定义 显示 隐藏 图标", run: () => { const bar = document.querySelector(".workspace-toolbar")!.getBoundingClientRect(); setToolbarMenu({ x: bar.right - 220, y: bar.bottom + 4 }); } },
    { label: sidebarHidden ? "打开目录" : "收起目录", icon: "sidebar", words: "侧栏", shortcut: shortcutPreferences.toggleSidebar, run: toggleDirectory },
    { label: "回收站", icon: "trash", words: "删除 恢复", run: () => setTrashOpen(true) },
    { label: "窗口", icon: "windows", words: "工作组 最近关闭 布局", disabled: !workspaceWindows.available, run: () => workspaceWindows.setOpened(true) },
    { label: "合并标签", icon: "tag", words: "融合 别名", run: () => void openTagManager() },
    { label: "切换想法库…", icon: "library", shortcut: shortcutPreferences.switchLibrary, run: openLibrarySwitcher },
    closeWindowsCommand,
    ...([["editor", "外观", "主题 字体 字号 图标 颜色 编辑与显示 语言 language"], ["other", "写作与目录", "标签 页签 一图流页签 草稿 导出 其他偏好"], ["shortcuts", "快捷键", "按键"], ["ai", "AI", "模型 提示词 ollama 密钥"],
      ["library", "想法库", "路径 改名"], ["backup", "备份", "数据库 恢复"], ["about", "关于", "帮助 版本 诊断"]] as const).map(([section, label, words]) =>
      ({ label: `设置：${label}`, icon: "settings" as const, words, run: () => openSettingsAt(section) })),
    { label: "记下刚才的问题", icon: "info", words: "诊断 反馈", shortcut: shortcutPreferences.markDiagnosticMoment, run: () => setDiagnosticMarkOpen(true) }
  ];
  const settingsTitle = settingsWarnings.length > 0 ? `设置 · ${settingsWarnings[0].message}` : "设置";
  const libraryTools = <>
    {windowCount > 1 && <button type="button" className="icon-button" data-library-tool="windows" disabled={!workspaceWindows.available}
      aria-haspopup="dialog" aria-expanded={workspaceWindows.opened} aria-label="窗口" title="窗口"
      onClick={() => workspaceWindows.setOpened(true)}><Icon name="windows" size={17} /></button>}
    <button type="button" className="icon-button settings-action" aria-label={settingsWarnings.length > 0 ? "设置，有提示" : "设置"}
      title={settingsTitle} onClick={openSettings}><Icon name="settings" size={17} />
      {settingsWarnings.length > 0 && <span className="warning-dot warning-indicator" aria-hidden="true" />}</button>
  </>;
  const documentNavigation = !quickToolbarHidden("navigation") && <nav data-toolbar-tool="navigation" className="document-navigation" aria-label="文档导航">
    <button type="button" aria-label="返回上一文档" title={`返回（${shortcutPreferences.navigateBack}）`}
      disabled={windowClosing || navigationHistory.current.target(-1, id => documentMap.has(id)) === null}
      onMouseDown={event => event.preventDefault()} onClick={() => void travelDocuments(-1)}>
      <Icon name="chevronLeft" />
    </button>
    <button type="button" aria-label="前进到下一文档" title={`前进（${shortcutPreferences.navigateForward}）`}
      disabled={windowClosing || navigationHistory.current.target(1, id => documentMap.has(id)) === null}
      onMouseDown={event => event.preventDefault()} onClick={() => void travelDocuments(1)}>
      <Icon name="chevronRight" />
    </button>
  </nav>;

  return (
    <SideAiContext.Provider value={{ai, queue:aiQueue, review:job=>void openAiQueueReview(job), report:setWindowActionError,
      flushDocument, refreshDocument:syncChangedDocument,
      openQueue:id=>{ setAiQueueFocusJobId(id ?? null); setAiQueueOpen(true); },
      manage:provider=>{setManageAiInterface({provider});setSettingsSection("ai");setSettingsOpen(true);} }}>
    <DocumentTitleDisplayPreference.Provider value={editorDisplayPreferences.showDraftTitles === true}>
    <div
      className={`app-shell ${sideLayout.className}${leftToggle ? " app-shell--left-toggle" : ""}${rightToggle ? " app-shell--right-toggle" : ""}${quickIdeaMode ? " app-shell--quick" : ""}`}
      data-view={viewMode}
      data-page={trashOpen ? "trash" : undefined}
      data-window-id={windowId ?? "main"}
      data-backdrop={backdropStyle ? backdrop.preferences?.surfaces ? "through" : "" : undefined}
      onFocusCapture={event => {
        const editor = event.target.closest<HTMLElement>(".cm-editor[data-editor-document-id]");
        if (!editor) return;
        const ownerId = editor.closest<HTMLElement>("[data-side-owner-id]")?.dataset.sideOwnerId;
        lastSideEditor.current = ownerId ? {ownerId,editorId:editor.dataset.editorDocumentId!} : null;
      }}
      inert={windowClosing}
      aria-busy={windowClosing}
      style={{
        ...editorDisplayCssVariables(editorDisplayPreferences),
        ...themeCssVariables(themePreferences),
        ...backdropStyle,
        "--sidebar-width": `${sideLayout.leftWidth}px`,
        "--side-draft-width": `${sideLayout.width}px`
      } as CSSProperties}
    >
      {windowLibraryContext && <PrivateVaultPanel
        key={windowLibraryContext.libraryId + ":" + windowLibraryContext.bindingGeneration}
        libraryId={windowLibraryContext.libraryId}
        activeId={activeDocument?.id ?? null}
        prepare={async id => (await settlePrivateEditor(id)) &&
          (await settlePrivateOwnerDrafts({ libraryId: windowLibraryContext.libraryId, documentId: id })) &&
          (await settleLabels()) && (await waitForFileReferenceOperations()) &&
          (titleDrafts.drafts.get(id)?.location === "selection-preview" || await titleDrafts.commit(id)) &&
          (await sidebarNameDrafts.commit("document:" + id)) && (!documentMap.has(id) || await flushDocument(id))}
        visibility={({ documentId: id, hidden }) => {
          if (hidden) {
            hideFromPublicList(id);
            titleDrafts.cancel(id); sidebarNameDrafts.cancel("document:" + id);
            clearVaultImagePreviewUrls(); recentImageImportsRef.current.clear(); setImageAssets([]); void reloadImageAssets();
            setSemanticResult(null); ++semanticSearchRequestRef.current;
            ++relationsRequestRef.current; setDocumentRelations([]); setRelationsTargetId(null);
            if (organizeTargetId === id) setOrganizeTargetId(null); else if (organizeTargetId) void openDocumentRelations(organizeTargetId);
            setPageRelations(current => !current || current.id === id ? null
              : { ...current, list: current.list.filter(relation => relation.relatedDocumentId !== id) });
            if (historyDocumentId === id) {
              ++historyRequestRef.current;
              setHistoryOpen(false); setHistoryDocumentId(null); setRevisions([]); setTitleRevisions([]); setOrganizationRevisions([]);
            }
            setTitleSuggestionOpen(false); setPolishSuggestionOpen(false); setOrganizationSuggestionOpen(false);
            setTitleCandidate(null); setPolishCandidate(null); setOrganizationCandidate(null);
            setQueueReviewJobId(null); setAiQueueOpen(false);
            ++tagManagerRequestRef.current; setManagedTags([]); setTagMergeRevisions([]); setTagManagerOpen(false);
            ++transferVisibility.current;
            setImportReport(null); setDocxImportReport(null); setLibraryExportReport(null);
            setTransferError(null); setLibraryExportError(null); setImportAiQueueNotice(null);
            setSidebarUndoToastVisible(false);
            setSidebarUndoEntries(entries => entries.filter(entry => !JSON.stringify(entry).includes(id)));
            setSidebarRedoEntries(entries => entries.filter(entry => !JSON.stringify(entry).includes(id)));
          }
          void syncFromVault();
        }}
        onError={setWindowActionError}
      />}
      <ImageViewer />
      <FileReferenceDialog />
      <ResourceObjectMenu />
      <EditorBodyMenu key={`${windowLibraryContext?.libraryId}/${windowLibraryContext?.bindingGeneration}`}
        onError={setWindowActionError} documents={documentMap} folders={folders}
        onMove={moveLibraryDocument} reorderBusy={reorderBusy}
        onQuickCapture={() => quickCapture()} excerptShortcut={shortcutPreferences.collectSideExcerpt}
        onPolish={id => requestToolbarTask("polish", id)}
        sidebarHidden={sidebarHidden} onToggleSidebar={toggleDirectory} onLocate={locateInSidebar} />
      {leftToggle && <PanelToggle side="left" labels={{ open: "打开目录", close: "收起目录" }} open={!sidebarHidden} shortcut={shortcutPreferences.toggleSidebar} onToggle={toggleDirectory} />}
      <Sidebar
          pinnedDocumentIds={workspaceWindows.pins}
          onTogglePinnedDocument={id => void workspaceWindows.act({
            action: "setPin", documentId: id, pinned: !workspaceWindows.pins.includes(id)
          })}
          onMovePinnedDocument={(documentId, direction) => void workspaceWindows.act({ action: "movePin", documentId, direction })}
          revealRequest={sidebarRevealRequest}
          showDraftTitles={editorDisplayPreferences.showDraftTitles}
          onFolderDocumentAction={folderDocumentAction}
          libraryName={vaultInfo?.name ?? windowLibraryContext?.libraryName ?? "想法库"}
          flowMode={viewMode === "flow"}
          onCreateDocumentInFolder={folderId => void quickCapture({}, undefined, folderId)}
          hidden={sidebarHidden}
          expansionSession={sidebarExpansionSession}
          expansionReady={!loading && !loadError}
          documents={listedDocuments}
          folders={folders}
          collections={collections}
          aggregateSnapshot={aggregateSnapshot}
          searchScopeName={activeFolderName}
          activeFolderId={activeFolderId}
          activeDocumentId={peekOriginRef.current && aggregatePeek.current ? peekOriginRef.current.documentId : activeDocumentId}
          previewGuideHeld={previewGuideHeld}
          shortcutPreferences={shortcutPreferences}
          multiTabEnabled={editorDisplayPreferences.multiTabEnabled}
          singleClickOpens={editorDisplayPreferences.sidebarSingleClickOpens !== false}
          showAiTitleOrigin={editorDisplayPreferences.showAiTitleOrigin === true}
          onFolderChange={async id => { await changeFolder(id); }}
          footerTools={libraryTools}
          onOpenFlow={viewId => void openFlow(viewId, true)}
          onOpenPalette={() => setPaletteOpen(true)}
          onOpenImport={openToolbarTransfer}
          foldersFirst={organization.foldersFirst}
          onFoldersFirstChange={enabled => void organizeDirectory({ command: "setFoldersFirst", enabled })}
          onFoldersFirstOnce={(space, parentId, items) => void organizeDirectory({ command: "foldersFirstOnce", space, parentId, items })}
          onPreview={previewDocument}
          onNavigateDocument={navigateTreeDocument}
          onNavigateAggregateDocument={navigateAggregateDocument}
          onNavigateTagDocument={navigateTagDocument}
          onPin={pinDocument}
          onOpenInNewWindow={(documentId) => void openCompleteWindow(documentId)}
          onPeek={peekDocument}
          onQuickCapture={() => void quickCapture()}
          trashedCount={trashedDocuments.length}
          onOpenTrash={() => setTrashOpen(open => !open)}
          trashOpen={trashOpen}
          query={searchQuery}
          onQueryChange={changeSearchQuery}
          onSearchInputFocus={clearEditorNavigation}
          searchFields={searchFields}
          onSearchFieldsChange={setSearchFields}
          fuzzySearchEnabled={fuzzySearchEnabled}
          onFuzzySearchChange={ai.settings.embeddingModel || fuzzySearchEnabled ? setFuzzySearchOverride : undefined}
          fuzzySearchHint={fuzzySearchHint}
          onConfigureFuzzySearch={() => { openSemanticSettingsRef.current = true; setSettingsSection("ai"); setSettingsOpen(true); }}
          searchWholeLibrary={searchWholeLibrary}
          onSearchWholeLibraryChange={changeSearchWholeLibrary}
          visibleDocuments={folderDocuments}
          semanticHits={semanticHits}
          searchStatus={semanticSearchStatus}
          searchPending={searchFields === "all" && semanticSearchState === "searching"}
          onCreateFolder={createLibraryFolder}
          onCollectDocument={collectDocumentInNewFolder}
          onCompleteDocument={id => { void completeDocument(id); }}
          onCreateFolderAt={input => runFolderAction({ ...input, action: "create" })}
          onRenameFolder={renameLibraryFolder}
          nameEditing={sidebarNameDrafts}
          colorRevision={folderColorRevision}
          onDeleteFolder={deleteLibraryFolder}
          onCreateAggregateFolder={async (name, parentId) => {
            const created = await createAggregateFolder(name, parentId);
            setSidebarRevealRequest({ id: created.id, kind: "folder", space: "aggregate", requestId: crypto.randomUUID() });
          }}
          onRenameAggregateFolder={async (id, name) => { await renameAggregateFolder(id, name); }}
          onDeleteAggregateFolder={(folderId) =>
            void deleteAggregateFolder(folderId)
          }
          onMergeAggregateFolders={setAggregateMergeId}
          onSetAggregateCapacity={(capacityLimit) =>
            void setAggregateCapacity(capacityLimit)
          }
          onAggregateSortModeChange={(folderId, sortMode) =>
            changeSidebarAggregateSortMode(folderId, sortMode)
          }
          onAssignDocumentToAggregate={(documentId, folderId) => {
            void assignDocumentToAggregate(documentId, folderId).then(receipt => {
              if (receipt?.changed) setSidebarRevealRequest({ id: documentId, kind: "document", space: "aggregate", requestId: crypto.randomUUID() });
            }).catch(error => setSortError(`总集归属失败：${String(error)}`));
          }}
          onAutoAssignDocumentToAggregate={(documentId) =>
            void autoAssignDocumentToAggregate(documentId)
          }
          onImportFolder={openFolderImport}
          onOpenDocumentHistory={(documentId) => void openHistory(documentId)}
          onEditDocumentTitle={openManualTitle}
          onMoveDocument={(documentId, folderId) => void moveLibraryDocument(documentId, folderId)}
          onTrashDocument={(documentId) => void trashOpenDocument(documentId)}
          onOrganizeDocument={organizeDocument}
          onQueueDocuments={openAiQueueForDocuments}
          onExportDocuments={(documentIds) => void exportLibraryDocuments(documentIds)}
          onExportScope={(scope) => void exportLibraryScope(scope)}
          onAddTags={openBatchTagDialog}
          onMoveDocuments={(documentIds, folderId) => void moveLibraryDocuments(documentIds, folderId)}
          onTrashDocuments={(documentIds) => void flushTitleDrafts().then(async settled => { if (settled) await trashLibraryDocuments(documentIds); })}
          onManageTags={() => void openTagManager()}
          canSaveCurrentCollection={canSaveCurrentCollection}
          onSaveCurrentCollection={() => void saveCurrentCollection()}
          onRenameCollection={renameSavedCollection}
          onDeleteCollection={deleteSavedCollection}
          selectionMode={documentSelectionMode}
          selectedDocumentIds={selectedDocumentIds}
          onSelectionModeChange={changeDocumentSelectionMode}
          onToggleDocumentSelection={toggleSelectedDocument}
          onSelectVisibleDocuments={setSelectedDocumentIds}
          onShowSelectedDocuments={() => void showSelectedDocuments()}
          onPairDocuments={ids => void startQuickPair(ids)}
          quickPairRow={quickPair ? { documents: pairDocuments, onDissolve: () => void dissolveQuickPair(),
            onFocus: id => { setViewMode("flow"); setActiveDocumentId(id); setPreviewId(id);
              setFlowNavigation({ documentId: id, requestId: crypto.randomUUID(), focusEditor: true }); } } : undefined}
          documentSortMode={activeSortMode}
          reorderBusy={reorderBusy}
          onFolderSortModeChange={(folderId, sortMode) =>
            void changeSidebarFolderSortMode(folderId, sortMode)
          }
          onMoveTreeItem={(dragged, target) => void moveSidebarTreeItem(dragged, target)}
          onMoveAggregateTreeItem={(dragged, target) =>
            void moveSidebarAggregateTreeItem(dragged, target)
          }
      />
      {!sidebarHidden && (
        <SidebarResizeHandle
          width={sideLayout.leftWidth} minWidth={sideLayout.minLeftWidth} maxWidth={sideLayout.maxLeftWidth}
          onChange={setSidebarWidth}
          onCommit={(width) => setSidebarWidth(persistSidebarWidth(width))}
        />
      )}

      <section className="workspace">
        {syncError && <div className="sync-error-banner" role="alert"><span>跨窗口同步暂停，当前文字仍保留。{syncError}</span><button onClick={() => void retrySync()}>重试同步</button></div>}
        {historyVisible && <DocumentHistory key={historyDocument.id}
          title={displayTitle(historyDocument)} formalTitle={historyDocument.title} body={historyDocument.body}
          kind={historyDocument.kind} seriesName={historyDocument.seriesName} tags={historyDocument.tags} folderId={historyDocument.folderId}
          revisions={revisions} titleRevisions={titleRevisions} organizationRevisions={organizationRevisions}
          loading={historyLoading} error={historyError} onClose={closeHistory}
          onRestore={restoreFromHistory} onRestoreTitle={restoreTitleFromHistory} onRestoreOrganization={restoreOrganizationFromHistory}
          onRestored={setFolderActionNotice} />}
      {trashOpen && (
        <TrashPage
          documents={trashedDocuments}
          imageAssets={imageAssets}
          folderPath={id => documentFolderNames(id, folders).join(" / ") || ROOT_FOLDER_LABEL}
          restoringId={restoringTrashId}
          deletingId={deletingTrashId}
          error={trashActionError}
          notice={trashActionNotice}
          onClose={() => {
            if (!restoringTrashId && !deletingTrashId) {
              setTrashOpen(false);
              setTrashActionError(null);
              setTrashActionNotice(null);
            }
          }}
          onRestore={(documentId) => void restoreFromTrash(documentId)}
          onPermanentlyDelete={(documentId) => void permanentlyDeleteFromTrash(documentId)}
        />
      )}
        {toolbarMenu && <ContextActionMenu label="工具栏上的按钮" heading="工具栏上的按钮" position={toolbarMenu} onClose={() => setToolbarMenu(null)} actions={[
          ...QUICK_TOOLBAR_ITEMS.filter(item => item.id !== "more").map(item => command(item.label, () => toggleToolbarItem(item.id), { checked: !quickHiddenTools.includes(item.id) })),
          command("恢复默认", () => setEditorDisplayPreferences(current => ({ ...current, quickToolbarHidden: DEFAULT_EDITOR_DISPLAY_PREFERENCES.quickToolbarHidden })), { divider: true })
        ]} />}
        <header ref={toolbar.ref} onContextMenu={event => {
          if (event.defaultPrevented || (event.target as Element).closest(".tab, [role=menu]")) return;
          event.preventDefault(); setToolbarMenu({ x: event.clientX, y: event.clientY });
        }} inert={textCovered} className={`workspace-toolbar${quickIdeaMode ? " workspace-toolbar--quick" : ""}${quickIdeaMode && !editorDisplayPreferences.quickIdeaTopDividerVisible ? " workspace-toolbar--no-divider" : ""}`}>
          {documentNavigation}
          {sidebarHidden && !quickIdeaMode && <div className="toolbar-shortcuts">
            <button type="button" className="icon-button" aria-label="新建文档" title={`新建文档（${shortcutPreferences.newDocument}）`}
              onClick={() => void quickCapture()}><Icon name="plus" size={18} /></button>
            <button type="button" className="icon-button" aria-label="搜索" title={`搜索（${shortcutPreferences.commandPalette}）`}
              onClick={() => setPaletteOpen(true)}><Icon name="search" size={17} /></button>
          </div>}
          <div className="toolbar-tabs">
            {!quickPair && <DocumentTabs
              onPinPreview={editorDisplayPreferences.multiTabEnabled ? keepPreviewTab : undefined}
              documentMap={documentMap}
              previewId={previewId}
              pinnedIds={pinnedIds}
              activeId={flowOpen ? null : activeDocumentId}
              hidden={quickIdeaMode || !editorDisplayPreferences.multiTabEnabled && !flowTabs.length}
              temporaryDraftIndicator={temporaryDraftIndicator}
              onActivate={id => void activateTab(id)}
              onClosePinned={editorDisplayPreferences.multiTabEnabled ? closePinnedDocument : undefined}
            >
              {flowTabs.length > 0 && flowTabs.map(place => <FlowTab key={place} active={flowOpen && place === activeFolderId}
                name={flowOpen && place === activeFolderId ? flowName : placeName(place)!}
                onActivate={() => void showFlowTab(place)} onClose={() => void closeFlowTab(place)} />)}
            </DocumentTabs>}
          </div>
          {quickPair && viewMode === "flow" && <button data-toolbar-tool="dissolve" type="button" className="text-action"
            onClick={() => void dissolveQuickPair()}>解散组合</button>}
          {!quickPair && <FlowSwitch flow={flowOpen} hidden={quickToolbarHidden("view")} hint={`${flowHint}（${shortcutPreferences.openFlow}）`}
            onToggle={() => void changeViewMode(flowOpen ? "single" : "flow")} />}
          {pinnedCommands.map(item => <button type="button" className="icon-button" key={item.tool} data-toolbar-tool={item.tool}
            aria-label={item.label} title={item.label} disabled={item.disabled} onClick={item.run}><Icon name={item.icon!} size={18} /></button>)}
          <AiToolbarMenu
            openRequest={quickAiMenuRequest}
            hideTrigger={quickToolbarHidden("ai")}
            overflowed={toolbar.overflow.includes("ai")}
            modelMenu={modelMenus.menu("toolbar")}
            unreadCount={aiQueueUnreadCount}
            pendingCount={aiQueuePendingCount}
            processing={aiQueue.processing || ai.generating || ai.polishing || ai.organizing}
            hasResult={kind => !!latestDocumentTask(aiQueue.jobs, activeDocument?.id ?? "", kind)}
            hasFailure={activeAiWarnings.length > 0}
            onOpenSettings={() => { setSettingsSection("ai"); setSettingsOpen(true); }}
            warningNotices={warningNotices(aiWarnings, { label: "去设置", run: () => { setSettingsSection("ai"); setSettingsOpen(true); } })}
            statusText={ai.statusText}
            titleLabel={ai.generating ? "正在生成标题…" : "生成标题"}
            titleDisabled={
              !canOpenAiTask(activeDocument, latestDocumentTask(aiQueue.jobs, activeDocument?.id ?? "", "title"), titleApplying)
            }
            titleHint={`${shortcutPreferences.generateTitle} · 生成标题或查看已有任务`}
            libraryTitles={{
              label: libraryTitles.view ? "正在给未命名的文档拟题…" : "给未命名的文档拟题",
              disabled: !windowLibraryContext?.libraryId || !!libraryTitles.view,
              hint: libraryTitles.view ? "进度和暂停、停止按钮在编辑区右下角"
                : "用本机模型为所有未命名文档拟定标题，可随时暂停",
              run: () => void libraryTitles.start(),
              review: {
                label: adoptableProposalCount ? `采纳拟定标题…（${adoptableProposalCount}）` : "采纳拟定标题…",
                disabled: !windowLibraryContext?.libraryId || !adoptableProposalCount,
                hint: adoptableProposalCount ? "逐条或批量把拟定标题写为正式标题，可撤销" : "本库目前没有待采纳的拟定标题",
                run: openProposedTitleReview
              }
            }}
            polishLabel={ai.polishing ? "正在润色…" : activePolishCompleted ? "查看润色结果" : "润色"}
            polishDisabled={
              !canOpenAiTask(activeDocument, latestDocumentTask(aiQueue.jobs, activeDocument?.id ?? "", "polish"), polishApplying) && !activePolishCompleted
            }
            polishHint={activePolishCompleted ? "查看保存的润色结果" : `${shortcutPreferences.polish} · 选区优先，无选区时处理全文`}
            organizationLabel={ai.organizing ? "正在整理标签…" : "整理标签"}
            organizationDisabled={
              !canOpenAiTask(activeDocument, latestDocumentTask(aiQueue.jobs, activeDocument?.id ?? "", "organization"), organizationApplying)
            }
            organizationHint={`${shortcutPreferences.organize} · 生成候选，确认后才应用`}
            onGenerateTitle={requestAiTitle}
            onPolish={requestPolish}
            onOrganize={requestAiOrganization}
            onOpenQueue={() => setAiQueueOpen(true)}
          />
          {quickToolbarHidden("ai") && aiQueueUnreadCount > 0 && <button data-toolbar-tool="notification" type="button" className="text-action has-warning"
            onClick={() => setAiQueueOpen(true)}>AI 新通知 {aiQueueUnreadCount}</button>}
          {!quickPair && <button type="button" data-toolbar-tool="mode" className="icon-button" aria-pressed={quickPage} aria-label="专注"
            title={`${quickPage ? "退出专注" : "专注：只留正文"}（${shortcutPreferences.focusMode}）`} disabled={!activeDocument && !quickPage}
            onClick={() => void (quickPage ? leaveFocus() : enterFocus())}><Icon name="focus" size={18} /></button>}
          <WorkspaceMenu hidden={editorDisplayPreferences.quickToolbarHidden ?? []} attention={sidebarHidden && settingsWarnings.length > 0}
            groups={[
              foldedCommands,
              documentCommands,
              [pairCommand, ...sideTransferCommands.slice(1)],
              [!quickToolbarHidden("more") && closeWindowsCommand,
                { label: "窗口…", icon: "windows", disabled: !workspaceWindows.available, run: () => workspaceWindows.setOpened(true) },
                sidebarHidden && { label: "回收站", icon: "trash", run: () => setTrashOpen(true) },
                { label: "全部命令", icon: "command", run: () => setPaletteOpen("commands") },
                { label: "设置", icon: "settings", run: openSettings }]
            ]}
            onTogglePin={toggleToolbarItem} />
        </header>

        <SaveConflictAlert
          count={conflictedSaveStatuses.length}
          documentTitle={firstConflict && displayTitle(firstConflict.document)}
          message={firstConflict?.status.message}
          busy={conflictBusy}
          onReload={() => void resolveFirstBodyConflict("reload")}
          onOverwrite={() => void resolveFirstBodyConflict("overwrite")}
        />

        <SaveFailureAlert
          count={failedSaveStatuses.length}
          message={firstSaveError}
          onRetry={() => void flushAll()}
        />

        {embeddingIndexBusy && (
          <div className="embedding-maintenance-status" role="status" aria-live="polite">
            <strong>索引更新中</strong>
            <span>旧索引与关键词搜索仍可使用</span>
          </div>
        )}

        {embeddingMaintenanceNotice && (
          <div className="asset-warning" role="alert">
            <span>{embeddingMaintenanceNotice}</span>
            <button type="button" onClick={() => { setSettingsSection("ai"); setSettingsOpen(true); }}>详情与重试</button>
            <button type="button" onClick={() => setEmbeddingMaintenanceNotice(null)}>关闭</button>
          </div>
        )}

        {recoveryNotice && <div className="asset-warning" role="status"><span>{recoveryNotice}</span><button type="button" onClick={() => setRecoveryNotice(null)}>知道了</button></div>}
        {windowSession.error && <div className="asset-warning" role="alert">{windowSession.error}</div>}
        <TitleNamingTools documents={documentMap} activeId={activeDocumentId} shortcuts={shortcutPreferences}
          blocked={() => Boolean(windowTransitionRef.current)} showDraftTitles={editorDisplayPreferences.showDraftTitles}
          titles={titleDrafts} onError={setWindowActionError} />
        <LibraryTitleRunPanel run={libraryTitles.view} onPause={libraryTitles.pause}
          onResume={() => void libraryTitles.resume()} onStop={libraryTitles.stop}
          result={libraryTitles.result} showDraftTitles={editorDisplayPreferences.showDraftTitles}
          onShowDraftTitles={() => setShowDraftTitles(true)} onReview={openProposedTitleReview}
          onDismiss={libraryTitles.dismissResult} />
        <OperationNotice notice={folderActionNotice} className="folder-action-notice" />
        {windowActionError && (
          <div className="asset-warning" role="alert">
            <span>{windowActionError}</span>
            <button type="button" onClick={() => setWindowActionError(null)}>关闭</button>
          </div>
        )}

        {[...titleDrafts.drafts].filter(([id, draft]) =>
          id !== activeDocumentId || draft.error
        ).map(([id, draft]) => (
          <div className="title-draft-notice" role="status" key={id}>
            <span>{draft.error ?? `标题尚未提交：${draft.initialTitle}`}</span>
            <button type="button" disabled={draft.saving || !documentMap.has(id)}
              onClick={() => openManualTitle(id)}>继续编辑标题</button>
            <button type="button" disabled={draft.saving}
              onClick={() => titleDrafts.cancel(id)}>取消编辑</button>
          </div>
        ))}

        {sidebarUndoToastVisible && sidebarToastEntry && (
          <TrashUndoToast
            message={sidebarToastAction === "undo"
              ? sidebarToastEntry.kind === "documentMove" && sidebarToastEntry.notice
                ? sidebarToastEntry.notice : `已${sidebarToastEntry.label}`
              : `已撤销：${sidebarToastEntry.label}`}
            busy={sidebarUndoBusy}
            busyMessage={sidebarToastAction === "undo" ? "正在撤销…" : "正在重做…"}
            actionLabel={sidebarToastAction === "undo" ? "撤销" : "重做"}
            shortcut={sidebarToastAction === "undo" ? "Ctrl+Alt+Z" : undefined}
            onUndo={() => void (sidebarToastAction === "undo"
              ? undoLatestSidebarOperation()
              : redoLatestSidebarOperation())}
            onDismiss={() => setSidebarUndoToastVisible(false)}
          />
        )}
        {sideTransferToastVisible && !textCovered && (
          <TrashUndoToast
            message={`全文已移到侧稿《${sideTransferToast.sideName}》，原正文已清空`}
            actionLabel="撤回"
            busy={false}
            onUndo={() => { setSideTransferToast(null); requestSideTransfer(true); }}
            onDismiss={() => setSideTransferToast(null)}
          />
        )}

        {exportNotice && <TrashUndoToast message={exportNotice} busy={false} onDismiss={() => setExportNotice(null)} />}

        {imageAssetError && (
          <div className="asset-warning" role="alert">
            <span>{imageAssetError}</span>
            <button type="button" onClick={() => void reloadImageAssets()}>重新读取</button>
            <button type="button" onClick={() => setImageAssetError(null)}>关闭</button>
          </div>
        )}

        {documentLeases.error && <div className="asset-warning" role="alert"><span>{documentLeases.error}</span><button type="button" disabled={documentLeases.pending} onClick={documentLeases.retry}>重试登记</button></div>}
        <div className="side-draft-workspace" inert={textCovered}><div className="side-draft-primary">
        {viewMode === "single" ? (
          <>
            {activeDocument && documentLeases.ready ? (
              <SingleDocumentView
                onOpenHistory={() => void openHistory(activeDocument.id)}
                onOrganize={() => openDocumentInfo(activeDocument.id)}
                onSaveTags={(tags, base) => saveDocumentTags(activeDocument.id, tags, base)}
                knownTags={knownTags}
                related={pageRelations?.id === activeDocument.id ? pageRelations.list.filter(relation => relation.relatedStatus !== "trashed" && documentMap.has(relation.relatedDocumentId)).map(relation => ({
                  id: relation.id, label: relationDisplayLabel(relation), title: displayTitle(documentMap.get(relation.relatedDocumentId), relation.relatedTitle),
                  open: () => void openRelatedDocument(relation.relatedDocumentId) })) : undefined}
                document={activeDocument}
                saveStatus={saveFeedbackStatus ?? (activeDocumentId ? statuses[activeDocumentId] : undefined)}
                persistent
                quickMode={quickIdeaMode}
                quickTitleVisible={editorDisplayPreferences.quickIdeaTitleVisible}
                temporaryDraftIndicator={temporaryDraftIndicator}
                temporaryDraftPath={temporaryDraftPath}
                folderTrail={documentTrail}
                onOpenFolder={() => void openFlow(activeDocument.folderId)}
                flowNamed={off("view")}
                onLocate={() => locateInSidebar(activeDocument.id)}
                onOpenTag={showTag}
                alwaysShowDocumentPath={editorDisplayPreferences.alwaysShowDocumentPath}
                aiStatusText={singleViewAiStatusText}
                revealRequest={editorRevealRequest}
                imageAssets={imageAssets}
                onImportImage={importEditorImage}
                shortcuts={shortcutPreferences}
                wordCountVisible={editorDisplayPreferences.wordCountVisible !== false}
                highlightMatchingSelection={editorDisplayPreferences.highlightMatchingSelection}
                autoCompletion={editorDisplayPreferences.autoCompletion}
                onFontScaleStep={stepEditorFont}
                onEditTitle={openManualTitle}
                titleEditor={titleDrafts.editorProps(activeDocument.id)}
                onChange={editDocumentBody}
                onViewStateChange={updateWindowViewState}
              />
            ) : activeDocument && !documentLeases.error ? <WindowLoading embedded /> : documentLeases.error ? null : workspaceEmptyState}
          </>
        ) : documentLeases.ready ? (
          <FlowView
            quickPair={Boolean(quickPair)}
            openColumns={[!sidebarHidden && "directory", sideShown && "side"].filter(Boolean).join()}
            saveStatus={saveFeedbackStatus}
            overviewMode={editorDisplayPreferences.flowOverviewMode}
            imagePreviewHeightPercent={customImagePreviewPercent(editorDisplayPreferences)}
            onOverviewModeChange={quickPair ? undefined : flowOverviewMode => setEditorDisplayPreferences(current => ({ ...current, flowOverviewMode }))}
            temporaryDraftIndicator={temporaryDraftIndicator && Boolean(activeDocument?.temporaryDraft)}
            temporaryDraftPath={temporaryDraftPath}
            alwaysShowDocumentPath={editorDisplayPreferences.alwaysShowDocumentPath}
            documents={windowVisibleFlowDocuments}
            titleEditing={titleDrafts}
            onEditTitle={openManualTitle}
            onOpenHistory={id => void openHistory(id)}
            onOrganize={openDocumentInfo}
            onSaveTags={saveDocumentTags}
            knownTags={knownTags}
            onOpenTag={showTag}
            startAtTop={flowFromTopRef.current}
            head={quickPair ? undefined : { name: flowName, sorting: { mode: activeSortMode, manualSelectable: manualSortSelectable, manualAvailable: manualSortingAvailable,
              reordering: reorderModeActive, busy: reorderBusy, onChange: mode => void changeDocumentSortMode(mode), onReorderingChange: active => void changeReorderMode(active) } }}
            onOpenAlone={quickPair ? undefined : id => void leaveFlowTo(id)}
            searchHitDocumentIds={overviewSearchHitDocumentIds}
            viewKey={flowViewKey}
            activeDocumentId={activeDocumentId}
            persistent
            imageAssets={imageAssets}
            onImportImage={importEditorImage}
            shortcuts={shortcutPreferences}
            wordCountVisible={editorDisplayPreferences.wordCountVisible !== false}
                highlightMatchingSelection={editorDisplayPreferences.highlightMatchingSelection}
                autoCompletion={editorDisplayPreferences.autoCompletion}
            onFontScaleStep={stepEditorFont}
            onActivate={activateFromFlow}
            onViewportChange={trackFlowViewport}
            initialFlowAnchor={initialFlowAnchor}
            onFlowAnchorChange={trackFlowAnchor}
            onChange={editDocumentBody}
            onViewStateChange={updateWindowViewState}
            sortMode={activeSortMode}
            manualSortingAvailable={manualSortingAvailable}
            reorderBusy={reorderBusy}
            reorderModeActive={reorderModeActive}
            sortError={sortError}
            onReorder={(draggedId, targetId, placement) =>
              void reorderFlowDocuments(draggedId, targetId, placement)
            }
            emptyState={workspaceEmptyState}
            searchPanel={(
              <FlowSearchPanel
                open={flowSearchOpen}
                activeDocumentId={activeDocumentId}
                replaceExpanded={flowReplaceExpanded}
                documents={windowVisibleFlowDocuments}
                selectedDocumentIds={selectedDocumentIds}
                busy={flowReplaceBusy}
                notice={flowReplaceNotice}
                error={flowReplaceError}
                focusRequest={flowSearchFocusRequest}
                onClose={closeFlowSearch}
                onReplaceExpandedChange={setFlowReplaceExpanded}
                onReveal={revealFlowSearchMatch}
                onHitsChange={setFlowFindHitIds}
                onReplaceAll={replaceFlowSearchMatches}
              />
            )}
            navigationRequest={flowNavigation}
            searchRevealRequest={editorRevealRequest}
            searchReplaceBusy={flowReplaceBusy}
          />
        ) : <div role="status">正在打开编辑区域…</div>}
        </div>
        </div>
      </section>
      {(rightToggle || sideShown) && <PanelToggle side="right" labels={{ open: "打开侧稿", close: "收起侧稿" }} open={sideShown} shortcut={shortcutPreferences.toggleSideDraft}
        // A history or the trash covers the manuscript the column belongs to.
        hidden={textCovered && !sideShown} disabled={textCovered || !sideColumn} onToggle={toggleSideDrafts} />}
      {sideVisible && <SidebarResizeHandle side="right" defaultWidth={DEFAULT_SIDE_DRAFT_WIDTH}
        width={sideLayout.width} minWidth={sideLayout.minWidth} maxWidth={sideLayout.maxWidth}
        onChange={sideLayout.setWidth}/>}
      {sideVisible && <ExcerptHandle shortcut={shortcutPreferences.collectSideExcerpt} />}
      <SideDraftPanel covered={textCovered} open={sideVisible} leaving={sideLayout.leaving} setOpen={setSideDraftsOpen} libraryId={windowLibraryContext?.libraryId}
          onTransferAll={documentActionsDisabled || !activeDocument?.body ? undefined : () => requestSideTransfer(false)}
          initialQuickMode={!!quickIdeaMode} displayPreferences={editorDisplayPreferences}
          onTransferUndoChange={onTransferUndoChange} onTransferred={onSideTransferred}
          owner={documentLeases.ready ? activeDocument : null} ownerTitle={activeDocument ? documentDisplayTitle(activeDocument, editorDisplayPreferences.showDraftTitles) : ""}
          onActivate={activateDocument} flushDocument={flushDocument} applyDocument={applyStoredDocument}
          readBody={readBody} onOwnerChange={editDocumentBody} refreshDocument={syncChangedDocument} onToggleHiddenShown={toggleSetAsideShown}
          onPosition={updateWindowViewState} notice={setFolderActionNotice} imageAssets={imageAssets}
          onImportImage={importEditorImage} onFontScaleStep={stepEditorFont} shortcuts={shortcutPreferences}
          autoCompletion={editorDisplayPreferences.autoCompletion} highlightMatchingSelection={editorDisplayPreferences.highlightMatchingSelection} />
      {ManualAcceptanceTools && manualAcceptance && <Suspense fallback={null}>
        <ManualAcceptanceTools sample={manualAcceptance} openDocument={focusQueuedDocument}
          flush={async () => !folderActionBusy.current && !windowTransitionRef.current && !ai.activeTask &&
            await flushTitleDrafts() && await flushAll()}
          simulateTitle={(id, result) => showProposedTitleResult([id], result)}
          simulateLibraryTitles={sample => libraryTitles.start(sample)} reportError={setWindowActionError} />
      </Suspense>}
      {workspaceWindows.opened && <WorkspaceWindows overview={workspaceWindows.overview}
        showDraftTitles={editorDisplayPreferences.showDraftTitles} busy={workspaceWindows.busy}
        error={workspaceWindows.error} onAction={workspaceWindows.act} onCloseAll={closeToolbarWindows} onClose={() => workspaceWindows.setOpened(false)} />}
      {diagnosticMarkOpen && <DiagnosticMarkDialog onClose={() => setDiagnosticMarkOpen(false)} />}
      {librarySwitchOpen && windowLibraryContext && (
        <LibrarySwitchDialog
          currentContext={windowLibraryContext}
          libraries={librarySwitchLibraries}
          loading={librarySwitchLoading}
          busy={librarySwitchBusy}
          operation={librarySwitchOperation}
          error={librarySwitchError}
          shortcut={shortcutPreferences.switchLibrary}
          creationTarget={libraryCreationTarget}
          creationName={libraryCreationName}
          creationNameError={libraryCreationNameError}
          choosingCreationDirectory={libraryCreationPickerBusy}
          onRefresh={() => void refreshLibrarySwitcher()}
          onChooseDirectory={() => void chooseLibraryDirectory()}
          onRelocate={(library) => { if (library.libraryId) void chooseLibraryDirectory(library.libraryId); }}
          onChooseCreationDirectory={() => void chooseLibraryCreationDirectory()}
          onCreationNameChange={changeLibraryCreationName}
          onConfirmCreation={() => void confirmLibraryCreation()}
          onCancelCreation={clearLibraryCreation}
          onSwitchExistingCreationTarget={(library) => {
            if (!library.libraryId) return;
            void performLibrarySwitch(library.path, library.libraryId);
          }}
          onSwitch={(library) => {
            if (!library.libraryId) return;
            void performLibrarySwitch(library.path, library.libraryId);
          }}
          onClose={() => {
            setLibrarySwitchOpen(false);
            setLibrarySwitchError(null);
            clearLibraryCreation();
          }}
        />
      )}
      {settingsOpen && (
        <AppSettingsDialog
          librarySettingsTransfer={windowLibraryContext && (
            <LibrarySettingsTransfer key={windowLibraryContext.libraryId} libraryId={windowLibraryContext.libraryId}
              targets={folderMoveTargets} onLibraryChange={syncFromVault} />
          )}
          writing={<WritingSettings preferences={editorDisplayPreferences} onChange={setEditorDisplayPreferences} />}
          writingMore={<WritingSettings more preferences={editorDisplayPreferences} onChange={setEditorDisplayPreferences} />}
          backup={<BackupDialog
              notice={warningNotices(appWarnings.filter(warning => warning.section === "backup"))}
              libraryId={windowLibraryContext?.libraryId}
              embedded
              backups={backup.backups}
              loading={backup.loading}
              creating={backup.creating}
              verifyingId={backup.verifyingId}
              warning={null}
              error={null}
              lastDrill={backup.lastDrill}
              libraryExportBusy={libraryExportBusy}
              libraryExportReport={libraryExportReport}
              libraryExportError={libraryExportError}
              onClose={leaveSettingsSection}
              onCreate={() => void createManualBackup()}
              onVerify={(backupId) => void backup.verify(backupId)}
              onOpenDirectory={() => void backup.openDirectory()}
              onExportLibrary={() => void exportLibraryScope({ kind: "library" }, false)}
            />}
          libraryId={windowLibraryContext?.libraryId}
          activeSection={settingsSection}
          editorPreferences={editorDisplayPreferences}
          themePreferences={themePreferences}
          shortcuts={shortcutPreferences}
          aiStatus={activeAiWarnings[0]?.message ?? ai.statusText}
          aiHasError={activeAiWarnings.length > 0}
          backupWarning={visibleWarnings.find(warning => warning.section === "backup")?.message ?? null}
          warningNotices={settingsSection === null && warningNotices(appWarnings)}
          documentCount={listedDocuments.length}
          vaultPath={vaultInfo?.path}
          vaultError={loadError}
          libraryName={windowLibraryContext?.libraryName}
          librarySwitchShortcut={shortcutPreferences.switchLibrary}
          libraryRenameBusy={libraryRenameBusy}
          libraryRenameError={libraryRenameError}
          libraryRenameNotice={libraryRenameNotice}
          multiTabBusy={singleViewPreferenceBusy}
          onSectionChange={setSettingsSection}
          onToggleMultiTab={() => void toggleMultiTabMode()}
          onPreferenceToggle={key => setEditorDisplayPreferences(current => ({ ...current, [key]: !current[key] }))}
          onToggleSidebarSingleClick={() => setEditorDisplayPreferences(current => ({
            ...current, sidebarSingleClickOpens: current.sidebarSingleClickOpens === false
          }))}
          onToggleMarkdownConversion={() => setEditorDisplayPreferences(current => ({ ...current, convertMarkdownExtensions: current.convertMarkdownExtensions === false }))}
          onToggleAlwaysDocumentPath={() => setEditorDisplayPreferences(current => ({
            ...current, alwaysShowDocumentPath: !current.alwaysShowDocumentPath
          }))}
          onToggleTemporaryDraftIndicator={() => setEditorDisplayPreferences(current => ({
            ...current, temporaryDraftIndicator: current.temporaryDraftIndicator === false
          }))}
          onToggleAutoDiscardDrafts={() => setEditorDisplayPreferences((current) => ({
            ...current, autoDiscardClearedDrafts: !current.autoDiscardClearedDrafts
          }))}
          onOpenLibrarySwitcher={() => {
            setSettingsOpen(false);
            setSettingsSection(null);
            openLibrarySwitcher();
          }}
          onCreateLibrary={openLibraryCreatorFromSettings}
          onRenameLibrary={(name) => void renameCurrentLibrary(name)}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsSection(null);
          }}
        >
          {settingsSection === "editor" && (
            <EditorDisplayDialog
              embedded
              preferences={editorDisplayPreferences}
              themePreferences={themePreferences}
              onChange={setEditorDisplayPreferences}
              onThemeChange={setThemePreferences}
              backdrop={backdrop}
              onReassignFolderColors={() => {
                if (!windowLibraryContext) return;
                const colors = new FolderAccentSession(windowLibraryContext.libraryId);
                colors.reassign([...folders, ...(aggregateSnapshot?.folders ?? []).map(folder => ({ ...folder, parentId: folder.parentId ?? "aggregate-colors" }))]);
                setFolderColorRevision(current => current + 1);
              }}
              onClose={leaveSettingsSection}
            />
          )}
          {settingsSection === "shortcuts" && (
            <ShortcutSettingsDialog
              key={settingsVisit}
              libraryId={windowLibraryContext?.libraryId}
              folderMoveTargets={folderMoveTargets}
              folderMoveBindings={folderMoveBindings}
              onSaveFolderMoveBindings={(bindings) => {
                if (!windowLibraryContext) return;
                setFolderMoveBindings(bindings);
                persistFolderMoveShortcutBindings(windowLibraryContext.libraryId, bindings);
              }}
              embedded
              preferences={shortcutPreferences}
              onClose={leaveSettingsSection}
              onSave={(preferences) => {
                persistShortcutPreferences(preferences);
                setShortcutPreferences(preferences);
              }}
            />
          )}
          {settingsSection === "ai" && (
            <AiSettingsDialog
              // What is wrong with a model or a service stands on its own row below.
              notice={warningNotices(aiWarnings.filter(warning => warning.id !== "ai-configuration"))}
              embedded
              onPickModel={modelMenus.menu("settings").open}
              drafting={<SettingsGroup title="拟题">
                {([["autoDraftTitles", "空闲时用本机模型给未命名的文档拟题"], ["showDraftTitles", "未命名的文档显示拟题"], ["showAiTitleOrigin", "标出由 AI 写的标题"]] as const).map(([key, label]) =>
                  <ToggleRow key={key} label={label} checked={!!editorDisplayPreferences[key]}
                    onToggle={() => setEditorDisplayPreferences(current => ({ ...current, [key]: !current[key] }))} />)}
              </SettingsGroup>}
              settings={ai.settings}
              models={ai.models}
              cloudModels={ai.cloudModels}
              cloudCredentials={ai.cloudCredentials}
              cloudCredentialsLoading={ai.cloudCredentialsLoading}
              cloudBusyProvider={ai.cloudBusyProvider}
              cloudErrors={ai.cloudErrors}
              connectionState={ai.connectionState}
              error={null}
              connectionError={ai.connectionError}
              taskProblem={ai.configurationState === "checking" ? undefined : ai.taskConfigurationError}
              embeddingIndexStatus={embeddingIndexStatus}
              embeddingIndexLoading={embeddingIndexLoading}
              embeddingIndexBusy={embeddingIndexBusy}
              embeddingIndexError={embeddingIndexError}
              onBaseUrlChange={ai.changeBaseUrl}
              onGenerationControlsChange={ai.changeGenerationControls}
              onEmbeddingModelChange={ai.changeEmbeddingModel}
              onSemanticSearchEnabledChange={ai.changeSemanticSearchEnabled}
              onPolishStrengthChange={ai.changePolishStrength}
              onTaskInstructionChange={ai.changeTaskInstruction}
              onProtectedTermsChange={ai.changeProtectedTerms}
              onRefresh={() => void ai.refreshModels()}
              onRefreshCloudModels={(provider) => void ai.refreshCloudModels(provider)}
              onSaveCloudCredential={ai.storeCloudCredential}
              onDeleteCloudCredential={ai.removeCloudCredential}
              onRefreshEmbeddingIndex={() => void refreshEmbeddingIndexStatus()}
              onRebuildEmbeddingIndex={() => void rebuildEmbeddingIndex()}
              onDeleteEmbeddingIndex={() => void deleteEmbeddingIndex()}
              onClose={leaveSettingsSection}
            />
          )}
        </AppSettingsDialog>
      )}
      {pairPickerOpen && <QuickPairPicker documents={pairCandidates} folders={folders} showDraftTitles={editorDisplayPreferences.showDraftTitles}
        initialIds={selectedDocumentIds.length === 2 ? selectedDocumentIds : activeDocumentId ? [activeDocumentId] : []}
        busy={windowClosing} onClose={() => setPairPickerOpen(false)} onSubmit={ids => void startQuickPair(ids)} />}
      {proposedTitleReviewOpen && <ProposedTitleReviewDialog documents={documents} folders={folders}
        showDraftTitles={editorDisplayPreferences.showDraftTitles === true} onShowDraftTitles={setShowDraftTitles}
        onAdopt={adoptProposedTitles} onClose={closeProposedTitleReview} />}
      {batchTagDocumentIds.length > 0 && (
        <BatchTagDialog
          documents={batchTagDocumentIds.map((id) => documentMap.get(id)).filter((document): document is NonNullable<typeof document> => Boolean(document))}
          busy={batchTagBusy}
          error={batchTagError}
          onClose={() => {
            if (batchTagBusy) return;
            setBatchTagDocumentIds([]);
            setBatchTagError(null);
          }}
          onConfirm={(tags) => void confirmBatchTags(tags)}
        />
      )}
      {transferOpen && !(settingsOpen && manageAiInterface) && (
        <TransferDialog
          modelMenu={modelMenus.menu("import")}
          destinations={importDestinations}
          destinationId={importFolderId}
          onDestinationChange={setTransferTargetFolderId}
          allowDuplicates={allowDuplicateImports}
          busy={transferBusy || aiQueue.actionBusy}
          error={transferError}
          importReport={importReport}
          docxImportReport={docxImportReport}
          aiImportDocumentCount={importedAiDocumentIds.length}
          aiImportPromptVisible={!importAiPromptDismissed}
          aiQueueBusy={aiQueue.actionBusy}
          aiQueueNotice={importAiQueueNotice}
          aiPreferences={aiBatchPreferences}
          onAllowDuplicatesChange={setAllowDuplicateImports}
          onImportFiles={() => void runImport("files")}
          onImportFolder={() => void runImport("folder")}
          onImportDocx={() => void runDocxImport()}
          onAiPreferencesChange={changeAiBatchPreferences}
          onEnqueueImported={() => void enqueueImportedDocuments()}
          onDeferImported={deferImportedAi}
          onClose={() => {
            if (!transferBusy && !aiQueue.actionBusy) {
              setTransferOpen(false);
              setTransferTargetFolderId(null);
            }
          }}
        />
      )}
      {aiQueueOpen && !(settingsOpen && manageAiInterface) && (
        <AiQueueDialog
          modelMenu={modelMenus.menu("manual")}
          focusJobId={aiQueueFocusJobId}
          onCancelRunning={aiQueue.runnerBusy && ai.activeTask ? () => {
            void aiQueue.cancelRunning(ai.cancelActiveTask).then((cancelled) => {
              if (!cancelled) setWindowActionError("请求未能取消或已经结束，请查看队列当前状态。");
            });
          } : undefined}
          onRegenerate={(job) => void requestToolbarTask(job.kind, job.documentId, true)}
          jobs={aiQueue.jobs}
          paused={aiQueue.paused}
          loading={aiQueue.loading}
          busy={aiQueue.actionBusy}
          processing={aiQueue.processing}
          blockedReason={aiQueueBlockedReason}
          error={enqueueModelError ?? aiQueue.error}
          bulkEligibleCount={aiBulkApplicableJobs.length}
          bulkApplying={aiBulkApplying}
          bulkNotice={aiBulkApplyNotice}
          targetCount={aiQueueTargetIds.length}
          targetLabel={aiQueueTargetLabel}
          preferences={aiBatchPreferences}
          viewOrder={aiQueueViewOrder}
          initialScrollPosition={aiQueueScrollPositionRef.current}
          onScrollPositionChange={(position) => {
            aiQueueScrollPositionRef.current = position;
          }}
          onPreferencesChange={changeAiBatchPreferences}
          onViewOrderChange={changeAiQueueViewOrder}
          onDeleteHistory={(jobIds) => void deleteAiQueueHistory(jobIds)}
          onEnqueue={() => void enqueueCurrentAiSelection()}
          onPausedChange={(paused) => void aiQueue.setPaused(paused).catch(() => undefined)}
          onRetry={(jobId) => void aiQueue.retry(jobId).catch(() => undefined)}
          onSkip={(jobId) => void aiQueue.skip(jobId).catch(() => undefined)}
          onReleaseBatch={(batchId) => void releaseAiBatch(batchId)}
          onBulkApply={() => void applyAiQueueResultsInBulk()}
          onReview={(job) => void openAiQueueReview(job)}
          onRecheck={() => void aiQueue.recheck()}
          onClose={() => { setAiQueueOpen(false); setEnqueueModelError(null); }}
        />
      )}
      {aggregateMergeId && aggregateSnapshot && <AggregateMergeDialog
        folders={aggregateSnapshot.folders} initialId={aggregateMergeId}
        onClose={() => setAggregateMergeId(null)} onMerge={async input => {
          const receipt = await mergeAggregateFolders(input);
          pushSidebarUndo({id:crypto.randomUUID(),kind:"aggregateMerge",label:"合并总集子文件夹",input:receipt.undo});
          setActiveFolderId(current => input.folders.some(folder => aggregateFolderViewId(folder.id) === current)
            ? aggregateFolderViewId(receipt.targetId) : current);
        }} />}
      {tagManagerOpen && (
        <TagManagerDialog
          tags={managedTags}
          revisions={tagMergeRevisions}
          loading={tagManagerLoading}
          busy={tagManagerBusy}
          error={tagManagerError}
          onRename={(tagId, name) => void runTagRename(tagId, name)}
          onAddAlias={(tagId, alias) => void runTagAliasAdd(tagId, alias)}
          onRemoveAlias={(tagId, alias) => void runTagAliasRemove(tagId, alias)}
          onMerge={(sourceTagId, targetTagId) => void runTagMerge(sourceTagId, targetTagId)}
          onUndo={(revisionId) => void runTagMergeUndo(revisionId)}
          onClose={() => {
            if (tagManagerBusy) return;
            setTagManagerOpen(false);
            setTagManagerError(null);
          }}
        />
      )}
      {titleSuggestionOpen && titleTargetId && (
        <TitleSuggestionDialog
          documentTitle={displayTitle(documentMap.get(titleTargetId))}
          providerLabel={AI_PROVIDER_LABELS[titleSuggestionProvider]}
          usesCloud={titleSuggestionProvider !== "ollama"}
          candidate={titleCandidate}
          generating={queueReviewJobId ? false : ai.generating}
          cancelling={Boolean(!queueReviewJobId && ai.activeTask?.kind === "title" && ai.activeTask.cancelling)}
          applying={titleApplying}
          error={titleActionError}
          forceApplyAvailable={Boolean(queueReviewJobId && titleForceApplyAvailable)}
          onRetry={() => void (queueReviewJobId
            ? regenerateQueueReview("title", titleTargetId)
            : runTitleGeneration(titleTargetId))}
          onCancel={() => void ai.cancelActiveTask()}
          onApply={() => void confirmAiTitle()}
          onForceApply={() => void confirmAiTitle(true)}
          onReject={() => {
            if (titleApplying) return;
            void (async () => {
              if (queueReviewJobId && !(await rejectQueueReview("title"))) return;
              dismissAiReview("title");
            })();
          }}
          onClose={() => dismissAiReview("title")}
        />
      )}
      <AskHost />
      {paletteOpen && <CommandPalette documents={listedDocuments} folders={folders} commands={paletteCommands()}
        openId={viewMode === "single" ? activeDocumentId : null}
        recentIds={navigationHistory.current.entries.map(entry => entry.documentId).filter(id => id !== activeDocumentId).reverse()}
        showDraftTitles={editorDisplayPreferences.showDraftTitles}
        onOpenDocument={(id, match) => void previewDocument(id, match)}
        onOpenFolder={id => void openFlow(id, true)}
        onSearchLibrary={query => {
          setSidebarHidden(false); changeSearchWholeLibrary(true); changeSearchQuery(query);
          window.dispatchEvent(new Event("thoughtrail:focus-search"));
        }}
        commandsFirst={paletteOpen === "commands"}
        onClose={() => setPaletteOpen(false)} />}
      {organizeTargetId && documentMap.has(organizeTargetId) && (
        <DocumentInfoPanel
          key={organizeTargetId}
          document={documentMap.get(organizeTargetId)!}
          documents={documents}
          anchor={infoAnchor}
          folderName={id => folders.find(folder => folder.id === id)?.name}
          showTitle={organizeTargetId !== activeDocumentId}
          showTags={organizeTargetId !== activeDocumentId || quickPage}
          lockable={tasksWithModel.length > 0}
          saving={organizeSaving}
          error={organizeError}
          relations={documentRelations}
          relationsLoading={relationsLoading}
          relationsBusy={relationsBusy}
          relationsError={relationsError}
          onSave={saveManualOrganization}
          onCreateRelation={addDocumentRelation}
          onRemoveRelation={removeExistingDocumentRelation}
          onOpenDocument={documentId => { setOrganizeTargetId(null); void openRelatedDocument(documentId); }}
          onOpenTrash={() => { setOrganizeTargetId(null); openRelatedDocumentInTrash(); }}
          onClose={closeDocumentInfo}
        />
      )}
      {organizationSuggestionOpen && organizationTargetId && documentMap.has(organizationTargetId) && (
        <OrganizationSuggestionDialog
          document={documentMap.get(organizationTargetId)!}
          providerLabel={AI_PROVIDER_LABELS[organizationSuggestionProvider]}
          usesCloud={organizationSuggestionProvider !== "ollama"}
          candidate={organizationCandidate}
          generating={organizationGenerating}
          cancelling={Boolean(!queueReviewJobId && ai.activeTask?.kind === "organization" && ai.activeTask.cancelling)}
          applying={organizationApplying}
          error={organizationActionError}
          applicationBlocked={Boolean(
            organizationCandidate &&
            organizationPreparation &&
            !organizationPreparationMatchesDocument(
              organizationPreparation,
              documentMap.get(organizationTargetId)
            )
          )}
          forceApplyAvailable={Boolean(queueReviewJobId && (
            organizationForceApplyAvailable || (
              organizationCandidate &&
              organizationPreparation &&
              !organizationPreparationMatchesDocument(
                organizationPreparation,
                documentMap.get(organizationTargetId)
              )
            )
          ))}
          onRetry={() => void (queueReviewJobId
            ? regenerateQueueReview("organization", organizationTargetId)
            : runOrganizationGeneration(organizationTargetId))}
          onCancel={() => undefined}
          onApply={(tags) => void confirmAiOrganization(false, tags)}
          onForceApply={(tags) => void confirmAiOrganization(true, tags)}
          onReject={() => {
            if (organizationApplying) return;
            void (async () => {
              if (queueReviewJobId && !(await rejectQueueReview("organization"))) return;
              dismissAiReview("organization");
            })();
          }}
          onClose={() => dismissAiReview("organization")}
        />
      )}
      {modelMenus.picker}
      {polishSuggestionOpen && polishTargetId && (
        <PolishSuggestionDialog
          documentTitle={displayTitle(documentMap.get(polishTargetId))}
          providerLabel={AI_PROVIDER_LABELS[polishSuggestionProvider]}
          usesCloud={polishSuggestionProvider !== "ollama"}
          candidate={polishCandidate}
          generating={queueReviewJobId ? false : ai.polishing}
          cancelling={Boolean(!queueReviewJobId && ai.activeTask?.kind === "polish" && ai.activeTask.cancelling)}
          applying={polishApplying}
          error={polishActionError}
          applicationBlocked={Boolean(
            polishCandidate &&
            documentMap.get(polishTargetId) &&
            (polishCandidate.status === "applied"
              ? polishCandidate.appliedBody !== documentMap.get(polishTargetId)?.body
              : polishCandidate.originalBody !== documentMap.get(polishTargetId)?.body)
          )}
          sourceNotice={
            polishCandidate && (
              polishCandidate.provider !== ai.settings.polishProvider ||
              polishCandidate.model !== ai.settings.polishModel
            )
              ? `这份建议由 ${AI_PROVIDER_LABELS[polishCandidate.provider]} / ${polishCandidate.model} 生成；当前是 ${AI_PROVIDER_LABELS[ai.settings.polishProvider]} / ${ai.settings.polishModel}。不会自动重新润色。`
              : null
          }
          onRetry={() => void (queueReviewJobId
            ? regenerateQueueReview("polish", polishTargetId)
            : runPolishGeneration(polishTargetId))}
          onCancel={() => void ai.cancelActiveTask()}
          onDiscard={() => void discardCurrentPolish()}
          onAcknowledgeNoChanges={() => void acknowledgeCurrentPolish()}
          onApply={(replacementText) => void confirmPolish(replacementText)}
          onClose={() => dismissAiReview("polish")}
        />
      )}
      {queueReviewJob && sideReviewTarget && sideReviewTarget.libraryId === windowLibraryContext?.libraryId &&
        <SideAiReview key={queueReviewJob.id} job={queueReviewJob} close={()=>{setQueueReviewJobId(null);setAiQueueOpen(true);}}/>}
    </div>
    </DocumentTitleDisplayPreference.Provider>
    </SideAiContext.Provider>
  );
}
import { receiveLaunchRequests } from "./services/launchRequests";
import { ImageViewer } from "./components/ImageViewer";
