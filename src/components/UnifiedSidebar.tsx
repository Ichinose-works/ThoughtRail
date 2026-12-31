import { Fragment, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ask, askText, tell } from "./AskDialog";
import { branch, command, ContextActionMenu, type MenuEntries } from "./ContextActionMenu";
import { folderMoveMenu } from "./folderMoveMenu";
import { canProposeTitle } from "../utils/proposedTitleEligibility";
import { documentFolderNames, documentFolderPath } from "../utils/documentCreation";
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual";
import { useSidebarExpansion } from "../hooks/useSidebarExpansion";
import { useSidebarTreePresence } from "../hooks/useSidebarTreePresence";
import { SidebarCollapse } from "./SidebarCollapse";
import { documentsByDay, openingWords } from "../utils/recentDays";
import { visibleBody } from "../services/passages";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { HighlightedSnippet, SearchOccurrences, SearchSnippet } from "./SearchOccurrences";
import { displayedProposal, documentDisplayTitle } from "../utils/documentDisplayTitle";
import { PairSidebarRow } from "./QuickDocumentPair";
import { InlineTitleEditor } from "./InlineTitleEditor";
import type { FolderActionInput } from "../services/folderActions";
import type { TitleDraftController } from "../hooks/useTitleDrafts";
import { FolderAccentSession } from "../utils/folderAccents";
import type { SidebarExpansionSession } from "../utils/sidebarExpansionPreferences";
import { documentIdsForDrag } from "../utils/documentMoves";
import {
  treeReorderParentToken,
  usePointerTreeReorder
} from "../hooks/usePointerTreeReorder";
import type {
  PointerTreeDropTarget,
  TreeReorderItem
} from "../hooks/usePointerTreeReorder";
import type {
  AggregateSnapshot,
  DocumentSortMode,
  MarkdownExportScope,
  LibraryTreeItemRef,
  SavedCollection,
  SemanticSearchHit,
  ThoughtDocument,
  ThoughtFolder
} from "../types";
import {
  AGGREGATE_ROOT_VIEW_ID,
  aggregateDocumentsForView,
  aggregateFolderIdFromViewId,
  aggregateFolderViewId,
  buildAggregateFolderTree,
  flattenAggregateFolderTree,
  orderedAggregateParentItems
} from "../utils/aggregate";
import type { AggregateFolderBranch } from "../utils/aggregate";
import {
  filterDocumentsForView,
  documentSearchOccurrences,
  RECENT_FOLDER_ID,
  ROOT_FOLDER_ID,
  ROOT_FOLDER_LABEL,
  tagNameFromViewId,
  tagViewId
} from "../utils/library";
import type { DocumentSearchMatch, DocumentSearchFields } from "../utils/library";
import {
  buildSidebarFolderTree,
  recursiveSidebarDocumentCounts,
  orderedSidebarParentItems,
  sidebarNavigationDocumentBudget,
  sidebarFolderAncestry,
  shouldSummarizeSidebarDocuments,
  sliceSidebarDocuments
} from "../utils/sidebarTree";
import type { SidebarFolderBranch } from "../utils/sidebarTree";
import { sortDocuments, type DropPlacement } from "../utils/sorting";
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  type ShortcutPreferences
} from "../utils/shortcutPreferences";
import { Icon } from "./Icon";
import { shownTitle } from "../utils/documentDisplayTitle";


export interface SidebarRevealRequest {
  id: string; kind: "folder" | "document" | "tag"; space: "library" | "aggregate"; requestId: string; collapseOthers?: boolean;
}
export interface SidebarProps {
  quickPairRow?: { documents: ThoughtDocument[]; onFocus: (id: string) => void; onDissolve: () => void };
  showDraftTitles?: boolean;
  onFolderDocumentAction?: (id: string, action: "empty" | "number" | "date" | "propose", singleId?: string) => void;
  onPairDocuments?: (ids: string[]) => void;
  pinnedDocumentIds?: readonly string[];
  onMovePinnedDocument?: (documentId: string, direction: "up" | "down") => unknown;
  onTogglePinnedDocument?: (id: string) => void;
  /** Library and window tools that stay in place under the tree. */
  footerTools?: React.ReactNode;
  colorRevision?: number;
  nameEditing?: TitleDraftController;
  revealRequest?: SidebarRevealRequest | null;
  libraryName?: string;
  flowMode?: boolean;
  /** Reads a folder, tag or collection as one page. */
  onOpenFlow?: (viewId: string) => unknown;
  onOpenPalette?: () => void;
  onCreateDocumentInFolder?: (folderId: string) => void;
  hidden?: boolean;
  expansionSession?: SidebarExpansionSession;
  expansionReady?: boolean;
  documents: ThoughtDocument[];
  folders: ThoughtFolder[];
  aggregateSnapshot?: AggregateSnapshot | null;
  /** Retained in the public contract; saved collection data is only hidden from this UI. */
  collections?: SavedCollection[];
  searchScopeName?: string;
  activeFolderId: string;
  foldersFirst?: boolean;
  onFoldersFirstChange?: (enabled: boolean) => void;
  onFoldersFirstOnce?: (space: "library" | "aggregate", parentId: string | null, items: LibraryTreeItemRef[]) => void;
  activeDocumentId: string | null;
  previewGuideHeld: boolean;
  shortcutPreferences?: ShortcutPreferences;
  multiTabEnabled?: boolean;
  singleClickOpens?: boolean;
  showAiTitleOrigin?: boolean;
  onFolderChange: (folderId: string) => Promise<void> | void;
  onPreview: (documentId: string, searchMatch?: DocumentSearchMatch) => Promise<void> | void;
  onNavigateDocument?: (
    folderId: string,
    documentId: string,
    searchMatch?: DocumentSearchMatch
  ) => Promise<void> | void;
  onNavigateAggregateDocument?: (
    viewId: string,
    documentId: string,
    searchMatch?: DocumentSearchMatch
  ) => Promise<void> | void;
  onNavigateTagDocument?: (
    viewId: string,
    documentId: string,
    searchMatch?: DocumentSearchMatch
  ) => Promise<void> | void;
  onPin: (documentId: string) => void;
  onOpenInNewWindow?: (documentId: string) => void;
  onPeek: (documentId: string, fromAggregate?: boolean) => void;
  onQuickCapture?: () => void;
  trashedCount?: number;
  onOpenTrash?: () => void;
  trashOpen?: boolean;
  query?: string;
  onQueryChange?: (query: string) => void;
  onSearchInputFocus?: () => void;
  searchFields?: DocumentSearchFields;
  onSearchFieldsChange?: (fields: DocumentSearchFields) => void;
  fuzzySearchEnabled?: boolean;
  fuzzySearchHint?: string;
  onFuzzySearchChange?: (enabled: boolean) => void;
  onConfigureFuzzySearch?: () => void;
  searchWholeLibrary?: boolean;
  onSearchWholeLibraryChange?: (enabled: boolean) => void;
  onCreateFolder?: (name: string, parentId: string | null) => Promise<void> | void;
  onCollectDocument?: (documentId: string, name: string) => Promise<void> | void;
  onCompleteDocument?: (documentId: string) => void;
  onCreateFolderAt?: (input: Omit<FolderActionInput, "action">) => Promise<void> | void;
  onRenameFolder?: (folderId: string, name: string) => Promise<void> | void;
  onDeleteFolder?: (folderId: string) => Promise<void> | void;
  onCreateAggregateFolder?: (
    name: string | null,
    parentId: string | null
  ) => Promise<void> | void;
  onRenameAggregateFolder?: (folderId: string, name: string) => Promise<void> | void;
  onDeleteAggregateFolder?: (folderId: string) => Promise<void> | void;
  onMergeAggregateFolders?: (folderId: string) => void;
  onSetAggregateCapacity?: (capacityLimit: number) => Promise<void> | void;
  onAggregateSortModeChange?: (
    folderId: string | null,
    sortMode: DocumentSortMode
  ) => Promise<void> | void;
  onAssignDocumentToAggregate?: (documentId: string, folderId: string) => Promise<void> | void;
  onAutoAssignDocumentToAggregate?: (documentId: string) => Promise<void> | void;
  onImportFolder?: (folderId: string) => void;
  onOpenImport?: () => void;
  onOpenDocumentHistory?: (documentId: string) => void;
  onEditDocumentTitle?: (documentId: string) => void;
  onMoveDocument?: (documentId: string, folderId: string) => void;
  onTrashDocument?: (documentId: string) => void;
  onOrganizeDocument?: (documentId: string) => void;
  onQueueDocuments?: (documentIds: string[]) => void;
  onExportDocuments?: (documentIds: string[]) => void;
  onExportScope?: (scope: MarkdownExportScope) => void;
  onAddTags?: (documentIds: string[]) => void;
  onMoveDocuments?: (documentIds: string[], folderId: string) => void;
  onTrashDocuments?: (documentIds: string[]) => void;
  onManageTags?: () => void;
  canSaveCurrentCollection?: boolean;
  onSaveCurrentCollection?: () => void;
  onRenameCollection?: (collectionId: string, name: string) => Promise<void> | void;
  onDeleteCollection?: (collectionId: string) => Promise<void> | void;
  selectionMode?: boolean;
  selectedDocumentIds?: string[];
  onSelectionModeChange?: (active: boolean) => void;
  onToggleDocumentSelection?: (documentId: string) => void;
  onSelectVisibleDocuments?: (documentIds: string[]) => void;
  onShowSelectedDocuments?: () => void;
  documentSortMode?: DocumentSortMode;
  reorderBusy?: boolean;
  onFolderSortModeChange?: (folderId: string, sortMode: DocumentSortMode) => void;
  /** Compatibility callback for the formerly separate active-document list. */
  onReorder?: (
    draggedDocumentId: string,
    targetDocumentId: string,
    placement: DropPlacement
  ) => void;
  onReorderDocumentInFolder?: (
    folderId: string,
    draggedDocumentId: string,
    targetDocumentId: string,
    placement: DropPlacement
  ) => void;
  onReorderFolder?: (
    parentId: string | null,
    draggedFolderId: string,
    targetFolderId: string,
    placement: DropPlacement
  ) => void;
  onMoveTreeItem?: (
    dragged: TreeReorderItem,
    target: PointerTreeDropTarget
  ) => void;
  onMoveAggregateTreeItem?: (
    dragged: TreeReorderItem,
    target: PointerTreeDropTarget
  ) => void;
  visibleDocuments?: ThoughtDocument[];
  semanticHits?: SemanticSearchHit[];
  searchStatus?: string | null;
  searchPending?: boolean;
}

type ContextMenuTarget =
  | {
      kind: "document";
      rowKey: string;
      documentId: string;
      documentIds: string[];
      container: SidebarDocumentContainer | null;
      x: number;
      y: number;
    }
  | { kind: "folder"; folderId: string; x: number; y: number }
  | { kind: "aggregate-root"; x: number; y: number }
  | { kind: "aggregate-folder"; folderId: string; x: number; y: number }
  | { kind: "tag"; tagName: string; x: number; y: number }
  | { kind: "region"; region: SidebarRegion; x: number; y: number; creation?: Omit<FolderActionInput, "action"> };

/** What the directory lists; one at a time, so a long library never pushes the others out of reach. */
const SIDEBAR_SECTIONS = [["library", "目录"], ["recent", "最近"], ["tags", "标签"]] as const;
type SidebarSection = typeof SIDEBAR_SECTIONS[number][0];
const SECTION_KEY = "thoughtrail.sidebar-section";

export type SidebarRegion = "all" | "recent" | "library" | "aggregate" | "tags";

export const SIDEBAR_REGION_COLLAPSE_LABELS: Readonly<Record<SidebarRegion, string>> = {
  all: "折叠侧栏全部列表",
  recent: "折叠最近修改列表",
  library: "折叠所有文件夹",
  aggregate: "折叠总集及全部子文件夹",
  tags: "折叠所有标签"
};

interface SidebarPointerTarget {
  closest: (selector: string) => unknown;
}

export function shouldFocusSidebarFromPointer(
  button: number,
  target: SidebarPointerTarget | null
): boolean {
  if (button !== 0 || !target) return false;
  return !target.closest(
    "button, input, textarea, select, a, [contenteditable='true'], [role='menuitem']"
  );
}

export type SidebarDocumentContainer =
  | { kind: "folder"; folderId: string }
  | { kind: "aggregate-folder"; folderId: string }
  | { kind: "tag"; viewId: string };

export type SidebarTreeNode =
  | { kind: "folder"; key: string; branch: SidebarFolderBranch; canReorder: boolean }
  | {
      kind: "document";
      key: string;
      document: ThoughtDocument;
      depth: number;
      canReorder: boolean;
    }
  | {
      kind: "document-toggle";
      key: string;
      folderId: string;
      depth: number;
      expanded: boolean;
      totalCount: number;
    }
  | { kind: "folder-draft"; key: string; depth: number };

/** A folder being named, on the row where it will appear. */
interface FolderDraft {
  parentId: string | null;
  near?: { id: string; after: boolean };
  create: (name: string) => unknown;
}

/** Puts the row being named first under its parent, or beside the row it was asked for. */
export function placeFolderDraft(nodes: SidebarTreeNode[], draft: Pick<FolderDraft, "parentId" | "near">) {
  const idOf = (node: SidebarTreeNode) => node.kind === "folder" ? node.branch.folder.id : node.kind === "document" ? node.document.id : null;
  const depthOf = (node: SidebarTreeNode) => node.kind === "folder" ? node.branch.depth : node.depth;
  const parent = draft.parentId ? nodes.findIndex(node => node.kind === "folder" && idOf(node) === draft.parentId) : -1;
  const depth = parent < 0 ? 0 : depthOf(nodes[parent]) + 1;
  // At the root that is after 未整理, which always stays first.
  let at = parent < 0 ? nodes.findIndex((node, index) => index > 0 && depthOf(node) === 0) : parent + 1;
  const near = draft.near ? nodes.findIndex((node, index) => index > parent && idOf(node) === draft.near!.id) : -1;
  if (near >= 0) {
    at = near;
    // Below a folder means below everything it shows.
    if (draft.near!.after) for (at++; at < nodes.length && depthOf(nodes[at]) > depth;) at++;
  }
  nodes.splice(at < 0 ? nodes.length : at, 0, { kind: "folder-draft", key: "folder-draft", depth });
}

export const SIDEBAR_FOLDER_SORT_OPTIONS: ReadonlyArray<{
  value: DocumentSortMode;
  label: string;
}> = [
  { value: "manual", label: "手动顺序" },
  { value: "updated", label: "修改时间" },
  { value: "created", label: "创建时间" },
  { value: "title", label: "标题" }
];

export function isFixedUnorganizedFolder(folderId: string): boolean {
  return folderId === ROOT_FOLDER_ID;
}

export function documentOpenHint(
  selectionMode: boolean,
  independentWindowAvailable: boolean,
  multiTabEnabled: boolean,
  singleClickOpens = true
): string {
  if (!singleClickOpens) return multiTabEnabled
    ? "Ctrl+单击增减选择，双击打开文档" : "Ctrl+单击增减选择，双击按当前窗口规则打开";
  if (selectionMode) return "单击打开，Ctrl+单击增减选择";
  if (multiTabEnabled) return "单击临时预览，双击固定";
  if (independentWindowAvailable) return "单击临时预览，双击在完整新窗口打开";
  return "单击或双击均在当前单页打开";
}

export function sidebarDocumentClickIntent(
  selectionMode: boolean,
  modifierHeld: boolean,
  singleClickOpens = true
): "none" | "toggle-selection" | "open" | "open-and-clear-selection" {
  if (modifierHeld) return "toggle-selection";
  if (!singleClickOpens) return "none";
  return selectionMode ? "open-and-clear-selection" : "open";
}

export function documentContextIds(
  selectionMode: boolean,
  selectedDocumentIds: readonly string[],
  clickedDocumentId: string
): string[] {
  if (!selectionMode) return [clickedDocumentId];
  return selectedDocumentIds.includes(clickedDocumentId) && selectedDocumentIds.length > 0
    ? [...selectedDocumentIds]
    : [clickedDocumentId];
}

export function eligibleDocumentContextIds(
  documentIds: readonly string[],
  documentById: ReadonlyMap<string, Pick<ThoughtDocument, "isDraft">>
): string[] {
  return documentIds.filter((id) => {
    const document = documentById.get(id);
    return document !== undefined && !document.isDraft;
  });
}

export function sidebarDocumentNavigation(
  activeFolderId: string,
  documentFolderId: string,
  preserveView: boolean
): "preview" | "navigate" {
  return !preserveView && activeFolderId !== documentFolderId ? "navigate" : "preview";
}

export function shouldClearSidebarSearch(
  key: string,
  query: string,
  isComposing = false
): boolean {
  return key === "Escape" && query.length > 0 && !isComposing;
}

export function updateExpandedSidebarGroups(
  current: ReadonlySet<string>,
  groupId: string,
  mode: "toggle" | "expand"
): Set<string> {
  const next = new Set(current);
  if (mode === "expand") next.add(groupId);
  else if (next.has(groupId)) next.delete(groupId);
  else next.add(groupId);
  return next;
}

const PINNED_LIST_ID = "__pinned__";
/** Enough to find last week's draft; anything older is found by name. */
const RECENT_LIMIT = 40;
const rowIndent = (row: HTMLElement) => parseFloat(getComputedStyle(row.closest("[style*='--tree-indent']") ?? row).getPropertyValue("--tree-indent")) || 0;
const walkableRows = (body: HTMLElement, results: HTMLElement[] | null) => results
  ?? [...body.querySelectorAll<HTMLElement>(".folder-row, .document-row__main, .sidebar-tree__expand-documents")].filter(row => !row.closest("[hidden], [inert]"));

export function sidebarDocumentContainer(
  documentFolderId: string,
  preserveView: boolean,
  preservedViewId: string | null
): SidebarDocumentContainer | null {
  if (!preserveView) return { kind: "folder", folderId: documentFolderId };
  if (!preservedViewId) return null;
  const aggregateFolderId = aggregateFolderIdFromViewId(preservedViewId);
  if (aggregateFolderId) return { kind: "aggregate-folder", folderId: aggregateFolderId };
  if (tagNameFromViewId(preservedViewId)) return { kind: "tag", viewId: preservedViewId };
  return null;
}

export function sidebarDocumentContainerExpanded(
  container: SidebarDocumentContainer,
  expandedFolderIds: ReadonlySet<string>,
  expandedAggregateFolderIds: ReadonlySet<string>,
  expandedTagViewIds: ReadonlySet<string>
): boolean {
  if (container.kind === "folder") return expandedFolderIds.has(container.folderId);
  if (container.kind === "aggregate-folder") {
    return expandedAggregateFolderIds.has(container.folderId);
  }
  return expandedTagViewIds.has(container.viewId);
}

export function sidebarAutoExpandedAncestorIds(
  ancestry: readonly string[],
  activeContainerId: string
): string[] {
  return ancestry.filter((id) => id !== activeContainerId);
}

export function FolderDraftRow({ depth, onSubmit, onCancel }: { depth: number; onSubmit: (name: string) => void; onCancel: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const settled = useRef(false);
  const settle = (action: () => void) => { if (!settled.current) { settled.current = true; action(); } };
  useEffect(() => {
    // The menu that led here may still be handing the focus back.
    const frame = requestAnimationFrame(() => {
      input.current?.scrollIntoView?.({ block: "nearest" });
      input.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return <div className="folder-draft" style={{ paddingLeft: `${depth * 14}px` }}>
    <span className="folder-row__rail" />
    <input ref={input} placeholder="文件夹名称" aria-label="新文件夹名称" maxLength={80}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Enter") { event.preventDefault(); const name = event.currentTarget.value; settle(() => onSubmit(name)); }
        else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); settle(onCancel); }
      }}
      onBlur={event => { if (document.hasFocus()) { const name = event.currentTarget.value; settle(() => onSubmit(name)); } }} />
  </div>;
}

export function Sidebar({
  quickPairRow,
  footerTools, onOpenImport, showDraftTitles, onFolderDocumentAction, onPairDocuments, pinnedDocumentIds, onTogglePinnedDocument, onMovePinnedDocument,
  foldersFirst = false, onFoldersFirstChange, onFoldersFirstOnce,
  revealRequest: externalRevealRequest,
  libraryName = "想法库",
  flowMode = false,
  onOpenFlow,
  onOpenPalette,
  onCreateDocumentInFolder,
  hidden = false,
  expansionSession,
  expansionReady = true,
  documents,
  folders,
  aggregateSnapshot = null,
  searchScopeName = "当前范围",
  activeFolderId,
  activeDocumentId,
  previewGuideHeld,
  shortcutPreferences = DEFAULT_SHORTCUT_PREFERENCES,
  multiTabEnabled = true,
  singleClickOpens = true,
  showAiTitleOrigin = false,
  onFolderChange,
  onPreview,
  onNavigateDocument,
  onNavigateAggregateDocument,
  onNavigateTagDocument,
  onPin,
  onOpenInNewWindow,
  onPeek,
  onQuickCapture,
  onOpenTrash,
  trashOpen,
  query: controlledQuery,
  onQueryChange,
  onSearchInputFocus,
  nameEditing,
  colorRevision = 0,
  searchFields = "all",
  onSearchFieldsChange,
  fuzzySearchEnabled = false,
  fuzzySearchHint,
  onFuzzySearchChange,
  onConfigureFuzzySearch,
  searchWholeLibrary = false,
  onSearchWholeLibraryChange,
  onCreateFolder,
  onCollectDocument,
  onCreateFolderAt,
  onRenameFolder,
  onDeleteFolder,
  onCreateAggregateFolder,
  onRenameAggregateFolder,
  onDeleteAggregateFolder,
  onMergeAggregateFolders,
  onSetAggregateCapacity,
  onAggregateSortModeChange,
  onAssignDocumentToAggregate,
  onAutoAssignDocumentToAggregate,
  onImportFolder,
  onOpenDocumentHistory,
  onEditDocumentTitle,
  onMoveDocument,
  onTrashDocument,
  onOrganizeDocument,
  onQueueDocuments,
  onExportDocuments,
  onExportScope,
  onAddTags,
  onMoveDocuments,
  onTrashDocuments,
  onManageTags,
  selectionMode = false,
  selectedDocumentIds = [],
  onSelectionModeChange,
  onToggleDocumentSelection,
  onSelectVisibleDocuments,
  onShowSelectedDocuments,
  documentSortMode = "manual",
  reorderBusy = false,
  onFolderSortModeChange,
  onReorder,
  onReorderDocumentInFolder,
  onReorderFolder,
  onMoveTreeItem,
  onMoveAggregateTreeItem,
  visibleDocuments,
  semanticHits = [],
  searchStatus = null,
  searchPending = false
}: SidebarProps) {
  const [localQuery, setLocalQuery] = useState("");
  const [nameEditorLocation, setNameEditorLocation] = useState<string | null>(() => {
    const restored = [...nameEditing?.drafts ?? []].find(([, draft]) => draft.inline);
    return restored ? restored[1].location ?? restored[0].replace(/^document:/, "") : null;
  });
  const [searchExpanded, setSearchExpanded] = useState(Boolean(controlledQuery));
  const [folderDraft, setFolderDraft] = useState<FolderDraft | null>(null);
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null);
  const [localReveal, setLocalReveal] = useState<SidebarRevealRequest | null>(null);
  const [highlightedDocument, setHighlightedDocument] = useState<string | null>(null);
  const revealRequest = localReveal ?? externalRevealRequest;
  useEffect(() => { setLocalReveal(null); }, [externalRevealRequest?.requestId]);
  useEffect(() => {
    if (!highlightedDocument) return;
    const timer = window.setTimeout(() => setHighlightedDocument(null), 2200);
    return () => window.clearTimeout(timer);
  }, [highlightedDocument]);
  const preparedRevealRef = useRef<string | null>(null);
  const completedRevealRef = useRef<string | null>(null);
  const [contextMenu, setContextMenu] = useState<ContextMenuTarget | null>(null);
  const menuInvocation = useRef(0);
  const {
    aggregateRootExpanded, setAggregateRootExpanded,
    expandedAggregateFolderIds, setExpandedAggregateFolderIds,
    expandedTagViewIds, setExpandedTagViewIds,
    expandedFolderIds, setExpandedFolderIds,
    expandedDocumentGroups, setExpandedDocumentGroups,
    recentExpanded, setRecentExpanded
  } = useSidebarExpansion(expansionSession, {
    folders, documents, aggregate: aggregateSnapshot
  }, activeFolderId, expansionReady);
  const [treeScrollMargin, setTreeScrollMargin] = useState(0);
  const sidebarBodyRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const treeListRef = useRef<HTMLDivElement>(null);
  const aggregateTreeRef = useRef<HTMLDivElement>(null);
  const treePreviewRequestRef = useRef(0);
  const hoveredDocumentRef = useRef<HTMLElement | null>(null);
  const previewHeldRef = useRef(false);
  const selectionAnchorRef = useRef<{ id: string; region: Element } | null>(null);
  useEffect(() => {
    const started = previewGuideHeld && !previewHeldRef.current;
    previewHeldRef.current = previewGuideHeld;
    const row = hoveredDocumentRef.current;
    if (started && !hidden && row?.isConnected && row.querySelector(".document-row__main")) {
      if (row.classList.contains("sidebar-tree__document--aggregate")) onPeek(row.dataset.reorderId!, true);
      else onPeek(row.dataset.reorderId!);
    }
  }, [previewGuideHeld, onPeek, hidden]);
  useEffect(() => {
    const clearHover = () => { hoveredDocumentRef.current = null; };
    window.addEventListener("blur", clearHover);
    return () => window.removeEventListener("blur", clearHover);
  }, []);
  const previousActiveFolderRef = useRef(activeFolderId);
  const query = controlledQuery ?? localQuery;
  const searchQuery = query.trim();
  const searching = Boolean(searchQuery);
  const searchScopeId = useId();
  const searchScopeLabel = searchWholeLibrary ? `全库 · ${libraryName}` : searchScopeName;
  const flatSearch = searching && searchWholeLibrary;
  const searchDisplay = flatSearch ? "whole" : searching ? "local" : "tree";
  const matchesForDocument = useMemo(() => {
    const cache = new WeakMap<ThoughtDocument, ReturnType<typeof documentSearchOccurrences>>();
    return (doc: ThoughtDocument) => {
      let matches = cache.get(doc);
      if (!matches) {
        matches = documentSearchOccurrences(doc, searchQuery, folders, searchFields, showDraftTitles);
        cache.set(doc, matches);
      }
      return matches;
    };
  }, [searchQuery, folders, searchFields, showDraftTitles]);
  const treeScrollTopRef = useRef(expansionSession?.getScrollTop() ?? 0);
  const pendingTreeScroll = useRef(treeScrollTopRef.current);
  useLayoutEffect(() => {
    if (!expansionReady || hidden || searching || !pendingTreeScroll.current) return;
    const body = sidebarBodyRef.current;
    if (!body) return;
    let frame = 0;
    const restore = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const target = pendingTreeScroll.current;
        if (!target || body.scrollHeight <= body.clientHeight) return;
        body.scrollTop = target;
        if (Math.abs(body.scrollTop - target) <= 1) {
          treeScrollTopRef.current = body.scrollTop;
          expansionSession?.rememberScrollTop(body.scrollTop);
          pendingTreeScroll.current = 0;
        }
      });
    };
    restore();
    const observer = new ResizeObserver(restore);
    for (const region of body.children) observer.observe(region);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [expansionReady, expansionSession, hidden, searching]);
  const [section, setSection] = useState<SidebarSection>(() => {
    const saved = sessionStorage.getItem(SECTION_KEY);
    return SIDEBAR_SECTIONS.find(([id]) => id === saved)?.[0] ?? "library";
  });
  const sectionScroll = useRef(new Map<SidebarSection, number>());
  function showSection(next: SidebarSection) {
    if (next === section) return;
    if (sidebarBodyRef.current) sectionScroll.current.set(section, sidebarBodyRef.current.scrollTop);
    if (next === "recent") setRecentExpanded(true);
    sessionStorage.setItem(SECTION_KEY, next);
    setSection(next);
  }
  const localSearchScrollTopRef = useRef<number | null>(null);
  const previousSearchDisplayRef = useRef<typeof searchDisplay>("tree");
  useLayoutEffect(() => {
    const previous = previousSearchDisplayRef.current;
    previousSearchDisplayRef.current = searchDisplay;
    const body = sidebarBodyRef.current;
    if (!body) return;
    if (searchDisplay === "whole") body.scrollTop = 0;
    else if (searchDisplay === "local" && previous === "whole") {
      body.scrollTop = localSearchScrollTopRef.current ?? treeScrollTopRef.current;
    } else if (searchDisplay === "tree" && previous !== "tree") {
      body.scrollTop = treeScrollTopRef.current;
      localSearchScrollTopRef.current = null;
    }
  }, [searchDisplay, searchQuery, searchFields]);
  const folderTree = useMemo(() => buildSidebarFolderTree(folders), [folders]);
  const accentSession = useMemo(() => new FolderAccentSession(expansionSession?.libraryId ?? null), [expansionSession?.libraryId]);
  const folderColors = useMemo(() => accentSession.assign([
    ...folders,
    ...(aggregateSnapshot?.folders ?? []).map((folder) => ({ ...folder, parentId: folder.parentId ?? "aggregate-colors" }))
  ]), [accentSession, folders, aggregateSnapshot?.folders, colorRevision]);
  useEffect(() => { accentSession.persist(); }, [accentSession, folderColors]);
  const folderById = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder])),
    [folders]
  );
  const activeFolder = folderById.get(activeFolderId) ?? null;
  const activeStoredFolder = activeFolder?.id === "inbox" ? null : activeFolder;
  const inboxSortMode = folderById.get("inbox")?.sortMode ?? "manual";
  const inboxFolder = useMemo<ThoughtFolder>(() => ({
    ...(folderById.get("inbox") ?? {
      id: "inbox",
      parentId: null,
      rank: "a0",
      sortMode: inboxSortMode,
      accent: "#df7c20"
    }),
    name: ROOT_FOLDER_LABEL
  }), [folderById, inboxSortMode]);

  const documentsByFolder = useMemo(() => {
    const result = new Map<string, ThoughtDocument[]>();
    for (const document of documents) {
      const folderDocuments = result.get(document.folderId) ?? [];
      folderDocuments.push(document);
      result.set(document.folderId, folderDocuments);
    }
    return result;
  }, [documents]);
  const documentById = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents]
  );
  const aggregateFolderById = useMemo(
    () => new Map(aggregateSnapshot?.folders.map((folder) => [folder.id, folder]) ?? []),
    [aggregateSnapshot]
  );
  const aggregateFolderTree = useMemo(
    () => buildAggregateFolderTree(aggregateSnapshot?.folders ?? []),
    [aggregateSnapshot]
  );
  const flatAggregateFolders = useMemo(() => {
    const depthById = new Map<string, number>();
    const rememberDepth = (branch: AggregateFolderBranch) => {
      depthById.set(branch.folder.id, branch.depth);
      branch.children.forEach(rememberDepth);
    };
    aggregateFolderTree.forEach(rememberDepth);
    return flattenAggregateFolderTree(aggregateFolderTree).map((folder) => ({
      folder,
      depth: depthById.get(folder.id) ?? 0
    }));
  }, [aggregateFolderTree]);
  const aggregateMembershipFolderByDocumentId = useMemo(
    () => new Map(
      aggregateSnapshot?.memberships.map((membership) => [
        membership.documentId,
        membership.folderId
      ]) ?? []
    ),
    [aggregateSnapshot]
  );
  const ordinaryDocumentCounts = useMemo(() => recursiveSidebarDocumentCounts(folders, documents), [folders, documents]);
  const aggregateDocumentCounts = useMemo(() => recursiveSidebarDocumentCounts(
    aggregateSnapshot?.folders ?? [], documents, aggregateMembershipFolderByDocumentId
  ), [aggregateSnapshot, documents, aggregateMembershipFolderByDocumentId]);
  const semanticHitByDocumentId = useMemo(
    () => new Map(semanticHits.map((hit) => [hit.documentId, hit])),
    [semanticHits]
  );
  const selectedDocumentIdSet = useMemo(
    () => new Set(selectedDocumentIds),
    [selectedDocumentIds]
  );
  const currentViewDocuments = useMemo(
    () => visibleDocuments ?? filterDocumentsForView(
      documents,
      flatSearch ? "all" : activeFolderId,
      query,
      undefined,
      folders,
      searchFields, showDraftTitles
    ),
    [activeFolderId, documents, folders, query, visibleDocuments, searchFields, flatSearch, showDraftTitles]
  );
  const noSearchMatches = searching && !searchPending && !currentViewDocuments.length;
  const searchResults = useMemo(() => flatSearch
    ? [...new Map(currentViewDocuments.map(doc => [doc.id, doc])).values()]
    : [], [flatSearch, currentViewDocuments]);
  const collapsedLocalFolder = searching && !flatSearch && currentViewDocuments.length > 0 &&
    (activeFolderId === ROOT_FOLDER_ID ? [ROOT_FOLDER_ID] : sidebarFolderAncestry(folders, activeFolderId))
      .some(id => !expandedFolderIds.has(id));
  const aggregateSearchByFolder = useMemo(() => {
    const groups = new Map<string, ThoughtDocument[]>();
    if (!searching || flatSearch || activeFolderId !== AGGREGATE_ROOT_VIEW_ID) return groups;
    for (const document of currentViewDocuments) {
      const folderId = aggregateMembershipFolderByDocumentId.get(document.id);
      if (!folderId) continue;
      const group = groups.get(folderId);
      if (group) group.push(document);
      else groups.set(folderId, [document]);
    }
    return groups;
  }, [searching, flatSearch, activeFolderId, currentViewDocuments, aggregateMembershipFolderByDocumentId]);
  const pinnedDocuments = useMemo(() => (pinnedDocumentIds ?? []).flatMap(id => documentById.get(id) ?? []),
    [pinnedDocumentIds, documentById]);
  const tagCounts = useMemo(() => {
    const result = new Map<string, number>();
    for (const document of documents) {
      for (const tag of document.tags) result.set(tag, (result.get(tag) ?? 0) + 1);
    }
    return [...result.entries()].sort(
      ([leftName, leftCount], [rightName, rightCount]) =>
        rightCount - leftCount || leftName.localeCompare(rightName)
    );
  }, [documents]);
  const sections = SIDEBAR_SECTIONS.filter(([id]) => id !== "tags" || tagCounts.length > 0 || !!onManageTags);
  // A search inside one place shows that place's list.
  const shownSection: SidebarSection = searching && !flatSearch
    ? tagNameFromViewId(activeFolderId) ? "tags" : activeFolderId === RECENT_FOLDER_ID ? "recent" : "library"
    : sections.some(([id]) => id === section) ? section : "library";
  const recentDays = useMemo(() => documentsByDay(filterDocumentsForView(documents, RECENT_FOLDER_ID, "", undefined, folders).slice(0, RECENT_LIMIT)),
    [documents, folders]);
  useLayoutEffect(() => {
    const body = sidebarBodyRef.current;
    if (body && !flatSearch) body.scrollTop = shownSection === "library" ? treeScrollTopRef.current : sectionScroll.current.get(shownSection) ?? 0;
  }, [shownSection]);

  useEffect(() => {
    if (query) setSearchExpanded(true);
  }, [query]);

  useEffect(() => {
    const focusSearch = () => {
      setSearchExpanded(true);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener("thoughtrail:focus-search", focusSearch);
    return () => window.removeEventListener("thoughtrail:focus-search", focusSearch);
  }, []);

  useEffect(() => {
    if (!expansionReady || previousActiveFolderRef.current === activeFolderId) return;
    previousActiveFolderRef.current = activeFolderId;
    const ancestry = sidebarAutoExpandedAncestorIds(
      sidebarFolderAncestry(folders, activeFolderId),
      activeFolderId
    );
    if (ancestry.length) setExpandedFolderIds((current) => new Set([...current, ...ancestry]));
    const activeAggregateFolderId = aggregateFolderIdFromViewId(activeFolderId);
    if (!activeAggregateFolderId) return;
    const aggregateAncestry: string[] = [];
    const visited = new Set<string>();
    let currentId: string | null = activeAggregateFolderId;
    while (currentId && !visited.has(currentId)) {
      visited.add(currentId);
      aggregateAncestry.push(currentId);
      currentId = aggregateFolderById.get(currentId)?.parentId ?? null;
    }
    const ancestorIds = sidebarAutoExpandedAncestorIds(aggregateAncestry, activeAggregateFolderId);
    setAggregateRootExpanded(true);
    setExpandedAggregateFolderIds((current) => {
      const next = new Set([...current, ...ancestorIds]);
      return next.size === current.size ? current : next;
    });
  }, [activeFolderId, expansionReady, folders, aggregateFolderById, setExpandedFolderIds,
    setAggregateRootExpanded, setExpandedAggregateFolderIds]);

  const firstPairId = quickPairRow?.documents[0]?.id;
  const secondPairId = quickPairRow?.documents[1]?.id;
  const treeNodes = useMemo(() => {
    const nodes: SidebarTreeNode[] = [];
    const branchById = new Map<string, SidebarFolderBranch>();
    const indexBranch = (branch: SidebarFolderBranch) => {
      branchById.set(branch.folder.id, branch);
      for (const child of branch.children) indexBranch(child);
    };
    for (const branch of folderTree) indexBranch(branch);

    const appendFolderContents = (
      folderId: string,
      depth: number,
      sortMode: DocumentSortMode,
      childBranches: SidebarFolderBranch[]
    ) => {
      const showingMatches = searching && folderId === activeFolderId;
      const source = showingMatches ? currentViewDocuments : searching ? [] : documentsByFolder.get(folderId) ?? [];
      const expanded = expandedDocumentGroups.has(folderId);
      const previewBudget = sidebarNavigationDocumentBudget(childBranches.length);
      const showCompleteOrder = expanded || !shouldSummarizeSidebarDocuments(source.length);
      const slice = sliceSidebarDocuments(source, {
        expanded: showCompleteOrder,
        sortMode,
        activeDocumentId,
        limit: previewBudget,
        preserveInputOrder: showingMatches
      });
      const canReorderContents = slice.canReorder && !searching;
      const visibleChildFolders = childBranches.map(({ folder }) => folder);
      const orderedItems = showingMatches
        ? [
            ...slice.documents.map(document => ({ kind: "document" as const, id: document.id, document })),
            ...visibleChildFolders.map(folder => ({ kind: "folder" as const, id: folder.id }))
          ]
        : orderedSidebarParentItems(visibleChildFolders, slice.documents, folderId, sortMode);
      if (foldersFirst) orderedItems.sort((a, b) => Number(a.kind !== "folder") - Number(b.kind !== "folder"));
      for (const item of orderedItems) {
        if (item.kind === "document" && "document" in item && item.document) {
          if (!searching && (firstPairId === item.id || secondPairId === item.id)) continue;
          nodes.push({
            kind: "document",
            key: `document:${folderId}:${item.document.id}`,
            document: item.document,
            depth,
            canReorder: canReorderContents
          });
          continue;
        }
        const childBranch = branchById.get(item.id);
        if (childBranch) appendBranch(childBranch, canReorderContents);
      }
      if (!expanded && shouldSummarizeSidebarDocuments(source.length)) {
        nodes.push({
          kind: "document-toggle",
          key: `document-toggle:${folderId}`,
          folderId,
          depth,
          expanded,
          totalCount: slice.totalCount
        });
      }
    };

    nodes.push({
      kind: "folder",
      key: "folder:inbox",
      branch: { folder: inboxFolder, depth: 0, children: [] },
      canReorder: false
    });
    if (expandedFolderIds.has("inbox")) {
      appendFolderContents(
        "inbox",
        1,
        activeFolderId === "inbox" ? documentSortMode : inboxSortMode,
        []
      );
    }
    function appendBranch(branch: SidebarFolderBranch, canReorder: boolean) {
      nodes.push({
        kind: "folder",
        key: `folder:${branch.folder.id}`,
        branch,
        canReorder
      });
      if (!expandedFolderIds.has(branch.folder.id)) return;
      appendFolderContents(
        branch.folder.id,
        branch.depth + 1,
        activeFolderId === branch.folder.id ? documentSortMode : branch.folder.sortMode,
        branch.children
      );
    }
    const orderedRoots = orderedSidebarParentItems(folders, [], null, "manual");
    for (const item of orderedRoots) {
      const branch = branchById.get(item.id);
      if (branch) appendBranch(branch, true);
    }
    if (folderDraft) placeFolderDraft(nodes, folderDraft);
    return nodes;
  }, [
    activeDocumentId,
    activeFolderId,
    currentViewDocuments,
    foldersFirst,
    documentSortMode,
    documentsByFolder,
    expandedDocumentGroups,
    expandedFolderIds,
    folderDraft,
    folders,
    folderTree,
    inboxFolder,
    inboxSortMode,
    firstPairId,
    secondPairId,
    searching,
    selectionMode
  ]);

  function folderPriorityActions(space: "library" | "aggregate", parentId: string): MenuEntries {
    return [
      onFoldersFirstOnce && command("将子文件夹置顶一次", () => {
        const items = space === "library"
          ? orderedSidebarParentItems(folders, documents, parentId, folderById.get(parentId)?.sortMode ?? "manual").map(({ kind, id }) => ({ kind, id }))
          : aggregateSnapshot ? orderedAggregateParentItems(aggregateSnapshot, documents, parentId) : [];
        return onFoldersFirstOnce(space, parentId, items);
      }, { disabled: reorderBusy }),
      onFoldersFirstChange && command("全库文件夹始终在前", () => onFoldersFirstChange(!foldersFirst),
        { disabled: reorderBusy, checked: foldersFirst })
    ];
  }
  const resultRows = () => [...sidebarBodyRef.current?.querySelectorAll<HTMLElement>(".document-row.has-search-hit .document-row__main") ?? []]
    .filter(row => !row.closest("[hidden], [inert]"));
  function changeQuery(value: string) {
    setLocalQuery(value);
    onQueryChange?.(value);
  }

  function clearQuery() {
    if (!query) return;
    changeQuery("");
    requestAnimationFrame(() => searchInputRef.current?.focus());
  }

  function toggleFolder(folderId: string) {
    if (expandedFolderIds.has(folderId)) resetDocumentGroup(folderId);
    setExpandedFolderIds((current) => {
      const next = new Set(current);
      if (next.has(folderId)) next.delete(folderId);
      else next.add(folderId);
      return next;
    });
  }

  function toggleDocumentGroup(groupId: string) {
    setExpandedDocumentGroups((current) => {
      const next = new Set(current);
      if (next.has(groupId)) next.delete(groupId);
      else next.add(groupId);
      return next;
    });
  }

  function resetDocumentGroup(groupId: string) {
    setExpandedDocumentGroups(current => {
      if (!current.has(groupId)) return current;
      const next = new Set(current); next.delete(groupId); return next;
    });
  }

  function toggleAggregateFolder(folderId: string) {
    if (expandedAggregateFolderIds.has(folderId)) resetDocumentGroup(aggregateFolderViewId(folderId));
    setExpandedAggregateFolderIds((current) =>
      updateExpandedSidebarGroups(current, folderId, "toggle")
    );
  }

  /** A click folds, whatever is being read; the button on the row opens that place as one page. Nothing open yet: it is also where a new draft goes. */
  function browse(viewId: string, toggle: () => void) {
    toggle();
    if (!activeDocumentId && !flowMode && activeFolderId !== viewId) void onFolderChange(viewId);
  }
  const flowButton = (viewId: string, name: string) => onOpenFlow && !selectionMode &&
    <button type="button" className="folder-row__flow" aria-label={`用一图流打开「${name}」`} title="一图流：把里面的文档连成一页" onClick={() => void onOpenFlow(viewId)}><Icon name="stack" size={15} /></button>;

  function toggleTagView(viewId: string) {
    setExpandedTagViewIds((current) =>
      updateExpandedSidebarGroups(current, viewId, "toggle")
    );
  }

  function draftFolder(draft: FolderDraft) {
    showSection("library");
    if (draft.parentId) setExpandedFolderIds(current => new Set([...current, ...sidebarFolderAncestry(folders, draft.parentId!), draft.parentId!]));
    setFolderDraft(draft);
  }
  function draftSubfolder(parentId: string | null) {
    if (onCreateFolder) draftFolder({ parentId, create: name => onCreateFolder(name, parentId) });
  }
  async function submitFolderDraft(name: string) {
    const draft = folderDraft;
    setFolderDraft(null);
    if (!draft || !name.trim()) return;
    try { await draft.create(name.trim()); }
    catch (error) { void tell("没有建立文件夹", String(error)); }
  }

  function startNameEditing(key: string, name: string, location = key) {
    setNameEditorLocation(location);
    nameEditing?.start(key, name, location);
  }
  function nameEditor(key: string, name: string) {
    return <div className="sidebar-name-editor" onPointerDown={event => event.stopPropagation()}
      onClick={event => event.stopPropagation()} onDoubleClick={event => event.stopPropagation()}>
      <InlineTitleEditor currentTitle={name} onStart={() => {}} {...nameEditing!.editorProps(key)}
        inputLabel={key.startsWith("document:") ? "侧栏文档标题" : "文件夹名称"} maxLength={key.startsWith("document:") ? undefined : 80} />
    </div>;
  }

  async function deleteFolder(folder: ThoughtFolder) {
    if (!onDeleteFolder) return;
    if (!await ask({ title: `删除文件夹「${folder.name}」？`, detail: `文档移回${ROOT_FOLDER_LABEL}，子文件夹上移一级。`, confirm: "删除", danger: true })) return;
    try {
      await onDeleteFolder(folder.id);
    } catch (error) {
      void tell("没有完成", String(error));
    }
  }

  function showContextMenu(target: ContextMenuTarget) {
    menuInvocation.current++;
    setContextMenu(target);
  }

  function openDocumentContextMenu(
    event: React.MouseEvent,
    documentId: string,
    container: SidebarDocumentContainer | null
  ) {
    event.preventDefault();
    event.stopPropagation();
    const documentIds = documentContextIds(selectionMode, selectedDocumentIds, documentId);
    if (selectionMode && !selectedDocumentIds.includes(documentId)) {
      onSelectVisibleDocuments?.([documentId]);
    }
    showContextMenu({
      kind: "document",
      rowKey: (event.currentTarget as HTMLElement).dataset.nameKey ?? documentId,
      documentId,
      documentIds,
      container,
      x: event.clientX,
      y: event.clientY
    });
  }

  function openFolderContextMenu(event: React.MouseEvent, folderId: string) {
    event.preventDefault();
    event.stopPropagation();
    showContextMenu({ kind: "folder", folderId, x: event.clientX, y: event.clientY });
  }

  function openAggregateContextMenu(
    event: React.MouseEvent,
    folderId: string | null
  ) {
    event.preventDefault();
    event.stopPropagation();
    showContextMenu(folderId
      ? { kind: "aggregate-folder", folderId, x: event.clientX, y: event.clientY }
      : { kind: "aggregate-root", x: event.clientX, y: event.clientY });
  }

  function openRegionContextMenu(event: React.MouseEvent, region: SidebarRegion, header = false) {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || (!header && target.closest(
      "button, input, textarea, select, form, a, [contenteditable], [role='menu'], [role='menuitem'], [role='scrollbar'], [data-reorder-kind]"
    ))) return;
    // A right click on the native track belongs to the section at that height.
    const scroller = sidebarBodyRef.current;
    if (scroller && target === scroller) {
      const rect = scroller.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0 && (
        event.clientX < rect.left + scroller.clientLeft ||
        event.clientX >= rect.left + scroller.clientLeft + scroller.clientWidth ||
        event.clientY >= rect.top + scroller.clientTop + scroller.clientHeight
      )) {
        const section = [...scroller.querySelectorAll<HTMLElement>(".sidebar-region")].find(el => {
          const bounds = el.getBoundingClientRect(); return event.clientY >= bounds.top && event.clientY < bounds.bottom;
        });
        if (section) region = section.matches(".sidebar-recent") ? "recent" : section.matches(".sidebar-library") ? "library"
          : section.querySelector(".sidebar-aggregate-tree") || section.matches(".sidebar-aggregate-tree") ? "aggregate" : "tags";
      }
    }
    event.preventDefault();
    event.stopPropagation();
    let creation: Omit<FolderActionInput, "action"> | undefined;
    if (region === "library" || region === "all" || event.currentTarget === sidebarBodyRef.current) {
      creation = { parentId: activeStoredFolder?.id ?? null };
      if (region === "library" && treeListRef.current?.contains(target)) {
        const rows = Array.from(treeListRef.current.querySelectorAll<HTMLElement>('[data-reorder-kind]'))
          .filter(row => row.dataset.reorderId !== "inbox" && !row.closest('[inert]'));
        const nearest = rows.map(row => ({ row, rect: row.getBoundingClientRect() }))
          .filter(item => item.rect.height > 0)
          .sort((a, b) => Math.abs(a.rect.top + a.rect.height / 2 - event.clientY) - Math.abs(b.rect.top + b.rect.height / 2 - event.clientY))[0];
        if (nearest) {
          const { row, rect } = nearest;
          const parentToken = row.dataset.reorderParentId;
          const parentId = parentToken === treeReorderParentToken(null) ? null : parentToken ?? null;
          const manual = !parentId || folderById.get(parentId)?.sortMode === "manual";
          if (parentId !== "inbox") creation = { parentId,
            ...(manual ? { nearItem: { kind: row.dataset.reorderKind as "folder" | "document", id: row.dataset.reorderId! }, after: event.clientY >= rect.top + rect.height / 2 } : {}) };
        }
      }
    }
    showContextMenu({ kind: "region", region, x: event.clientX, y: event.clientY, creation });
  }

  function openTagContextMenu(event: React.MouseEvent, tagName: string) {
    event.preventDefault();
    event.stopPropagation();
    showContextMenu({ kind: "tag", tagName, x: event.clientX, y: event.clientY });
  }

  function collapseSidebarRegion(region: SidebarRegion) {
    if (region === "all") {
      setRecentExpanded(false);
      setExpandedFolderIds(new Set());
      setAggregateRootExpanded(false);
      setExpandedAggregateFolderIds(new Set());
      setExpandedTagViewIds(new Set());
      setExpandedDocumentGroups(new Set());
    } else if (region === "recent") {
      setRecentExpanded(false);
      setExpandedDocumentGroups((current) => new Set(
        [...current].filter((id) => id !== "__recent__")
      ));
    } else if (region === "library") {
      const parent = activeDocumentId ? documentById.get(activeDocumentId)?.folderId : undefined;
      setExpandedFolderIds(new Set(parent ? [...sidebarFolderAncestry(folders, parent), parent] : []));
      setExpandedDocumentGroups((current) => new Set(
        [...current].filter((id) => id === "__recent__" || id.startsWith("aggregate:") || id.startsWith("tag:"))
      ));
    } else if (region === "aggregate") {
      setAggregateRootExpanded(false);
      setExpandedAggregateFolderIds(new Set());
      setExpandedDocumentGroups((current) => new Set(
        [...current].filter((id) => !id.startsWith("aggregate:"))
      ));
    } else {
      setExpandedTagViewIds(new Set());
      setExpandedDocumentGroups((current) => new Set(
        [...current].filter((id) => !id.startsWith("tag:"))
      ));
    }
    closeContextMenu();
  }

  function closeContextMenu() {
    setContextMenu(null);
  }

  function isDocumentContainerExpanded(container: SidebarDocumentContainer): boolean {
    return sidebarDocumentContainerExpanded(
      container,
      expandedFolderIds,
      expandedAggregateFolderIds,
      expandedTagViewIds
    );
  }

  function toggleDocumentContainer(container: SidebarDocumentContainer) {
    if (container.kind === "folder") {
      toggleFolder(container.folderId);
      return;
    }
    if (container.kind === "aggregate-folder") {
      toggleAggregateFolder(container.folderId);
      return;
    }
    toggleTagView(container.viewId);
  }

  const {
    draggedItem,
    dropTarget,
    startPointerReorder,
    consumeClickSuppression
  } = usePointerTreeReorder({
    rootRef: treeListRef,
    scrollRef: sidebarBodyRef,
    onReorder: (dragged, target) => {
      if (target.placement === "inside" && target.kind === "folder") {
        setExpandedFolderIds((current) => new Set([...current, target.id]));
      }
      if (onMoveTreeItem) {
        onMoveTreeItem(dragged, target);
        return;
      }
      if (
        target.placement === "inside" ||
        dragged.kind !== target.kind ||
        dragged.parentId !== target.parentId
      ) return;
      if (dragged.kind === "folder") {
        onReorderFolder?.(dragged.parentId, dragged.id, target.id, target.placement);
        return;
      }
      const folderId = dragged.parentId;
      if (!folderId) return;
      if (onReorderDocumentInFolder) {
        onReorderDocumentInFolder(folderId, dragged.id, target.id, target.placement);
      } else if (folderId === activeFolderId) {
        onReorder?.(dragged.id, target.id, target.placement);
      }
    }
  });

  const {
    draggedItem: aggregateDraggedItem,
    dropTarget: aggregateDropTarget,
    startPointerReorder: startAggregatePointerReorder,
    consumeClickSuppression: consumeAggregateClickSuppression
  } = usePointerTreeReorder({
    rootRef: aggregateTreeRef,
    scrollRef: sidebarBodyRef,
    onReorder: (dragged, target) => {
      if (
        target.placement === "inside" &&
        target.kind === "folder" &&
        target.id !== AGGREGATE_ROOT_VIEW_ID
      ) {
        setExpandedAggregateFolderIds((current) => new Set([...current, target.id]));
      }
      onMoveAggregateTreeItem?.(dragged, target);
    }
  });

  const treePresence = useSidebarTreePresence(treeNodes,
    JSON.stringify([[...expandedFolderIds].sort(), [...expandedDocumentGroups].sort()]), expansionReady);
  const naturalTreeHeights = useRef(new Map<string, number>());
  const treeRowHeight = (index: number) => {
    const row = treePresence.rows[index];
    const natural = naturalTreeHeights.current.get(row.key) ?? (row.kind === "document" && query.trim() ? 62 : 38);
    return natural * (treePresence.factors.get(row.key) ?? 1);
  };
  const treeVirtualizer = useVirtualizer({
    count: treePresence.rows.length,
    getScrollElement: () => sidebarBodyRef.current,
    initialRect: { width: 280, height: 720 },
    initialOffset: () => treeScrollTopRef.current,
    estimateSize: treeRowHeight,
    measureElement: (element) => {
      const index = Number(element.getAttribute("data-index"));
      const row = treePresence.rows[index];
      if (!row) return element.getBoundingClientRect().height;
      // Whole-library results hide this tree; zero DOM height is not a new row size.
      // Keep the measured height so clearing the query can restore the scroll immediately.
      if (flatSearch) return treeRowHeight(index);
      const natural = element.firstElementChild?.getBoundingClientRect().height ?? 0;
      naturalTreeHeights.current.set(row.key, natural);
      return natural * (treePresence.factors.get(row.key) ?? 1);
    },
    rangeExtractor: (range) => {
      // Near-zero transitional rows must not defeat virtualization for long lists.
      let moving = 0;
      const budget = Math.ceil((sidebarBodyRef.current?.clientHeight ?? 720) / 36) + 28;
      const indices = defaultRangeExtractor(range).filter(index =>
        !treePresence.factors.has(treePresence.rows[index].key) || moving++ < budget);
      for (let index = 0; index < treePresence.rows.length; index++) {
        const row = treePresence.rows[index];
        const key = row.kind === "document" ? `document:${row.document.id}` : row.kind === "folder" ? `folder:${row.branch.folder.id}` : "";
        if (row.kind === "folder-draft" || nameEditing?.drafts.has(key)) indices.push(index);
      }
      return [...new Set(indices)].sort((a, b) => a - b);
    },
    overscan: 14,
    getItemKey: (index) => treePresence.rows[index].key,
    useAnimationFrameWithResizeObserver: true,
    scrollMargin: treeScrollMargin
  });

  useLayoutEffect(() => {
    if (flatSearch || !revealRequest || !expansionReady || preparedRevealRef.current === revealRequest.requestId) return;
    const { id, kind, space } = revealRequest;
    if (kind === "tag") {
      showSection("tags");
      setExpandedTagViewIds(current => new Set([...current, id]));
      preparedRevealRef.current = completedRevealRef.current = revealRequest.requestId;
      requestAnimationFrame(() => sidebarBodyRef.current?.querySelector(`[data-tag-view="${CSS.escape(id)}"]`)?.scrollIntoView?.({ block: "nearest" }));
      return;
    }
    showSection("library");
    const document = kind === "document" ? documentById.get(id) : null;
    // An untouched initial draft stays hidden until the first real input.
    if (kind === "document" && !document) return;
    const folderId = kind === "folder" ? id : space === "library" ? document!.folderId
      : aggregateSnapshot?.memberships.find(member => member.documentId === id)?.folderId;
    if (!folderId) return;
    if (space === "library") {
      if (!folderById.has(folderId)) return;
      const ancestors = sidebarFolderAncestry(folders, folderId);
      setExpandedFolderIds(current => new Set([...(revealRequest.collapseOthers ? [] : current), ...ancestors, folderId]));
      if (kind === "document") setExpandedDocumentGroups(current => revealRequest.collapseOthers
        ? new Set([...current].filter(group => group === "__recent__" || group.startsWith("tag:") || group.startsWith("aggregate:")).concat(id === activeDocumentId ? [] : [folderId]))
        : new Set([...current, folderId]));
    } else {
      if (!aggregateFolderById.has(folderId)) return;
      const ancestors = new Set<string>(); let current: string | null = folderId;
      while (current && !ancestors.has(current)) { ancestors.add(current); current = aggregateFolderById.get(current)?.parentId ?? null; }
      setAggregateRootExpanded(true);
      setExpandedAggregateFolderIds(current => new Set([...current, ...ancestors]));
      if (kind === "document") setExpandedDocumentGroups(current => new Set([...current, aggregateFolderViewId(folderId)]));
    }
    preparedRevealRef.current = revealRequest.requestId;
  }, [flatSearch, revealRequest, expansionReady, documentById, folderById, folders, aggregateFolderById, aggregateSnapshot,
    setExpandedFolderIds, setExpandedDocumentGroups, setAggregateRootExpanded, setExpandedAggregateFolderIds]);

  const visibleTreeKeys = treeVirtualizer.getVirtualItems().map(item => item.key).join(",");
  useLayoutEffect(() => {
    if (flatSearch || !revealRequest || preparedRevealRef.current !== revealRequest.requestId || completedRevealRef.current === revealRequest.requestId) return;
    if (treePresence.factors.size) return;
    if (revealRequest.space === "library") {
      const index = treePresence.rows.findIndex(row => revealRequest.kind === "folder"
        ? row.kind === "folder" && row.branch.folder.id === revealRequest.id
        : row.kind === "document" && row.document.id === revealRequest.id);
      if (index < 0) return;
      treeVirtualizer.scrollToIndex(index, { align: "auto" });
    }
    const frame = requestAnimationFrame(() => {
      const body = sidebarBodyRef.current;
      const region = revealRequest.space === "aggregate" ? ".sidebar-aggregate-tree" : ".sidebar-library";
      const element = body?.querySelector<HTMLElement>(`${region} [data-reorder-kind="${revealRequest.kind}"][data-reorder-id="${CSS.escape(revealRequest.id)}"]`);
      if (!body || !element || completedRevealRef.current === revealRequest.requestId) return;
      const bounds = body.getBoundingClientRect(), target = element.getBoundingClientRect();
      if (target.top < bounds.top) body.scrollTop += target.top - bounds.top;
      else if (target.bottom > bounds.bottom) body.scrollTop += target.bottom - bounds.bottom;
      completedRevealRef.current = revealRequest.requestId;
      if (revealRequest.kind === "document") setHighlightedDocument(revealRequest.id);
    });
    return () => cancelAnimationFrame(frame);
  }, [flatSearch, revealRequest, treePresence.rows, treePresence.factors, visibleTreeKeys, treeVirtualizer, expandedAggregateFolderIds]);

  useLayoutEffect(() => {
    for (let index = 0; index < treePresence.rows.length; index++) {
      if (treePresence.factors.has(treePresence.rows[index].key)) treeVirtualizer.resizeItem(index, treeRowHeight(index));
    }
  }, [treePresence.factors, treePresence.rows, treeVirtualizer]);

  useEffect(() => {
    const keys = new Set(treePresence.rows.map(row => row.key));
    for (const key of naturalTreeHeights.current.keys()) if (!keys.has(key)) naturalTreeHeights.current.delete(key);
  }, [treePresence.rows]);

  useEffect(() => {
    const tree = treeListRef.current;
    const scrollBody = sidebarBodyRef.current;
    if (!tree || !scrollBody) return;
    let frame = 0;
    const measure = () => {
      // The positioned scroll body is the offset parent. Unlike rect + scrollTop,
      // this stays stable while the browser and virtualizer adjust scrolling.
      const nextMargin = tree.offsetTop;
      setTreeScrollMargin(current => current === nextMargin ? current : nextMargin);
    };
    measure();
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    for (const region of scrollBody.querySelectorAll(".sidebar-recent, .sidebar-library")) observer.observe(region);
    return () => { observer.disconnect(); cancelAnimationFrame(frame); };
  }, []);

  function suppressPostDragClick(event: React.MouseEvent) {
    if (!consumeClickSuppression()) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function suppressPostAggregateDragClick(event: React.MouseEvent) {
    if (!consumeAggregateClickSuppression()) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function folderPath(folderId: string): string {
    return documentFolderPath(libraryName, folderId, folders);
  }

  function cancelPendingReveal() {
    if (revealRequest) completedRevealRef.current = revealRequest.requestId;
  }

  function openExplicitly(documentId: string) {
    cancelPendingReveal();
    if (flowMode || !multiTabEnabled) onPreview(documentId);
    else onPin(documentId);
  }

  async function previewTreeDocument(
    document: ThoughtDocument,
    searchMatch: DocumentSearchMatch | null,
    preserveView: boolean
  ) {
    const requestId = ++treePreviewRequestRef.current;
    if (sidebarDocumentNavigation(activeFolderId, document.folderId, preserveView) === "navigate") {
      if (onNavigateDocument) {
        await onNavigateDocument(document.folderId, document.id, searchMatch ?? undefined);
        return;
      }
      await onFolderChange(document.folderId);
      if (treePreviewRequestRef.current !== requestId) return;
    }
    await onPreview(document.id, searchMatch ?? undefined);
  }

  function renderDocumentRow(
    document: ThoughtDocument,
    depth: number,
    canReorder: boolean,
    key?: string,
    preserveView = false,
    preservedViewId: string | null = null,
    showOpening = false
  ) {
    const selected = selectedDocumentIdSet.has(document.id);
    const nameKey = `document:${document.id}`, rowKey = key ?? document.id;
    const editing = nameEditorLocation === rowKey && nameEditing?.drafts.has(nameKey);
    const canSearch = searching && (preservedViewId !== RECENT_FOLDER_ID || activeFolderId === RECENT_FOLDER_ID);
    const matches = canSearch ? matchesForDocument(document) : null;
    const semantic = canSearch && searchFields === "all" && semanticHitByDocumentId.get(document.id);
    const searchMatch: DocumentSearchMatch | null = matches?.first ?? (semantic ? {
      field: "semantic", label: "语义", snippet: semantic.snippet, highlightStart: 0, highlightEnd: 0,
      documentStart: semantic.startOffset, documentEnd: semantic.endOffset, sourceBody: document.body
    } : null);
    const proposal = displayedProposal(document, showDraftTitles);
    const displayedTitle = proposal ?? shownTitle(document.title);
    // A hit in the title is marked on the title itself instead of being repeated below it.
    const titleHit = searchMatch?.field === "title" && searchMatch.snippet === displayedTitle ? searchMatch : null;
    const contextContainer = sidebarDocumentContainer(
      document.folderId,
      preserveView,
      preservedViewId
    );
    const aggregateParentId = preservedViewId
      ? aggregateFolderIdFromViewId(preservedViewId)
      : null;
    // The same document can be listed under its folder, 总集, a tag and 最近修改. Only the list
    // being browsed shows the full highlight, so one place reads as "here".
    const browsingAlias = activeFolderId === RECENT_FOLDER_ID || activeFolderId === AGGREGATE_ROOT_VIEW_ID ||
      Boolean(activeFolderId && (aggregateFolderIdFromViewId(activeFolderId) || tagNameFromViewId(activeFolderId)));
    const isScopeCopy = flowMode && !flatSearch && (preservedViewId
      ? preservedViewId !== activeFolderId && !(aggregateParentId && activeFolderId === AGGREGATE_ROOT_VIEW_ID)
      : browsingAlias);
    const item: TreeReorderItem = {
      kind: "document",
      id: document.id,
      parentId: aggregateParentId ?? document.folderId,
      documentIds: documentIdsForDrag(document.id, selectedDocumentIds)
    };
    const previewRow = () => aggregateParentId ? onPeek(document.id, true) : onPeek(document.id);
    const openMatch = (match: DocumentSearchMatch | null) => {
      cancelPendingReveal();
      if (preservedViewId && aggregateParentId && preservedViewId !== activeFolderId &&
        !(searching && activeFolderId === AGGREGATE_ROOT_VIEW_ID) && onNavigateAggregateDocument) {
        void onNavigateAggregateDocument(preservedViewId, document.id, match ?? undefined);
      } else if (preservedViewId && preservedViewId !== activeFolderId && tagNameFromViewId(preservedViewId) && onNavigateTagDocument) {
        void onNavigateTagDocument(preservedViewId, document.id, match ?? undefined);
      } else void previewTreeDocument(document, match, preserveView);
    };
    const activeDraggedItem = aggregateParentId ? aggregateDraggedItem : draggedItem;
    const activeDropTarget = aggregateParentId ? aggregateDropTarget : dropTarget;
    const isDragging = activeDraggedItem?.kind === "document" &&
      (activeDraggedItem.documentIds ?? [activeDraggedItem.id]).includes(document.id);
    const isDropTarget = canReorder && activeDropTarget?.kind === "document" &&
      activeDropTarget.id === document.id && activeDropTarget.parentId === item.parentId;
    const dragEnabled = !editing && !document.isDraft && !reorderBusy && !query.trim() && Boolean(
      aggregateParentId
        ? onMoveAggregateTreeItem
        : onMoveTreeItem || onReorderDocumentInFolder || (onReorder && document.folderId === activeFolderId)
    );
    return (
      <div
        key={key ?? document.id}
        data-reorder-kind="document"
        data-reorder-id={document.id}
        data-name-key={rowKey}
        data-reorder-parent-id={treeReorderParentToken(item.parentId)}
        data-reorder-disabled={!dragEnabled}
        data-reorder-drag-disabled={!dragEnabled}
        data-reorder-drop-disabled={!canReorder || reorderBusy || Boolean(query.trim())}
        data-reorder-accepts-inside="none"
        data-reorder-parent-accepts={
          canReorder
            ? aggregateParentId || document.folderId !== "inbox" ? "both" : "document"
            : "none"
        }
        className={`document-row sidebar-tree__document${highlightedDocument === document.id ? " is-revealed" : ""}${aggregateParentId ? " sidebar-tree__document--aggregate" : ""}${searchMatch ? " has-search-hit" : ""}${selectionMode ? " is-selecting" : ""}${selected ? " is-selected" : ""}${activeDocumentId === document.id ? (isScopeCopy ? " is-active-copy" : " is-active") : ""}${isDropTarget ? ` is-drop-${activeDropTarget?.placement}` : ""}${isDragging ? " is-dragging" : ""}`}
        style={{ paddingLeft: `${depth * 14}px`, "--tree-indent": `${depth * 14}px` } as React.CSSProperties}
        onPointerDown={dragEnabled
          ? (event) => {
            const documentOrder = treeListRef.current?.contains(event.currentTarget)
              ? treeNodes.flatMap(node => node.kind === "document" ? [node.document.id] : [])
              : Array.from((aggregateParentId ? aggregateTreeRef.current
                : event.currentTarget.closest(".sidebar-filter-results"))
                ?.querySelectorAll<HTMLElement>('[data-reorder-kind="document"]') ?? [])
                .map(row => row.dataset.reorderId!);
            const captured = { ...item, documentOrder };
            if (aggregateParentId) startAggregatePointerReorder(event, captured);
            else startPointerReorder(event, captured);
          }
          : undefined}
        onClickCapture={aggregateParentId
          ? suppressPostAggregateDragClick
          : suppressPostDragClick}
        onMouseEnter={event => {
          hoveredDocumentRef.current = event.currentTarget;
          if (!editing && previewGuideHeld) previewRow();
        }}
        onMouseLeave={event => {
          if (hoveredDocumentRef.current === event.currentTarget) hoveredDocumentRef.current = null;
        }}
        onContextMenu={(event) => openDocumentContextMenu(event, document.id, contextContainer)}
      >
        {editing ? nameEditor(nameKey, displayedTitle) : <button
          type="button"
          className="document-row__main"
          aria-pressed={selectionMode ? selected : undefined}
          onMouseDown={(event) => {
            if (event.button === 0 && (previewGuideHeld || (!singleClickOpens && !event.ctrlKey && !event.metaKey))) {
              event.preventDefault();
            }
          }}
          onClick={(event) => {
            if (previewGuideHeld) {
              previewRow();
              return;
            }
            if ((event.ctrlKey || event.metaKey) && event.shiftKey) {
              openExplicitly(document.id);
              return;
            }
            const row = event.currentTarget.closest<HTMLElement>('[data-reorder-kind="document"]')!;
            const region = treeListRef.current?.contains(row) ? treeListRef.current
              : row.closest(".sidebar-filter-results, .sidebar-search-results") ??
                (aggregateParentId ? aggregateTreeRef.current : row.parentElement)!;
            const order = region === treeListRef.current
              ? treeNodes.flatMap(node => node.kind === "document" ? [node.document.id] : [])
              : Array.from(region.querySelectorAll<HTMLElement>('[data-reorder-kind="document"]'))
                .map(item => item.dataset.reorderId!);
            if (event.shiftKey && onSelectVisibleDocuments) {
              const anchor = selectionAnchorRef.current;
              const start = anchor?.region === region ? order.indexOf(anchor.id) : -1;
              const end = order.indexOf(document.id);
              const ids = start >= 0 && end >= 0 ? order.slice(Math.min(start, end), Math.max(start, end) + 1) : [document.id];
              if (start < 0) selectionAnchorRef.current = { id: document.id, region };
              cancelPendingReveal();
              onSelectionModeChange?.(true);
              onSelectVisibleDocuments([...new Set(ids)]);
              return;
            }
            selectionAnchorRef.current = { id: document.id, region };
            const clickIntent = sidebarDocumentClickIntent(
              selectionMode,
              event.ctrlKey || event.metaKey,
              singleClickOpens
            );
            if (clickIntent === "none") return;
            cancelPendingReveal();
            if (clickIntent === "toggle-selection") {
              if (!selectionMode) onSelectionModeChange?.(true);
              onToggleDocumentSelection?.(document.id);
              return;
            }
            if (clickIntent === "open-and-clear-selection") {
              onSelectionModeChange?.(false);
            }
            openMatch(searchMatch);
          }}
          onDoubleClick={() => {
            if (selectionMode && singleClickOpens) return;
            if (previewGuideHeld) { previewRow(); return; }
            if (selectionMode) onSelectionModeChange?.(false);
            if (multiTabEnabled) { onPin(document.id); return; }
            if (onOpenInNewWindow && !document.isDraft) {
              onOpenInNewWindow(document.id);
              return;
            }
            onPreview(document.id, searchMatch ?? undefined);
          }}
          title={documentOpenHint(
            selectionMode,
            Boolean(onOpenInNewWindow && !document.isDraft),
            multiTabEnabled,
            singleClickOpens
          )}
        >
          <span className="document-row__title"><span className="document-row__title-text" title={proposal ? shownTitle(document.title) : undefined}>{
            titleHit ? <HighlightedSnippet match={titleHit} /> : displayedTitle}</span>
            {proposal && <span className="document-ai-origin" title={`拟定标题 · 正式标题：${shownTitle(document.title)}`}>拟</span>}
            {showAiTitleOrigin && document.titleOrigin === "ai" && <span className="document-ai-origin" title="当前标题由 AI 生成并已应用" aria-label="AI 标题来源">AI</span>}
          </span>
          {preservedViewId === PINNED_LIST_ID ? <Icon name="pin" size={13} /> : <DocumentModifiedTime className="document-row__date" document={document} compact />}
          {flatSearch && <span className="document-row__search-path" title={folderPath(document.folderId)}>
            <bdi>{documentFolderNames(document.folderId, folders).join(" › ")}</bdi></span>}
          {searchMatch && !titleHit && <SearchSnippet match={searchMatch} />}
          {showOpening && <span className="document-row__opening">{openingWords(visibleBody(document)) || "空白文档"}</span>}
        </button>}
        {!editing && !!matches?.count && <SearchOccurrences key={JSON.stringify([searchQuery, searchFields, showDraftTitles])}
          matches={matches} onOpen={openMatch} />}
      </div>
    );
  }

  function renderFilterResults(
    groupId: string,
    groupDocuments: ThoughtDocument[],
    preservedViewId: string | null = null,
    limit?: number
  ) {
    const expanded = expandedDocumentGroups.has(groupId);
    const slice = sliceSidebarDocuments(groupDocuments, {
      expanded,
      sortMode: "updated",
      activeDocumentId,
      limit,
      preserveInputOrder: true
    });
    return (
      <div className="sidebar-filter-results">
        {slice.documents.map((document) => renderDocumentRow(
          document,
          1,
          false,
          `${groupId}:${document.id}`,
          true,
          preservedViewId
        ))}
        {slice.isLimited && (
          <button
            type="button"
            className="sidebar-tree__expand-documents"
            onClick={() => toggleDocumentGroup(groupId)}
          >
            {`展开显示 ${slice.totalCount} 篇`}
          </button>
        )}
      </div>
    );
  }

  function renderAggregateFolder(branch: AggregateFolderBranch): React.ReactNode {
    if (!aggregateSnapshot) return null;
    const { folder } = branch;
    const viewId = aggregateFolderViewId(folder.id);
    const expanded = expandedAggregateFolderIds.has(folder.id);
    const depth = branch.depth + 1;
    const source = searching
      ? activeFolderId === viewId ? currentViewDocuments : aggregateSearchByFolder.get(folder.id) ?? []
      : aggregateDocumentsForView(documents, aggregateSnapshot, viewId);
    const documentsExpanded = expandedDocumentGroups.has(viewId);
    const previewBudget = sidebarNavigationDocumentBudget(branch.children.length);
    const showCompleteOrder = documentsExpanded || !shouldSummarizeSidebarDocuments(source.length);
    const visibleAggregateIds = new Set(source.filter((document, index) =>
      showCompleteOrder || index < previewBudget || document.id === activeDocumentId).map(document => document.id));
    const membershipRank = new Map(
      aggregateSnapshot.memberships
        .filter((membership) => membership.folderId === folder.id)
        .map((membership) => [membership.documentId, membership.treeRank])
    );
    const children = branch.children.map((child) => ({
      kind: "folder" as const,
      rank: child.folder.treeRank,
      id: child.folder.id,
      child
    }));
    const documentSlots = source
      .map((document) => membershipRank.get(document.id) ?? Number.MAX_SAFE_INTEGER)
      .sort((left, right) => left - right);
    const rankedDocuments = source.map((document, index) => ({
      kind: "document" as const,
      rank: documentSlots[index] ?? Number.MAX_SAFE_INTEGER,
      id: document.id,
      document
    }));
    const contents = [...children, ...rankedDocuments]
      .sort((left, right) => left.rank - right.rank || left.id.localeCompare(right.id))
      .filter(item => item.kind === "folder" || visibleAggregateIds.has(item.id));
    if (foldersFirst) contents.sort((a, b) => Number(a.kind !== "folder") - Number(b.kind !== "folder"));
    const folderItem: TreeReorderItem = {
      kind: "folder",
      id: folder.id,
      parentId: folder.parentId
    };
    const folderDragEnabled = Boolean(onMoveAggregateTreeItem) &&
      !selectionMode &&
      !reorderBusy &&
      !query.trim();
    const isFolderDragging = aggregateDraggedItem?.kind === "folder" &&
      aggregateDraggedItem.id === folder.id;
    const isFolderDropTarget = aggregateDropTarget?.kind === "folder" &&
      aggregateDropTarget.id === folder.id;
    return (
      <div className="aggregate-folder-branch" key={folder.id}>
        <div
          data-reorder-kind="folder"
          data-reorder-id={folder.id}
          data-reorder-parent-id={treeReorderParentToken(folder.parentId)}
          data-reorder-disabled={!folderDragEnabled}
          data-reorder-drag-disabled={!folderDragEnabled}
          data-reorder-drop-disabled={reorderBusy || Boolean(query.trim())}
          data-reorder-accepts-inside="both"
          data-reorder-parent-accepts={folder.parentId === null ? "folder" : "both"}
          className={`folder-entry sidebar-tree__folder sidebar-tree__folder--aggregate${isFolderDropTarget ? ` is-drop-${aggregateDropTarget?.placement}` : ""}${isFolderDragging ? " is-dragging" : ""}`}
          style={{ paddingLeft: `${depth * 14}px`, "--tree-indent": `${depth * 14}px` } as React.CSSProperties}
          onPointerDown={folderDragEnabled
            ? (event) => startAggregatePointerReorder(event, folderItem)
            : undefined}
          onClickCapture={suppressPostAggregateDragClick}
          onContextMenu={(event) => openAggregateContextMenu(event, folder.id)}
        >
          {nameEditing?.drafts.has(`aggregate:${folder.id}`) ? nameEditor(`aggregate:${folder.id}`, folder.name) : <button
            type="button"
            className={`folder-row${activeFolderId === viewId ? " is-active" : ""}`}
            aria-label={`${folder.name}，${expanded ? "已展开" : "已收起"}`}
            aria-expanded={expanded}
            onClick={() => browse(viewId, () => toggleAggregateFolder(folder.id))}
          >
            <span className="folder-row__rail" style={{ background: folderColors.get(folder.id) }} />
            <span>{folder.name}</span>
            <span className="folder-row__count" title="包含子文件夹的有效文档">{aggregateDocumentCounts.get(folder.id) ?? 0}</span>
          </button>}
          {!nameEditing?.drafts.has(`aggregate:${folder.id}`) && flowButton(viewId, folder.name)}
        </div>
        <SidebarCollapse open={expanded} enabled={expansionReady}>
          <div className="aggregate-folder-contents">
            {contents.map((item) => item.kind === "folder"
              ? renderAggregateFolder(item.child)
              : renderDocumentRow(
                  item.document,
                  depth + 1,
                  showCompleteOrder,
                  `aggregate:${folder.id}:${item.document.id}`,
                  true,
                  viewId
                ))}
            {!showCompleteOrder && (
              <button
                type="button"
                className="sidebar-tree__expand-documents"
                style={{ paddingLeft: `${16 + (depth + 1) * 14}px` }}
                onClick={() => toggleDocumentGroup(viewId)}
              >
                {`展开全部 ${source.length} 篇`}
              </button>
            )}
          </div>
        </SidebarCollapse>
      </div>
    );
  }

  function renderContextMenu(target: ContextMenuTarget) {
    function menu(label: string, heading: string | undefined, actions: MenuEntries) {
      return <ContextActionMenu key={menuInvocation.current} position={target} label={label} heading={heading}
        className={`is-on-sidebar${target.kind === "region" ? " sidebar-context-menu--region" : ""}`}
        actions={actions} onClose={closeContextMenu} />;
    }
    function sortActions(mode: DocumentSortMode, change: (mode: DocumentSortMode) => unknown) {
      return SIDEBAR_FOLDER_SORT_OPTIONS.map(option => command(option.label, () => change(option.value),
        { checked: option.value === mode, radio: true, disabled: reorderBusy }));
    }
    if (target.kind === "region") {
      const collapseLabel = SIDEBAR_REGION_COLLAPSE_LABELS[target.region];
      const position = target.creation;
      return menu(`${collapseLabel}菜单`, undefined, [
        target.region === "recent" && onOpenFlow && command("一图流（连续阅读）", () => onOpenFlow(RECENT_FOLDER_ID)),
        target.region === "tags" && onManageTags && tagCounts.length > 1 && command("合并标签…", onManageTags),
        position && onCreateFolderAt && command(position.nearItem ? "在此处新建文件夹" : "新建文件夹", () => draftFolder({
          parentId: position.parentId ?? null,
          near: position.nearItem && { id: position.nearItem.id, after: !!position.after },
          create: name => onCreateFolderAt({ ...position, name })
        })),
        target.region !== "recent" && command(collapseLabel, () => collapseSidebarRegion(target.region))
      ]);
    }
    if (target.kind === "tag") {
      const viewId = tagViewId(target.tagName);
      return menu(`标签 ${target.tagName} 的操作`, `#${target.tagName}`, [
        onOpenFlow && command("一图流（连续阅读）", () => onOpenFlow(viewId)),
        onExportScope && command("导出…", () => onExportScope({ kind: "tag", id: target.tagName })),
        onManageTags && tagCounts.length > 1 && command("合并标签…", onManageTags)
      ]);
    }
    if (target.kind === "document") {
      const doc = documentById.get(target.documentId);
      if (!doc) return null;
      const title = documentDisplayTitle(doc, showDraftTitles);
      const ids = eligibleDocumentContextIds(target.documentIds, documentById);
      const batch = selectionMode && ids.length > 0;
      const single = !batch && !doc.isDraft && doc.status !== "trashed";
      const container = target.container;
      const open = !batch || !singleClickOpens;
      const move = batch ? onMoveDocuments && ((folderId: string) => onMoveDocuments(ids, folderId))
        : single && onMoveDocument && ((folderId: string) => onMoveDocument(doc.id, folderId));
      const aggregateMember = aggregateMembershipFolderByDocumentId.get(doc.id);
      const aggregateParents: string[] = [];
      const aggregateTargets = single && aggregateSnapshot && onAssignDocumentToAggregate && flatAggregateFolders.length > 0
        ? flatAggregateFolders.map(({ folder, depth }) => {
          aggregateParents.length = depth;
          aggregateParents.push(folder.name);
          const path = aggregateParents.join("／");
          return command(path, () => onAssignDocumentToAggregate(doc.id, folder.id), { id: folder.id, disabled: aggregateMember === folder.id });
        }) : [];
      const trash = batch ? onTrashDocuments && (() => onTrashDocuments(ids)) : onTrashDocument && (() => onTrashDocument(doc.id));
      return menu(`${title} 的操作`, batch ? `已选择 ${ids.length} 篇文档` : title, [
        open && command(flowMode ? "定位" : "打开", () => {
          if (selectionMode) onSelectionModeChange?.(false);
          openExplicitly(doc.id);
        }),
        open && !doc.isDraft && onOpenInNewWindow && command("在新窗口中打开", () => onOpenInNewWindow(doc.id)),
        batch && onShowSelectedDocuments && command("用一图流查看", onShowSelectedDocuments),
        batch && ids.length === 2 && onPairDocuments && command("拼接两篇", () => onPairDocuments(ids)),
        single && onEditDocumentTitle && command("重命名", () => {
          if (nameEditing) startNameEditing(`document:${doc.id}`, title, target.rowKey);
          else onEditDocumentTitle(doc.id);
        }),
        query.trim() && command("在侧栏中定位", () => {
          clearQuery();
          setLocalReveal({ id: doc.id, kind: "document", space: "library", requestId: crypto.randomUUID() });
        }),
        move && folderMoveMenu(folders, batch ? null : doc.folderId, move),
        single && onTogglePinnedDocument && command(pinnedDocumentIds?.includes(doc.id) ? "取消置顶" : "置顶", () => onTogglePinnedDocument(doc.id)),
        ...(single && onMovePinnedDocument && target.rowKey === `pinned:${doc.id}` && pinnedDocuments.length > 1 ? [
          command("上移", () => onMovePinnedDocument(doc.id, "up"), { disabled: pinnedDocuments[0].id === doc.id }),
          command("下移", () => onMovePinnedDocument(doc.id, "down"), { disabled: pinnedDocuments.at(-1)?.id === doc.id })
        ] : []),
        branch("更多", [
          container && command(isDocumentContainerExpanded(container) ? "收起所在文件夹" : "展开所在文件夹", () => toggleDocumentContainer(container)),
          onAddTags && ids.length > 0 && command("添加标签…", () => onAddTags(ids)),
          single && onOrganizeDocument && command("标签与关系…", () => onOrganizeDocument(doc.id)),
          single && onOpenDocumentHistory && command("历史", () => onOpenDocumentHistory(doc.id)),
          single && onFolderDocumentAction && command("AI 拟题", () => onFolderDocumentAction(doc.folderId, "propose", doc.id), {
            disabled: !canProposeTitle(doc), title: canProposeTitle(doc) ? "使用本机文字模型生成拟定标题" : "适用于有正文、未锁定且尚无拟定标题的未命名文档"
          }),
          onQueueDocuments && ids.length > 0 && command("加入 AI 队列…", () => onQueueDocuments(ids)),
          single && container?.kind !== "aggregate-folder" && onCollectDocument && command("新建文件夹并移入", () => draftFolder({
            parentId: doc.folderId === "inbox" ? null : doc.folderId, near: { id: doc.id, after: false },
            create: name => onCollectDocument(doc.id, name)
          })),
          single && aggregateSnapshot && !aggregateMember && onAutoAssignDocumentToAggregate && command("加入总集（自动分组）", () => onAutoAssignDocumentToAggregate(doc.id)),
          single && branch(aggregateMember ? "移动总集归属" : "加入指定总集子文件夹", aggregateTargets, "搜索总集文件夹"),
          onExportDocuments && ids.length > 0 && command("导出…", () => onExportDocuments(ids))
        ]),
        trash && command(batch ? `将 ${ids.length} 篇移入回收站` : "移入回收站", trash, { danger: true })
      ]);
    }
    if (target.kind === "folder") {
      const folder = folderById.get(target.folderId);
      if (!folder) return null;
      const fixed = isFixedUnorganizedFolder(folder.id);
      const name = fixed ? ROOT_FOLDER_LABEL : folder.name;
      const batchActions = onFolderDocumentAction && ([
        ["propose", "为未命名文档拟定标题"], ["number", "未命名文档按文件夹名＋序号命名"],
        ["date", "未命名文档按文件夹名＋日期命名"], ["empty", "回收空白文档…"]
      ] as const).map(([action, label]) => command(label, () => onFolderDocumentAction(folder.id, action), { danger: action === "empty" }));
      return menu(`${name} 的操作`, name, [
        command(expandedFolderIds.has(folder.id) ? "收起文件夹" : "展开文件夹", () => toggleFolder(folder.id)),
        onOpenFlow && command("一图流（连续阅读）", () => onOpenFlow(folder.id)),
        onCreateDocumentInFolder && command("新建文档", () => onCreateDocumentInFolder(folder.id)),
        !fixed && onCreateFolder && command("新建文件夹", () => draftSubfolder(folder.id)),
        !fixed && onRenameFolder && command("重命名", () => startNameEditing(`folder:${folder.id}`, folder.name)),
        branch("排序方式", [
          ...(onFolderSortModeChange ? sortActions(folder.sortMode, mode => onFolderSortModeChange(folder.id, mode)) : []),
          ...folderPriorityActions("library", folder.id)
        ]),
        branch("更多", [
          onImportFolder && command("导入到这里…", () => onImportFolder(folder.id)),
          onExportScope && command("导出…", () => onExportScope({ kind: "folder", id: folder.id })),
          ...(batchActions ?? [])
        ]),
        !fixed && onDeleteFolder && command("删除文件夹…", () => deleteFolder(folder), { danger: true })
      ]);
    }
    if (!aggregateSnapshot) return null;
    const folder = target.kind === "aggregate-folder" ? aggregateFolderById.get(target.folderId) : null;
    if (target.kind === "aggregate-folder" && !folder) return null;
    const id = folder?.id ?? null;
    const name = folder?.name ?? "总集";
    const sortMode = folder?.sortMode ?? aggregateSnapshot.settings.rootSortMode;
    return menu(folder ? `${name} 的总集操作` : "总集的操作", name, [
      command((folder ? expandedAggregateFolderIds.has(folder.id) : aggregateRootExpanded) ? "收起文件夹" : "展开文件夹",
        () => folder ? toggleAggregateFolder(folder.id) : setAggregateRootExpanded(current => !current)),
      onOpenFlow && command("一图流（连续阅读）", () => onOpenFlow(folder ? aggregateFolderViewId(folder.id) : AGGREGATE_ROOT_VIEW_ID)),
      !folder && onCreateAggregateFolder && command("新建默认子文件夹", () => onCreateAggregateFolder(null, null)),
      onCreateAggregateFolder && command(folder ? "新建子文件夹…" : "新建并命名…", async () => {
        const next = await askText({ title: folder ? `在「${name}」下新建文件夹` : "新建总集子文件夹", confirm: "新建" });
        if (next) return onCreateAggregateFolder(next, id);
      }),
      folder && onRenameAggregateFolder && command("重命名…", () => startNameEditing(`aggregate:${folder.id}`, name)),
      branch("排序方式", [
        ...(onAggregateSortModeChange ? sortActions(sortMode, mode => onAggregateSortModeChange(id, mode)) : []),
        ...(folder ? folderPriorityActions("aggregate", folder.id) : [])
      ]),
      branch("更多", [
        onExportScope && command("导出…", () => onExportScope({ kind: "aggregate", id })),
        folder && onMergeAggregateFolders && command("合并总集子文件夹…", () => onMergeAggregateFolders(folder.id)),
        !folder && onSetAggregateCapacity && command(`设置自动容量…（当前 ${aggregateSnapshot.settings.capacityLimit}）`, async () => {
          const value = await askText({ title: "每个总集子文件夹最多放几篇？", initial: String(aggregateSnapshot.settings.capacityLimit),
            check: text => /^\d+$/.test(text) && +text >= 1 && +text <= 10000 ? null : "请输入 1 到 10000 之间的整数" });
          if (value) return onSetAggregateCapacity(Number(value));
        })
      ]),
      folder && onDeleteAggregateFolder && command("删除文件夹…", async () => {
        if (await ask({ title: `删除总集子文件夹「${name}」？`, detail: "其中的文档会转到新的总集子文件夹。", confirm: "删除", danger: true })) return onDeleteAggregateFolder(folder.id);
      }, { danger: true })
    ]);
  }
  return (
    <aside
      className={`sidebar${flowMode ? " sidebar--flow" : ""}`}
      inert={hidden}
      aria-hidden={hidden}
      aria-label="想法目录"
      aria-keyshortcuts="Control+Z"
      tabIndex={-1}
      onPointerDown={(event) => {
        if (!shouldFocusSidebarFromPointer(event.button, event.target as HTMLElement)) return;
        event.currentTarget.focus({ preventScroll: true });
      }}
    >
      <div className="sidebar__fixed-header" onContextMenu={(event) => openRegionContextMenu(event, "all")}>
        {searchExpanded ? (
          <div className="sidebar-search-row">
          <div className="search-box sidebar-search-box" role="search">
            <button type="button" className="search-box__leave" aria-label="收起搜索" title="返回目录"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => { if (query) clearQuery(); setSearchExpanded(false); }}><Icon name="chevronLeft" /></button>
            <input
              ref={searchInputRef}
              autoFocus
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onFocus={onSearchInputFocus}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (searching && (event.key === "ArrowDown" || event.key === "Enter")) {
                  const first = resultRows()[0];
                  if (first) { event.preventDefault(); if (event.key === "Enter") first.click(); else first.focus(); }
                  return;
                }
                if (event.key !== "Escape") return;
                event.preventDefault();
                if (query) clearQuery();
                else setSearchExpanded(false);
              }}
              placeholder="输入要查找的内容…"
              aria-label="搜索文档"
              aria-describedby={searchScopeId}
            />
            {query && <button type="button" className="search-box__clear" aria-label="清除搜索" title="清除搜索（Esc）"
              onMouseDown={(event) => event.preventDefault()} onClick={clearQuery}><Icon name="close" size={14} /></button>}
          </div>
          <button type="button" className="sidebar-search-row__new" aria-label="新建文档"
            title={`新建文档（${shortcutPreferences.newDocument}）`} onClick={onQuickCapture}><Icon name="plus" /></button>
          </div>
        ) : (
          <div className="sidebar-primary-actions" aria-label="常用操作">
            <button
              type="button"
              className="sidebar-primary-actions__search"
              aria-label="搜索"
              title={`在左栏搜索按 ${shortcutPreferences.focusSearch}`}
              onClick={onOpenPalette ?? (() => setSearchExpanded(true))}
            >
              <Icon name="search" />搜索{onOpenPalette && shortcutPreferences.commandPalette && <kbd>{shortcutPreferences.commandPalette}</kbd>}
            </button>
            <div className="sidebar-new">
              <button type="button" className="sidebar-primary-actions__new" aria-label="新建文档"
                title={`新建文档（${shortcutPreferences.newDocument}）`} onClick={onQuickCapture}><Icon name="plus" size={18} /></button>
              <button type="button" className="sidebar-new__more" aria-label="新建文件夹或导入" title="新建文件夹或导入"
                aria-haspopup="menu" aria-expanded={!!newMenu} onClick={event => {
                  const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
                  setNewMenu({ x: bounds.left, y: bounds.bottom + 4 });
                }}><Icon name="chevronDown" size={12} /></button>
            </div>
            {newMenu && createPortal(<ContextActionMenu label="新建" className="is-on-sidebar" position={newMenu} onClose={() => setNewMenu(null)} actions={[
              command("新建文档", () => onQuickCapture?.()),
              onCreateFolder && command("新建文件夹", () => draftSubfolder(activeStoredFolder?.id ?? null)),
              onOpenImport && command("导入…", onOpenImport)
            ]} />, sidebarBodyRef.current?.closest(".app-shell") ?? window.document.body)}
          </div>
        )}
        {searchExpanded && <>
          <div className="sidebar-search-options">
            <select aria-label="搜索范围" value={searchWholeLibrary ? "library" : "here"}
              onChange={event => onSearchWholeLibraryChange?.(event.target.value === "library")}>
              <option value="library">全库</option><option value="here">{searchScopeName}</option>
            </select>
            <select aria-label="搜索字段" value={searchFields}
              onChange={event => onSearchFieldsChange?.(event.target.value as DocumentSearchFields)}>
              <option value="all">全部内容</option><option value="title">标题</option><option value="body">正文</option>
            </select>
            {onFuzzySearchChange && <label title="也找意思相近的，用本机模型">
              <input type="checkbox" checked={fuzzySearchEnabled} onChange={event => onFuzzySearchChange(event.target.checked)} />按意思</label>}
          </div>
          {fuzzySearchEnabled && fuzzySearchHint && <div className="sidebar-search-index-status" role="status">
            <span>{fuzzySearchHint}</span>
            {onConfigureFuzzySearch && <button className="sidebar-search-index" type="button"
              onClick={onConfigureFuzzySearch}>设置本机模型与索引</button>}
          </div>}
          <div className="sidebar-search-scope is-implied" id={searchScopeId}>
            <span>查找范围</span><strong title={searchScopeLabel}>{searchScopeLabel}</strong>
          </div>
          {!searchWholeLibrary && <div className="sidebar-search-feedback">
            <span role="status">{noSearchMatches ? "此范围内没有匹配文档" : searching &&
              (searchPending ? searchStatus ?? "正在查找…" : `匹配 ${currentViewDocuments.length} 篇`)}</span>
            {noSearchMatches && onSearchWholeLibraryChange && <button type="button" onClick={() => {
              onSearchWholeLibraryChange(true);
              searchInputRef.current?.focus({ preventScroll: true });
            }}>搜全库</button>}
            {collapsedLocalFolder && <button type="button" onClick={() => setLocalReveal({
              id: currentViewDocuments[0].id, kind: "document", space: "library", requestId: crypto.randomUUID()
            })}>展开查看</button>}
          </div>}
          {searching && !searchWholeLibrary && !searchPending && searchFields === "all" && searchStatus &&
            searchStatus !== "关键词检索" && <div className="sidebar-search-scope" role="status">{searchStatus}</div>}
        </>}
      </div>

      {!searchExpanded && <div className="sidebar-sections" role="tablist" aria-label="目录内容">
        {sections.map(([id, label]) => <button type="button" key={id} role="tab" aria-selected={shownSection === id} tabIndex={shownSection === id ? 0 : -1}
          onKeyDown={event => {
            const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0, next = step && sections[sections.findIndex(item => item[0] === id) + step];
            if (!next) return;
            event.preventDefault(); showSection(next[0]);
            (event.currentTarget.parentElement?.children[sections.indexOf(next)] as HTMLElement | undefined)?.focus();
          }} onClick={() => showSection(id)}>{label}</button>)}
      </div>}
      {pinnedDocuments.length > 0 && shownSection === "library" && !searchExpanded && <section className="sidebar-pinned sidebar-region" aria-label="置顶" title="置顶"
        onContextMenu={(event) => openRegionContextMenu(event, "library")}>
        <div className="sidebar-label"><span>置顶</span></div>
        <div className="sidebar-filter-results">
          {pinnedDocuments.map(doc => renderDocumentRow(doc, 1, false, `pinned:${doc.id}`, false, PINNED_LIST_ID))}
        </div>
      </section>}

      <div ref={sidebarBodyRef} className="sidebar__scroll-body" data-testid="sidebar-scroll-body"
        onWheel={() => { pendingTreeScroll.current = 0; }}
        onPointerDown={() => { pendingTreeScroll.current = 0; }}
        onScroll={event => {
          if (shownSection !== "library") return;
          if (!searching && !pendingTreeScroll.current) {
            treeScrollTopRef.current = event.currentTarget.scrollTop;
            expansionSession?.rememberScrollTop(treeScrollTopRef.current);
          }
          else if (searching && !flatSearch) localSearchScrollTopRef.current = event.currentTarget.scrollTop;
        }}
        onContextMenu={(event) => openRegionContextMenu(event, flatSearch ? "all" : shownSection)}
        onKeyDown={event => {
          // Up and down walk the rows, left and right fold; at the top of a search the field takes over.
          if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
          const row = event.target as HTMLElement, rows = walkableRows(event.currentTarget, searching ? resultRows() : null), index = rows.indexOf(row);
          if (index < 0) return;
          const open = row.getAttribute("aria-expanded"), step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
          if (event.key === "ArrowRight" && open === "false" || event.key === "ArrowLeft" && open === "true") row.click();
          else if (event.key === "ArrowRight" && open === "true") rows[index + 1]?.focus();
          else if (event.key === "ArrowLeft") rows.slice(0, index).reverse().find(item => item.hasAttribute("aria-expanded") && rowIndent(item) < rowIndent(row))?.focus();
          else if (step) (rows[index + step] ?? (step < 0 && searching ? searchInputRef.current : null))?.focus();
          else return;
          event.preventDefault();
        }}
      >
        {flatSearch && <section className="sidebar-search-results" aria-label="全库搜索结果">
          <p className="sidebar-hint" role="status">{searchStatus && searchStatus !== "关键词检索" && `${searchStatus} · `}{searchResults.length} 篇</p>
          {searchResults.map(doc =>
            renderDocumentRow(doc, 0, false, `search:${doc.id}`, true))}
          {noSearchMatches && <p className="sidebar-hint">整个想法库中没有匹配文档</p>}
        </section>}
        <div hidden={flatSearch}>
        <nav className="sidebar-recent sidebar-region" aria-label="最近" hidden={shownSection !== "recent"}
          onContextMenu={(event) => openRegionContextMenu(event, "recent")}>
          {searching && activeFolderId === RECENT_FOLDER_ID ? renderFilterResults("__recent__", currentViewDocuments, RECENT_FOLDER_ID, 40)
            : recentDays.map(day => <Fragment key={day.label}>
              <div className="sidebar-label"><span>{day.label}</span></div>
              <div className="sidebar-filter-results">
                {day.documents.map(doc => renderDocumentRow(doc, 0, false, `__recent__:${doc.id}`, true, RECENT_FOLDER_ID, true))}
              </div>
            </Fragment>)}
          {!searching && recentDays.length === 0 && <p className="sidebar-tree__empty">这几天没有写过东西</p>}
        </nav>

        <section
          className="sidebar-library sidebar-region"
          aria-label="想法库文件树"
          hidden={shownSection !== "library"}
          onContextMenu={(event) => openRegionContextMenu(event, "library")}
        >
          {quickPairRow && !searching && <PairSidebarRow key={quickPairRow.documents.map(doc => doc.id).join(":")}
            {...quickPairRow} showDraftTitles={showDraftTitles} />}
          <div
            ref={treeListRef}
            className="sidebar-tree"
            data-testid="sidebar-tree"
            style={{ height: `${treeVirtualizer.getTotalSize()}px` }}
          >
            {treeVirtualizer.getVirtualItems().map((virtualItem) => {
              const node = treePresence.rows[virtualItem.index];
              const offset = virtualItem.start - treeScrollMargin;
              let content;
              if (node.kind === "document") {
                content = renderDocumentRow(node.document, node.depth, node.canReorder);
              } else if (node.kind === "document-toggle") {
                content = (
                  <button
                    type="button"
                    className="sidebar-tree__expand-documents"
                    style={{ paddingLeft: `${16 + node.depth * 14}px` }}
                    onClick={() => toggleDocumentGroup(node.folderId)}
                  >
                    {`展开全部 ${node.totalCount} 篇`}
                  </button>
                );
              } else if (node.kind === "folder-draft") {
                content = <FolderDraftRow depth={node.depth} onSubmit={name => void submitFolderDraft(name)} onCancel={() => setFolderDraft(null)} />;
              } else {
                const { folder, depth, children } = node.branch;
                const expanded = expandedFolderIds.has(folder.id);
                const folderName = folder.id === "inbox" ? ROOT_FOLDER_LABEL : folder.name;
                const item: TreeReorderItem = { kind: "folder", id: folder.id, parentId: folder.parentId };
                const dragEnabled = !isFixedUnorganizedFolder(folder.id) &&
                  node.canReorder &&
                  Boolean(onMoveTreeItem || onReorderFolder) &&
                  !selectionMode &&
                  !reorderBusy &&
                  !query.trim();
                const isDragging = draggedItem?.kind === "folder" && draggedItem.id === folder.id;
                const isDropTarget = dropTarget?.kind === "folder" && dropTarget.id === folder.id;
                content = (
                  <div
                    data-reorder-kind="folder"
                    data-reorder-id={folder.id}
                    data-reorder-parent-id={treeReorderParentToken(folder.parentId)}
                    data-reorder-disabled={!dragEnabled}
                    data-reorder-drag-disabled={!dragEnabled}
                    data-reorder-drop-disabled={reorderBusy || Boolean(query.trim())}
                    data-reorder-accepts-inside={folder.id === "inbox" ? "document" : "both"}
                    data-reorder-parent-accepts={folder.parentId === null ? "folder" : "both"}
                    className={`folder-entry sidebar-tree__folder${isDropTarget ? ` is-drop-${dropTarget.placement}` : ""}${isDragging ? " is-dragging" : ""}`}
                    style={{ paddingLeft: `${depth * 14}px`, "--tree-indent": `${depth * 14}px` } as React.CSSProperties}
                    onPointerDown={dragEnabled ? (event) => startPointerReorder(event, item) : undefined}
                    onClickCapture={suppressPostDragClick}
                    onContextMenu={(event) => openFolderContextMenu(event, folder.id)}
                  >
                    {nameEditing?.drafts.has(`folder:${folder.id}`) ? nameEditor(`folder:${folder.id}`, folderName) : <button
                      type="button"
                      className={`folder-row${activeFolderId === folder.id ? " is-active" : ""}`}
                      aria-label={`${folderName}，${expanded ? "已展开" : "已收起"}`}
                      aria-expanded={expanded}
                      onClick={() => browse(folder.id, () => toggleFolder(folder.id))}
                    >
                      <span className="folder-row__rail" style={{ background: folderColors.get(folder.id) ?? folder.accent }} />
                      <span>{folderName}</span>
                      <span className="folder-row__count" title="包含子文件夹的有效文档">{ordinaryDocumentCounts.get(folder.id) ?? 0}</span>
                    </button>}
                    {!nameEditing?.drafts.has(`folder:${folder.id}`) && flowButton(folder.id, folderName)}
                    {children.length > 0 && <span className="folder-entry__child-count" aria-hidden="true" />}
                  </div>
                );
              }
              return (
                <div
                  ref={treeVirtualizer.measureElement}
                  key={node.key}
                  data-index={virtualItem.index}
                  className={`sidebar-tree__virtual-row sidebar-tree__virtual-row--${node.kind}`}
                  inert={!treePresence.targetKeys.has(node.key)}
                  aria-hidden={!treePresence.targetKeys.has(node.key)}
                  style={{ transform: `translateY(${offset}px)`,
                    height: treePresence.factors.has(node.key) ? treeRowHeight(virtualItem.index) : undefined,
                    overflow: treePresence.factors.has(node.key) ? "clip" : undefined }}
                >
                  <div className="sidebar-collapse__content">{content}</div>
                </div>
              );
            })}
          </div>

          {treeNodes.length === 0 && (
            <p className="sidebar-tree__empty">还没有可显示的文档或文件夹</p>
          )}

        </section>

          {aggregateSnapshot && (
            <div
              ref={aggregateTreeRef}
              className="sidebar-aggregate-tree sidebar-region"
              aria-label="总集文件树"
              hidden={shownSection !== "library"}
              onContextMenu={(event) => openRegionContextMenu(event, "aggregate")}
            >
              <div
                data-reorder-kind="folder"
                data-reorder-id={AGGREGATE_ROOT_VIEW_ID}
                data-reorder-parent-id={treeReorderParentToken(null)}
                data-reorder-disabled="true"
                data-reorder-drag-disabled="true"
                data-reorder-drop-disabled={reorderBusy || Boolean(query.trim())}
                data-reorder-accepts-inside="folder"
                data-reorder-parent-accepts="none"
                className={`folder-entry sidebar-tree__folder sidebar-tree__folder--aggregate-root${aggregateDropTarget?.id === AGGREGATE_ROOT_VIEW_ID ? ` is-drop-${aggregateDropTarget.placement}` : ""}`}
                onClickCapture={suppressPostAggregateDragClick}
                onContextMenu={(event) => openAggregateContextMenu(event, null)}
              >
                <button
                  type="button"
                  className={`folder-row${activeFolderId === AGGREGATE_ROOT_VIEW_ID ? " is-active" : ""}`}
                  aria-label={`总集，${aggregateRootExpanded ? "已展开" : "已收起"}`}
                  aria-expanded={aggregateRootExpanded}
                  onClick={() => browse(AGGREGATE_ROOT_VIEW_ID, () => setAggregateRootExpanded(current => !current))}
                >
                  <span className="folder-row__rail" />
                  <span>总集</span>
                  <span className="folder-row__count">
                    {aggregateSnapshot.memberships.filter(({ documentId }) => documentById.has(documentId)).length}
                  </span>
                </button>
              </div>
              <SidebarCollapse open={aggregateRootExpanded} enabled={expansionReady}>
                <div className="sidebar-aggregate-tree__contents">
                  {aggregateFolderTree.map(renderAggregateFolder)}
                  {aggregateFolderTree.length === 0 && <p className="sidebar-tree__empty sidebar-tree__empty--aggregate">
                    总集会自动收入文档，也可以自己分类
                    {onCreateAggregateFolder && <button type="button" className="sidebar-inline-action" onClick={() => void onCreateAggregateFolder(null, null)}>新建文件夹</button>}
                  </p>}
                </div>
              </SidebarCollapse>
            </div>
          )}

        {(tagCounts.length > 0 || onManageTags) && (
          <nav
            className="tag-filter-list sidebar-region"
            aria-label="标签筛选"
            hidden={shownSection !== "tags"}
            onContextMenu={(event) => openRegionContextMenu(event, "tags")}
          >
            {tagCounts.map(([tag, count]) => {
              const viewId = tagViewId(tag);
              const active = activeFolderId === viewId;
              const expanded = expandedTagViewIds.has(viewId);
              return (
                <div className="tag-filter-entry" key={tag} data-tag-view={viewId}>
                  <button
                    type="button"
                    className={`folder-row tag-filter-row${active ? " is-active" : ""}`}
                    aria-label={`${tag}，${expanded ? "已展开" : "已收起"}`}
                    aria-expanded={expanded}
                    onContextMenu={(event) => openTagContextMenu(event, tag)}
                    onClick={() => browse(viewId, () => toggleTagView(viewId))}
                  >
                    <span className="folder-row__rail" />
                    <span>#{tag}</span>
                    <span className="folder-row__count">{count}</span>
                  </button>
                  {flowButton(viewId, `#${tag}`)}
                  <SidebarCollapse open={expanded} enabled={expansionReady}>
                    {renderFilterResults(viewId, searching ? active ? currentViewDocuments : []
                      : filterDocumentsForView(documents, viewId, "", undefined, folders), viewId)}
                  </SidebarCollapse>
                </div>
              );
            })}
          </nav>
        )}

        </div>
      </div>

      <footer className="sidebar__footer">
        <button type="button" className="icon-button" aria-label="打开回收站" aria-pressed={!!trashOpen} title="回收站" onClick={onOpenTrash}><Icon name="trash" size={17} /></button>
        {footerTools}
      </footer>

      {contextMenu && createPortal(renderContextMenu(contextMenu), sidebarBodyRef.current?.closest(".app-shell") ?? window.document.body)}
    </aside>
  );
}
