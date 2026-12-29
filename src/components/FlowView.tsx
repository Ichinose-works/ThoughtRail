import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { createPortal } from "react-dom";
import { EditorView } from "@codemirror/view";
import { foldedRanges } from "@codemirror/language";
import { FileReferenceMenu } from "./FileReferenceMenu";
import type { FlowOverviewMode } from "../utils/editorDisplayPreferences";
import { imageHeightLimit, knownImageDimensions, sameImageHeightLimit } from "../utils/imageDimensions";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { resolveEditorReveal } from "../utils/library";
import { abandonSearchJump, isSearchTarget, landSearchHit, unmarkSearchHit } from "../searchHit";
import { estimateDocumentHeight } from "../data/mock";
import { DocumentLabels } from "./DocumentLabels";
import { command, ContextActionMenu } from "./ContextActionMenu";
import { Icon } from "./Icon";
import { usePointerDocumentReorder } from "../hooks/usePointerDocumentReorder";
import type {
  DocumentSortMode,
  EditorRevealRequest,
  FlowViewAnchor,
  ImageAsset,
  ThoughtDocument
} from "../types";
import {
  buildFlowOverviewSegments,
  buildFlowLayoutOverviewSegments,
  closestFlowDocumentIndex,
  flowOverviewMarkers,
  flowAnchorFromItems,
  scrollTopForFlowAnchor
} from "../utils/flow";
import type { DropPlacement } from "../utils/sorting";
import { calculateTextStatistics } from "../utils/textStatistics";
import { MarkdownEditor } from "./MarkdownEditor";
import { focusBodyBlankArea } from "../utils/editorFocus";
import { SaveStatusIndicator } from "./SaveStatusIndicator";
import type { DocumentSaveStatus } from "../types";
import { InlineTitleEditor } from "./InlineTitleEditor";
import type { TitleDraftController } from "../hooks/useTitleDrafts";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { captureEditorScrollAnchor, editorWithin, IMAGE_LAYOUT_EVENT, IMAGE_LAYOUT_START_EVENT, restoreEditorScrollAnchor, type ImageLayoutChange } from "../utils/editorScrollAnchor";
import { parseThoughtRailImageReferences } from "../utils/images";
import { labelsInEdit } from "../services/labelEdits";
import { DEFAULT_FLOW_TEXT_GEOMETRY, estimateFlowLayoutHeight } from "../utils/flowLayout";

export interface FlowNavigationRequest {
  documentId: string;
  requestId: string;
  readingAnchor?: import("../types").EditorScrollAnchor;
  focusEditor?: boolean;
}

interface FlowViewProps {
  quickPair?: boolean;
  /** Which side columns stand open. Any change moves the text sideways, never away from what is being read. */
  openColumns?: string;
  overviewMode?: FlowOverviewMode;
  onOverviewModeChange?: (mode: FlowOverviewMode) => void;
  documents: ThoughtDocument[];
  viewKey: string;
  activeDocumentId: string | null;
  titleEditing?: TitleDraftController;
  onEditTitle?: (documentId: string) => void;
  onOpenHistory?: (documentId: string) => void;
  onOrganize?: (documentId: string) => void;
  onOpenAlone?: (documentId: string) => void;
  onSaveTags?: (documentId: string, tags: string[], base: readonly string[]) => Promise<boolean>;
  knownTags?: readonly string[];
  onOpenTag?: (tag: string) => void;
  searchHitDocumentIds?: readonly string[];
  persistent?: boolean;
  saveStatus?: DocumentSaveStatus;
  temporaryDraftIndicator?: boolean;
  temporaryDraftPath?: string;
  alwaysShowDocumentPath?: boolean;
  imageAssets?: readonly ImageAsset[];
  imagePreviewHeightPercent?: number;
  onImportImage?: (file: File) => Promise<ImageAsset>;
  shortcuts?: ShortcutPreferences;
  highlightMatchingSelection?: boolean;
  autoCompletion?: boolean;
  wordCountVisible?: boolean;
  onFontScaleStep?: (direction: -1 | 1) => void;
  onActivate: (documentId: string) => void;
  onViewportChange?: (documentId: string) => void;
  initialFlowAnchor?: FlowViewAnchor | null;
  onFlowAnchorChange?: (anchor: FlowViewAnchor) => void;
  onChange: (documentId: string, body: string) => void;
  sortMode?: DocumentSortMode;
  manualSortingAvailable?: boolean;
  reorderBusy?: boolean;
  reorderModeActive?: boolean;
  sortError?: string | null;
  onReorder?: (
    draggedDocumentId: string,
    targetDocumentId: string,
    placement: DropPlacement
  ) => void;
  emptyState?: ReactNode;
  onViewStateChange?: (
    documentId: string,
    patch: Partial<Pick<ThoughtDocument["viewState"], "anchor" | "head">>
  ) => void;
  searchPanel?: ReactNode;
  searchRevealRequest?: EditorRevealRequest | null;
  navigationRequest?: FlowNavigationRequest | null;
  searchReplaceBusy?: boolean;
  /** Names the page above its first draft. */
  head?: { name: string; sorting?: FlowSorting };
  /** Opened as a place to read, not from a draft in it: begins at the top unless it was left somewhere. */
  startAtTop?: boolean;
}

const FLOW_CARD_GAP = 12, FLOW_HEAD_HEIGHT = 64;

export const FLOW_SORT_LABELS: Record<DocumentSortMode, string> = {
  manual: "手动顺序", updated: "最近修改", created: "创建时间", title: "标题"
};

export interface FlowSorting {
  mode: DocumentSortMode;
  /** Whether the manual order can be shown, and whether it can be changed here. */
  manualSelectable: boolean;
  manualAvailable: boolean;
  reordering: boolean;
  busy: boolean;
  onChange: (mode: DocumentSortMode) => void;
  onReorderingChange: (active: boolean) => void;
}

/** A place being read as one page, on a tab of its own. */
export function FlowTab({ name, active, onActivate, onClose }: { name: string; active: boolean; onActivate: () => void; onClose: () => void }) {
  return <div className={`tab tab--flow${active ? " is-active" : ""}`}>
    <button type="button" role="tab" className="tab__activate" aria-selected={active} aria-label={`一图流：${name}`} title={`一图流：${name}`} onClick={onActivate}>
      <Icon name="stack" size={15} /><span className="tab__title">{name}</span></button>
    <span className="tab__tools"><button type="button" className="tab__close" aria-label={`关闭一图流 ${name}`} title="关闭" onClick={onClose}><Icon name="close" size={14} /></button></span>
  </div>;
}

/** What the page is made of, above its first draft; its order is set here. */
export function FlowHead({ name, summary, sorting }: { name: string; summary: string; sorting?: FlowSorting }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  return <header className="flow-head">
    <h1 title={name}>{name}</h1><span>{summary}</span>
    {sorting && <button ref={trigger} type="button" aria-label="排序方式" aria-haspopup="menu" aria-expanded={!!menu} disabled={sorting.busy} onClick={() => {
      const bounds = trigger.current!.getBoundingClientRect();
      setMenu({ x: bounds.left, y: bounds.bottom + 4 });
    }}>{FLOW_SORT_LABELS[sorting.mode]}<Icon name="chevronDown" size={12} /></button>}
    {sorting?.reordering && <button type="button" className="flow-head__done" onClick={() => sorting.onReorderingChange(false)}>完成排序</button>}
    {menu && sorting && createPortal(<ContextActionMenu label="一图流排序方式" position={menu} onClose={() => setMenu(null)} actions={[
      ...(Object.keys(FLOW_SORT_LABELS) as DocumentSortMode[]).map(mode => command(FLOW_SORT_LABELS[mode], () => sorting.onChange(mode),
        { radio: true, checked: mode === sorting.mode, disabled: mode === "manual" && !sorting.manualSelectable })),
      !sorting.reordering && command("拖动调整顺序", () => sorting.onReorderingChange(true), { disabled: !sorting.manualAvailable })
    ]} />, trigger.current?.closest(".app-shell") ?? document.body)}
  </header>;
}

export function FlowView({
  quickPair = false,
  head,
  startAtTop = false,
  openColumns = "",
  overviewMode = "compressed",
  onOverviewModeChange,
  documents,
  viewKey,
  activeDocumentId,
  persistent = false,
  saveStatus,
  temporaryDraftIndicator = false,
  temporaryDraftPath,
  alwaysShowDocumentPath = false,
  titleEditing,
  onEditTitle,
  onOpenHistory,
  onOrganize,
  onOpenAlone,
  onSaveTags,
  knownTags,
  onOpenTag,
  searchHitDocumentIds = [],
  imageAssets,
  imagePreviewHeightPercent,
  onImportImage,
  shortcuts,
  highlightMatchingSelection,
  autoCompletion,
  wordCountVisible = true,
  onFontScaleStep,
  onActivate,
  onViewportChange,
  initialFlowAnchor = null,
  onFlowAnchorChange,
  onChange,
  sortMode = "manual",
  manualSortingAvailable = false,
  reorderBusy = false,
  reorderModeActive = false,
  sortError = null,
  onReorder,
  emptyState,
  onViewStateChange,
  searchPanel,
  searchRevealRequest = null,
  navigationRequest = null,
  searchReplaceBusy = false
}: FlowViewProps) {
  const displayTitle = useDocumentTitleDisplay();
  const scrollRef = useRef<HTMLDivElement>(null);
  const endSpaceRef = useRef<HTMLDivElement>(null);
  const endSpaceHeight = useRef(0);
  const explicitTargetRef = useRef<string | null>(null);
  const pointerTargetRef = useRef<string | null>(null);
  const navigationFrame = useRef(0);
  const [navigationIndex, setNavigationIndex] = useState(-1);
  const previousColumns = useRef(openColumns);
  const columnLayoutActive = useRef(false);
  const [layoutPinnedIndices, setLayoutPinnedIndices] = useState<number[]>([]);
  const lastViewportDocumentRef = useRef<string | null>(null);
  const restoringAnchorRef = useRef(false);
  const currentFlowAnchorRef = useRef(initialFlowAnchor);
  const imageRestoreFrame = useRef(0);
  const thumbDragging = useRef(false);
  const textGeometry = useRef(DEFAULT_FLOW_TEXT_GEOMETRY);
  const measuredCards = useRef(new Map<string, { signature: string; height: number }>());
  const assetsById = useMemo(() => new Map(imageAssets?.map(asset => [asset.id, asset])), [imageAssets]);
  const wordCountCacheRef = useRef(new Map<string, { body: string; count: number }>());
  const [overviewViewport, setOverviewViewport] = useState({ top: 0, height: 100 });
  const [overviewMenu, setOverviewMenu] = useState<{ x: number; y: number } | null>(null);
  const titleRevealRequest = titleEditing?.revealRequest;
  const [settledTitleRequestId, setSettledTitleRequestId] = useState<number | null>(null);
  const pendingTitleIndex = titleRevealRequest &&
    titleEditing?.drafts.has(titleRevealRequest.documentId) &&
    settledTitleRequestId !== titleRevealRequest.requestId
      ? documents.findIndex(({ id }) => id === titleRevealRequest.documentId) : -1;
  const titleAwareRange = useCallback((range: Range) => {
    const indices = defaultRangeExtractor(range);
    // Keep only the navigation target mounted until measured scroll positioning settles.
    // Once focused, normal virtualization resumes and the window retains any later draft.
    // A card whose labels are being edited stays too: they are kept nowhere else.
    const editing = labelsInEdit(), edited = editing.size ? documents.flatMap(({ id }, index) => editing.has(id) ? [index] : []) : [];
    for (const index of [...layoutPinnedIndices, pendingTitleIndex, navigationIndex, ...edited]) {
      if (index >= 0 && index < range.count && !indices.includes(index)) indices.push(index);
    }
    return indices.sort((a, b) => a - b);
  }, [documents, pendingTitleIndex, layoutPinnedIndices, navigationIndex]);

  // Cards keep the same air above them at the top of the page and after a jump.
  const cardMargin = quickPair ? 0 : FLOW_CARD_GAP;
  const headHeight = head && !quickPair ? FLOW_HEAD_HEIGHT : 0;
  const virtualizer = useVirtualizer({
    count: documents.length,
    gap: quickPair ? 18 : FLOW_CARD_GAP,
    paddingStart: cardMargin + headHeight,
    scrollPaddingStart: cardMargin,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => estimateFlowLayoutHeight(documents[index].body, assetsById, textGeometry.current),
    overscan: 4,
    measureElement: element => {
      const editor = element.querySelector<HTMLElement>(".cm-editor");
      const view = editor && EditorView.findFromDOM(editor);
      const doc = documents[Number(element.getAttribute("data-index"))];
      if (!doc) return element.getBoundingClientRect().height;
      // The React ref fires before the editor's mount effect. An empty shell is
      // not a newly measured document and must not replace the cached height.
      if (!view) return measuredCards.current.get(doc.id)?.height ??
        estimateFlowLayoutHeight(doc.body, assetsById, textGeometry.current);
      const style = getComputedStyle(view.contentDOM);
      const folds: number[] = [];
      foldedRanges(view.state).between(0, view.state.doc.length, (from, to) => { folds.push(from, to); });
      const signature = JSON.stringify([doc.body, element.clientWidth, style.fontFamily, style.fontSize,
        style.lineHeight, style.letterSpacing, folds, textGeometry.current.imageHeightLimit,
        parseThoughtRailImageReferences(doc.body).map(image => {
          const asset = assetsById.get(image.assetId); return asset ? [asset.sha256, knownImageDimensions(asset)] : image.assetId;
        })]);
      const cached = measuredCards.current.get(doc.id);
      // CodeMirror uses provisional line-gap heights while an editor is outside
      // its viewport. Do not replace an unchanged card's known size with them.
      if (cached?.signature === signature && !view.inView) return cached.height;
      const height = element.getBoundingClientRect().height;
      measuredCards.current.set(doc.id, { signature, height });
      return height;
    },
    rangeExtractor: titleAwareRange,
    getItemKey: (index) => documents[index].id
  });

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const update = () => {
      const content = element.querySelector<HTMLElement>(".cm-content");
      const previous = textGeometry.current;
      const previousEndSpace = endSpaceHeight.current;
      endSpaceHeight.current = endSpaceRef.current?.getBoundingClientRect().height ?? 0;
      const style = content && getComputedStyle(content);
      const limit = imageHeightLimit(element.clientHeight || window.innerHeight, imagePreviewHeightPercent);
      textGeometry.current = { width: content?.clientWidth || previous.width, fontSize: parseFloat(style?.fontSize ?? "") || previous.fontSize,
        lineHeight: parseFloat(style?.lineHeight ?? "") || previous.lineHeight, letterSpacing: parseFloat(style?.letterSpacing ?? "") || 0,
        imageHeightLimit: sameImageHeightLimit(previous.imageHeightLimit, limit) ? previous.imageHeightLimit : limit };
      if (previous.imageHeightLimit !== textGeometry.current.imageHeightLimit || previous.width !== textGeometry.current.width || previousEndSpace !== endSpaceHeight.current) {
        virtualizer.measure();
        // Recompute from estimates first. Otherwise a card whose height did not change
        // looks up to date, keeps the estimate and is overlapped by the next one.
        virtualizer.getTotalSize();
        for (const card of element.querySelectorAll<HTMLElement>("[data-index]")) virtualizer.measureElement(card);
      }
    };
    update(); const observer = new ResizeObserver(update); observer.observe(element);
    if (endSpaceRef.current) observer.observe(endSpaceRef.current);
    return () => observer.disconnect();
  }, [documents.length, imagePreviewHeightPercent, virtualizer]);

  useEffect(() => {
    const ids = new Set(documents.map(doc => doc.id));
    for (const id of measuredCards.current.keys()) if (!ids.has(id)) measuredCards.current.delete(id);
  }, [documents]);

  const virtualItems = virtualizer.getVirtualItems();
  const documentWordCounts = useMemo(() => {
    const nextCache = new Map<string, { body: string; count: number }>();
    const counts = new Map<string, number>();
    for (const document of documents) {
      const cached = wordCountCacheRef.current.get(document.id);
      const count = cached?.body === document.body
        ? cached.count
        : calculateTextStatistics(document.body).nonWhitespaceGraphemes;
      nextCache.set(document.id, { body: document.body, count });
      counts.set(document.id, count);
    }
    wordCountCacheRef.current = nextCache;
    return counts;
  }, [documents]);
  const totalWords = useMemo(
    () => [...documentWordCounts.values()].reduce((total, count) => total + count, 0),
    [documentWordCounts]
  );
  const compressedSegments = useMemo(
    () => buildFlowOverviewSegments(documents, estimateDocumentHeight, undefined, displayTitle),
    [documents, displayTitle]
  );
  const totalLayoutHeight = virtualizer.getTotalSize();
  const overviewSegments = overviewMode === "proportional"
    ? buildFlowLayoutOverviewSegments(documents, virtualizer.measurementsCache,
      Math.max(totalLayoutHeight + endSpaceHeight.current, scrollRef.current?.clientHeight ?? 0), undefined, displayTitle)
    : compressedSegments;
  const openOverviewMenu = (event: React.MouseEvent, scrollbarOnly = false) => {
    if (!onOverviewModeChange) return;
    if (scrollbarOnly) {
      const element = scrollRef.current; if (!element) return;
      const rect = element.getBoundingClientRect();
      if (event.clientX < rect.left + element.clientWidth || event.clientX > rect.right) return;
    }
    event.preventDefault(); event.stopPropagation();
    setOverviewMenu({ x: event.clientX, y: event.clientY });
  };
  const activeDocumentIndex = useMemo(
    () => documents.findIndex((document) => document.id === activeDocumentId),
    [activeDocumentId, documents]
  );
  const searchHitDocumentIdSet = useMemo(
    () => new Set(searchHitDocumentIds),
    [searchHitDocumentIds]
  );
  const collectionKey = `${viewKey}:${documents.length}:${documents[0]?.id ?? "empty"}:${documents.at(-1)?.id ?? "empty"}`;
  useLayoutEffect(() => () => {
    abandonSearchJump();
    cancelAnimationFrame(navigationFrame.current);
    explicitTargetRef.current = null;
  }, [collectionKey]);

  // Arriving is not reading on: the draft the writer came from stays the open one until the page is scrolled.
  const entered = useRef(false);
  function keepActiveOnEntry() {
    if (entered.current) return;
    entered.current = true;
    const element = scrollRef.current, item = virtualizer.getVirtualItems().find(candidate => documents[candidate.index]?.id === activeDocumentId);
    if (!element || !item || item.end <= element.scrollTop || item.start >= element.scrollTop + element.clientHeight) return;
    const index = closestFlowDocumentIndex(virtualizer.getVirtualItems(), element.scrollTop, element.clientHeight);
    lastViewportDocumentRef.current = index === null ? null : documents[index]?.id ?? null;
  }

  function settleImageAnchor() {
    cancelAnimationFrame(imageRestoreFrame.current);
    let previous = "", stable = 0;
    const settle = () => {
      const element = scrollRef.current, anchor = currentFlowAnchorRef.current;
      if (!element || !anchor || !restoringAnchorRef.current || explicitTargetRef.current) return;
      const view = editorWithin(element, anchor.documentId);
      if (anchor.bodyAnchor && view) restoreEditorScrollAnchor(element, anchor.bodyAnchor, anchor.documentId);
      else {
        const item = virtualizer.getVirtualItems().find(item => documents[item.index]?.id === anchor.documentId);
        if (item) element.scrollTop = scrollTopForFlowAnchor(item.start, anchor.anchorOffset);
      }
      const geometry = `${element.scrollTop}:${element.scrollHeight}:${view?.contentHeight}`;
      stable = geometry === previous ? stable + 1 : 0; previous = geometry;
      if (stable < 2) { imageRestoreFrame.current = requestAnimationFrame(settle); return; }
      // Network completion restarts this measured pass; no duration guesses or busy loop while waiting.
      if (view?.dom.dataset.imagesPending === "true") return;
      restoringAnchorRef.current = false;
      setLayoutPinnedIndices([]);
      keepActiveOnEntry();
      updateViewportState();
    };
    imageRestoreFrame.current = requestAnimationFrame(settle);
  }

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const before = (event: Event) => {
      // A late decode must not restart the anchor restoration cancelled by the
      // user. The native scrollbar owns the offset until its gesture settles.
      if (explicitTargetRef.current || thumbDragging.current || (virtualizer.isScrolling && !restoringAnchorRef.current)) return;
      const detail = (event as CustomEvent<ImageLayoutChange>).detail;
      if (!restoringAnchorRef.current && !detail?.changes) {
        const anchor = flowAnchorFromItems(virtualizer.getVirtualItems(), documents, element.scrollTop);
        if (anchor) currentFlowAnchorRef.current = { ...anchor, bodyAnchor: captureEditorScrollAnchor(element, anchor.documentId) };
      }
      const current = currentFlowAnchorRef.current;
      if (current?.bodyAnchor && detail?.changes && detail.documentId === current.documentId) {
        currentFlowAnchorRef.current = { ...current, bodyAnchor: { ...current.bodyAnchor,
          position: detail.changes.mapPos(Math.min(current.bodyAnchor.position, detail.changes.length), -1) } };
      }
      restoringAnchorRef.current = true;
      const index = documents.findIndex(doc => doc.id === currentFlowAnchorRef.current?.documentId);
      if (index >= 0) setLayoutPinnedIndices(indices => indices.includes(index) ? indices : [...indices, index]);
    };
    const interrupt = () => {
      // Taking over before the page has settled is arriving too: from here on scrolling says which draft is read.
      if (restoringAnchorRef.current) keepActiveOnEntry();
      abandonSearchJump();
      cancelAnimationFrame(navigationFrame.current); explicitTargetRef.current = null; setNavigationIndex(-1);
      cancelAnimationFrame(imageRestoreFrame.current); restoringAnchorRef.current = false; setLayoutPinnedIndices([]);
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const rect = element.getBoundingClientRect();
      if (event.clientX >= rect.left + element.clientWidth && event.clientX <= rect.right) {
        thumbDragging.current = true; interrupt();
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
      }
    };
    const scrollEnd = () => {
      if (!thumbDragging.current) virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
    };
    const pointerUp = () => { thumbDragging.current = false; if (!virtualizer.isScrolling) scrollEnd(); };
    element.addEventListener("pointerdown", pointerDown);
    element.addEventListener("scrollend", scrollEnd);
    window.addEventListener("pointerup", pointerUp);
    window.addEventListener("pointercancel", pointerUp);
    window.addEventListener("blur", pointerUp);
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown", "beforeinput"] as const;
    for (const type of inputs) element.addEventListener(type, interrupt, { passive: true });
    element.addEventListener(IMAGE_LAYOUT_START_EVENT, before);
    element.addEventListener(IMAGE_LAYOUT_EVENT, settleImageAnchor);
    return () => {
      cancelAnimationFrame(imageRestoreFrame.current);
      for (const type of inputs) element.removeEventListener(type, interrupt);
      element.removeEventListener(IMAGE_LAYOUT_START_EVENT, before);
      element.removeEventListener(IMAGE_LAYOUT_EVENT, settleImageAnchor);
      element.removeEventListener("pointerdown", pointerDown);
      element.removeEventListener("scrollend", scrollEnd);
      window.removeEventListener("pointerup", pointerUp);
      window.removeEventListener("pointercancel", pointerUp);
      window.removeEventListener("blur", pointerUp);
      thumbDragging.current = false;
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined;
    };
  }, [collectionKey]);

  useLayoutEffect(() => {
    if (previousColumns.current === openColumns) {
      setLayoutPinnedIndices(current => current.length ? [] : current);
      return;
    }
    previousColumns.current = openColumns;
    const element = scrollRef.current;
    if (!element || restoringAnchorRef.current) return;
    const anchor = flowAnchorFromItems(virtualizer.getVirtualItems(), documents, element.scrollTop);
    const anchorIndex = documents.findIndex(doc => doc.id === anchor?.documentId);
    const focusedId = element.ownerDocument.activeElement?.closest("[data-reorder-document-id]")?.getAttribute("data-reorder-document-id");
    const focusedIndex = documents.findIndex(doc => doc.id === focusedId);
    setLayoutPinnedIndices([anchorIndex, focusedIndex].filter(index => index >= 0));
    columnLayoutActive.current = true;
    const shell = element.closest(".app-shell");
    const duration = shell ? Math.max(0, ...getComputedStyle(shell).transitionDuration.split(",").map(value => (parseFloat(value) || 0) * 1000)) : 0;
    const started = performance.now();
    let frame = 0, stableFrames = 0, previousWidth = element.clientWidth;
    const interrupt = () => {
      cancelAnimationFrame(frame);
      columnLayoutActive.current = false;
      setLayoutPinnedIndices([]);
    };
    const inputs = ["wheel", "touchstart", "pointerdown", "keydown", "beforeinput"] as const;
    for (const event of inputs) element.addEventListener(event, interrupt, { passive: true });
    const settle = (now: number) => {
      const item = virtualizer.getVirtualItems().find(candidate => candidate.index === anchorIndex);
      if (anchor && item) {
        const top = scrollTopForFlowAnchor(item.start, anchor.anchorOffset);
        if (Math.abs(element.scrollTop - top) > .5) element.scrollTop = top;
      }
      const width = element.clientWidth;
      stableFrames = width === previousWidth ? stableFrames + 1 : 0;
      previousWidth = width;
      if ((now - started >= duration + 32 && stableFrames >= 3) || now - started > 1000) {
        // A layout resize is not navigation. Seed the new viewport center without
        // selecting it; the next real scroll continues the existing navigation path.
        const index = closestFlowDocumentIndex(virtualizer.getVirtualItems(), element.scrollTop, element.clientHeight);
        lastViewportDocumentRef.current = index === null ? null : documents[index]?.id ?? null;
        columnLayoutActive.current = false;
        setLayoutPinnedIndices([]);
        updateViewportState();
      } else frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => {
      cancelAnimationFrame(frame);
      columnLayoutActive.current = false;
      for (const event of inputs) element.removeEventListener(event, interrupt);
    };
  }, [openColumns, collectionKey]);

  useEffect(() => {
    lastViewportDocumentRef.current = null;
    entered.current = false;
    setNavigationIndex(-1);
    if (documents.length === 0) {
      setOverviewViewport({ top: 0, height: 100 });
      return;
    }
    const savedAnchorIndex = initialFlowAnchor
      ? documents.findIndex((document) => document.id === initialFlowAnchor.documentId)
      : -1;
    const activeIndex = documents.findIndex((document) => document.id === activeDocumentId);
    const targetIndex = Math.max(0, savedAnchorIndex >= 0 ? savedAnchorIndex : startAtTop ? 0 : activeIndex);
    currentFlowAnchorRef.current = initialFlowAnchor ?? { documentId: documents[targetIndex].id, anchorOffset: targetIndex ? cardMargin : cardMargin + headHeight };
    restoringAnchorRef.current = true;
    let adjustmentFrame: number | null = null;
    const frame = requestAnimationFrame(() => {
      // The first draft comes with the page's own name above it.
      if (targetIndex || savedAnchorIndex >= 0) virtualizer.scrollToIndex(targetIndex, { align: "start" });
      else if (scrollRef.current) scrollRef.current.scrollTop = 0;
      adjustmentFrame = requestAnimationFrame(() => {
        const element = scrollRef.current;
        const item = virtualizer
          .getVirtualItems()
          .find((candidate) => candidate.index === targetIndex);
        if (element && item && savedAnchorIndex >= 0 && initialFlowAnchor) {
          element.scrollTop = scrollTopForFlowAnchor(item.start, initialFlowAnchor.anchorOffset);
        }
        if (initialFlowAnchor?.bodyAnchor || parseThoughtRailImageReferences(documents[targetIndex].body).length) settleImageAnchor();
        else { restoringAnchorRef.current = false; keepActiveOnEntry(); updateViewportState(); }
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (adjustmentFrame !== null) cancelAnimationFrame(adjustmentFrame);
      cancelAnimationFrame(imageRestoreFrame.current);
      restoringAnchorRef.current = false;
    };
  }, [collectionKey]);

  // Explicit F2/context-menu requests reveal a virtual card; ordinary remounts never steal focus.
  useEffect(() => {
    if (!titleRevealRequest || !titleEditing?.drafts.has(titleRevealRequest.documentId)) return;
    const index = documents.findIndex(({ id }) => id === titleRevealRequest.documentId);
    if (index < 0) return;
    cancelAnimationFrame(imageRestoreFrame.current);
    restoringAnchorRef.current = false;
    entered.current = true;
    let frame = 0;
    let previousPosition = "";
    let stableFrames = 0;
    let attempts = 0;
    const settle = () => {
      const element = scrollRef.current;
      if (!element) return;
      const item = virtualizer.getVirtualItems().find((candidate) => candidate.index === index);
      const position = item ? `${item.start}:${item.size}:${element.scrollTop}` : "";
      const headerVisible = item && item.start >= element.scrollTop - 2 &&
        item.start + 40 <= element.scrollTop + element.clientHeight;
      if (!restoringAnchorRef.current && headerVisible && position === previousPosition) stableFrames += 1;
      else stableFrames = 0;
      previousPosition = position;
      if (stableFrames >= 2) {
        setSettledTitleRequestId(titleRevealRequest.requestId);
        return;
      }
      if (!restoringAnchorRef.current && !headerVisible) virtualizer.scrollToIndex(index, { align: "start" });
      // Bounded navigation; an interrupted layout keeps its input for the existing retry entry.
      if (++attempts < 120) frame = requestAnimationFrame(settle);
    };
    frame = requestAnimationFrame(settle);
    return () => cancelAnimationFrame(frame);
  }, [titleRevealRequest?.requestId, viewKey]);

  useEffect(() => {
    if (!searchRevealRequest) return;
    const index = documents.findIndex(
      (document) => document.id === searchRevealRequest.documentId
    );
    if (index < 0) return;
    jumpToDocument(index, searchRevealRequest);
    return () => cancelAnimationFrame(navigationFrame.current);
  }, [searchRevealRequest?.requestId]);

  function updateViewportState() {
    const element = scrollRef.current;
    if (!element) return;
    const scrollHeight = Math.max(1, element.scrollHeight);
    setOverviewViewport({
      top: Math.min(100, (element.scrollTop / scrollHeight) * 100),
      height: Math.min(100, (element.clientHeight / scrollHeight) * 100)
    });

    const index = closestFlowDocumentIndex(
      virtualizer.getVirtualItems(),
      element.scrollTop,
      element.clientHeight
    );
    const documentId = index === null ? null : documents[index]?.id ?? null;
    const editingTitle = element.ownerDocument.activeElement?.closest(".inline-title-editor");
    if (!explicitTargetRef.current && !columnLayoutActive.current && entered.current && !editingTitle && documentId && documentId !== lastViewportDocumentRef.current) {
      lastViewportDocumentRef.current = documentId;
      onViewportChange?.(documentId);
    }
    if (!restoringAnchorRef.current && !columnLayoutActive.current) {
      const anchor = flowAnchorFromItems(
        virtualizer.getVirtualItems(),
        documents,
        element.scrollTop
      );
      if (anchor) {
        const measured = { ...anchor, bodyAnchor: captureEditorScrollAnchor(element, anchor.documentId) };
        currentFlowAnchorRef.current = measured;
        onFlowAnchorChange?.(measured);
      }
    }
  }

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    updateViewportState();
    const observer = new ResizeObserver(updateViewportState);
    observer.observe(element);
    return () => observer.disconnect();
  }, [collectionKey, virtualizer.getTotalSize()]);

  function jumpToDocument(index: number, reveal?: EditorRevealRequest, readingAnchor?: import("../types").EditorScrollAnchor, focusEditor = false) {
    const document = documents[index];
    if (!document) return;
    const focusBeforeJump = scrollRef.current?.ownerDocument.activeElement;
    const searching = reveal !== undefined && isSearchTarget(reveal);
    if (!searching) abandonSearchJump();
    cancelAnimationFrame(imageRestoreFrame.current);
    cancelAnimationFrame(navigationFrame.current);
    restoringAnchorRef.current = false;
    entered.current = true;
    explicitTargetRef.current = document.id;
    setNavigationIndex(index);
    onActivate(document.id);
    let attempts = 0, stable = 0, previous = "";
    const settle = () => {
      const element = scrollRef.current;
      if (!element || explicitTargetRef.current !== document.id) { abandonSearchJump(); return; }
      // The query or range changed, or the panel closed, while this card was being laid out.
      if (searching && !isSearchTarget(reveal)) { explicitTargetRef.current = null; setNavigationIndex(-1); return; }
      const currentIndex = documents.findIndex(doc => doc.id === document.id);
      if (currentIndex < 0) { abandonSearchJump(); return; }
      virtualizer.scrollToIndex(currentIndex, { align: "start" });
      const item = virtualizer.getVirtualItems().find(item => item.index === currentIndex);
      const view = editorWithin(element, document.id);
      const geometry = `${item?.start}:${item?.size}:${element.scrollTop}:${view?.contentHeight}`;
      stable = geometry === previous ? stable + 1 : 0; previous = geometry;
      updateViewportState();
      if (++attempts < 120 && (stable < 4 || !view || view.dom.dataset.imagesPending === "true")) {
        navigationFrame.current = requestAnimationFrame(settle);
      } else {
        setNavigationIndex(-1);
        // Card navigation has finished. Only now reveal the actual match, so a
        // following height correction cannot pull a deep match back to its title.
        if (readingAnchor && view) restoreEditorScrollAnchor(element, readingAnchor, document.id);
        if (focusEditor && view && (element.ownerDocument.activeElement === focusBeforeJump ||
          element.ownerDocument.activeElement === element.ownerDocument.body)) view.focus();
        if (reveal && view) {
          // An explicit return to the sidebar input takes priority over a
          // delayed card mount and must keep subsequent typing in the search.
          const owner = element.ownerDocument;
          const focused = owner.activeElement;
          if (focused?.closest(".sidebar-search-box")) {
            abandonSearchJump();
            explicitTargetRef.current = null;
            return;
          }
          const range = resolveEditorReveal(reveal, view.state.doc.toString());
          if (!range) { abandonSearchJump(); explicitTargetRef.current = null; reveal.onStale?.(); return; }
          const { anchor, head } = range;
          unmarkSearchHit();
          view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(head, { y: "nearest" }) });
          // Stepping from the search panel stays there: the next Enter must find the next
          // match, not replace the one just selected in the body.
          if (focused?.closest(".floating-search-panel")) {
            landSearchHit(view, reveal);
          } else if (focused === focusBeforeJump || focused === owner.body) view.focus();
        }
        abandonSearchJump();
      }
    };
    navigationFrame.current = requestAnimationFrame(settle);
  }

  useEffect(() => () => cancelAnimationFrame(navigationFrame.current), []);

  useEffect(() => {
    if (!navigationRequest) return;
    if (searchRevealRequest?.documentId === navigationRequest.documentId) return;
    const index = documents.findIndex(doc => doc.id === navigationRequest.documentId);
    if (index >= 0) jumpToDocument(index, undefined, navigationRequest.readingAnchor, navigationRequest.focusEditor);
    return () => cancelAnimationFrame(navigationFrame.current);
  }, [navigationRequest?.requestId, viewKey]);

  function jumpFromOverviewBackground(event: React.MouseEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || overviewSegments.length === 0) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const percent = Math.min(100, Math.max(0, ((event.clientY - rect.top) / rect.height) * 100));
    const segment =
      overviewSegments.find(
        (candidate) =>
          percent >= candidate.topPercent &&
          percent <= candidate.topPercent + candidate.heightPercent
      ) ?? overviewSegments.at(-1);
    const id = pointerTargetRef.current; pointerTargetRef.current = null;
    if (id) jumpToDocument(documents.findIndex(doc => doc.id === id));
    else if (segment) jumpToDocument(segment.startIndex);
  }

  const canDrag =
    sortMode === "manual" && manualSortingAvailable && reorderModeActive && !reorderBusy;
  const { draggedDocumentId, dropTarget, startDragging } = usePointerDocumentReorder({
    enabled: canDrag,
    rootRef: scrollRef,
    scrollRef,
    onReorder,
    edgeThreshold: 86,
    maximumScrollSpeed: 28
  });

  return (
    <main
      className={`flow-view${quickPair ? " flow-view--quick-pair" : ""}${searchReplaceBusy ? " is-search-replacing" : ""}`}
      aria-label="一图流编辑"
      aria-busy={searchReplaceBusy}
    >
      {searchPanel}
      <div className="flow-stage" data-editor-common-surface={quickPair || undefined} inert={searchReplaceBusy ? true : undefined}>
        {documents.length === 0 ? (
          emptyState ?? <div className="empty-state">没有文档</div>
        ) : (
          <>
            <div ref={scrollRef} className="flow-scroll" onScroll={() => {
              if (!restoringAnchorRef.current && !columnLayoutActive.current)
                virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;
              updateViewportState();
            }} onContextMenu={event => openOverviewMenu(event, true)}>
              <div className="flow-canvas" style={{ height: `${totalLayoutHeight}px` }}>
                {headHeight > 0 && <FlowHead name={head!.name} sorting={head!.sorting} summary={`${documents.length} 篇${wordCountVisible ? ` · ${totalWords.toLocaleString()} 字` : ""}`} />}
                {quickPair && virtualItems.filter(item => item.index === 1).map(item =>
                  <div key="pair-divider" role="separator" aria-label="两篇文档的分隔线"
                    className="quick-pair-divider" style={{ top: item.start - 12 }} />)}
                {virtualItems.map((virtualItem) => {
                  const document = documents[virtualItem.index];
                  const title = displayTitle(document);
                  return (
                    <article
                      key={document.id}
                      ref={virtualizer.measureElement}
                      data-index={virtualItem.index}
                      data-reorder-document-id={document.id}
                      data-editor-document-surface={quickPair ? document.id : undefined}
                      className={`flow-card${activeDocumentId === document.id ? " is-active" : ""}${dropTarget?.documentId === document.id ? ` is-drop-${dropTarget.placement}` : ""}${draggedDocumentId === document.id ? " is-dragging" : ""}`}
                      style={{ transform: `translateY(${virtualItem.start}px)` }}
                      onMouseDown={(event) => {
                        onActivate(document.id);
                        focusBodyBlankArea(event);
                      }}
                      onFocusCapture={(event) => {
                        if ((event.target as HTMLElement).closest(".inline-title-editor")) onActivate(document.id);
                      }}
                    >
                      <header className={`flow-card__header${reorderModeActive ? "" : " flow-card__header--no-handle"}`}>
                        {reorderModeActive && (
                          <button
                            type="button"
                            className={`drag-handle${canDrag ? " is-enabled" : ""}`}
                            aria-label={`拖动排序 ${title}`}
                            disabled={!canDrag}
                            title="按住并拖动；靠近上下边缘会自动滚动"
                            onMouseDown={(event) => event.stopPropagation()}
                            onPointerDown={(event) => startDragging(event, document.id)}
                          >
                            ⠿
                          </button>
                        )}
                        <div>
                          <InlineTitleEditor
                            currentTitle={title}
                            headingLevel="h2"
                            editing={false}
                            saving={false}
                            onSave={() => undefined}
                            onCancel={() => undefined}
                            {...titleEditing?.editorProps(document.id)}
                            focusRequested={Boolean(
                              titleEditing?.drafts.get(document.id)?.focusPending &&
                              settledTitleRequestId === titleRevealRequest?.requestId
                            )}
                            onStart={() => {
                              if (!document.isDraft) onEditTitle?.(document.id);
                            }}
                          />
                        </div>
                        <DocumentLabels className="flow-card__meta" document={document}
                          wordCount={wordCountVisible ? documentWordCounts.get(document.id) ?? 0 : undefined}
                          onOpenHistory={onOpenHistory && (() => onOpenHistory(document.id))} onOrganize={onOrganize && (() => onOrganize(document.id))}
                          onSaveTags={onSaveTags && ((tags, base) => onSaveTags(document.id, tags, base))} knownTags={knownTags} onOpenTag={onOpenTag}
                          onOpenAlone={onOpenAlone && (() => onOpenAlone(document.id))} />
                      </header>
                      <MarkdownEditor
                        value={document.body}
                        onChange={(body) => onChange(document.id, body)}
                        onFocus={() => onActivate(document.id)}
                        documentId={document.id}
                        selection={document.viewState}
                        imageAssets={imageAssets}
                        onImportImage={onImportImage}
                        shortcuts={shortcuts}
                        highlightMatchingSelection={highlightMatchingSelection}
                        autoCompletion={autoCompletion}
                        onFontScaleStep={onFontScaleStep}
                        activeForSearch={false}
                        onSelectionChange={({ anchor, head }) =>
                          onViewStateChange?.(document.id, { anchor, head })
                        }
                        compact
                        ariaLabel={`${title} 正文`}
                      />
                    </article>
                  );
                })}
              </div>
              <div ref={endSpaceRef} className="flow-end-space" aria-hidden="true" />
            </div>

            <div
              className={`overview-rail overview-rail--${overviewMode}`}
              role="navigation"
              aria-label="文档概览条"
              onContextMenu={event => openOverviewMenu(event)}
              onPointerDownCapture={event => {
                if (event.button !== 0) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const percent = (event.clientY - rect.top) / rect.height * 100;
                const segment = overviewSegments.find(item => percent >= item.topPercent && percent < item.topPercent + item.heightPercent);
                const index = segment ? flowOverviewMarkers(segment, documents, searchHitDocumentIdSet).firstSearchHitIndex ?? segment.startIndex : -1;
                pointerTargetRef.current = documents[index]?.id ?? null;
              }}
              onClick={jumpFromOverviewBackground}
            >
              <span className="overview-rail__line" />
              {overviewSegments.map((segment) => {
                const active =
                  activeDocumentIndex >= segment.startIndex &&
                  activeDocumentIndex <= segment.endIndex;
                const markers = flowOverviewMarkers(
                  segment,
                  documents,
                  searchHitDocumentIdSet
                );
                const searchHit = markers.firstSearchHitIndex !== null;
                return (
                  <button
                    type="button"
                    key={segment.key}
                    className={`overview-rail__segment${active ? " is-active" : ""}${searchHit ? " has-search-hit" : ""}${markers.tagColor ? " has-tag" : ""}`}
                    aria-label={`定位到 ${segment.title}${searchHit ? "，含搜索命中" : ""}`}
                    title={`${segment.title}${searchHit ? " · 搜索命中" : ""}`}
                    style={{
                      top: `${segment.topPercent}%`,
                      height: `${segment.heightPercent}%`,
                      "--overview-tag-color": markers.tagColor ?? undefined
                    } as React.CSSProperties}
                    onClick={() => {
                      const id = pointerTargetRef.current; pointerTargetRef.current = null;
                      jumpToDocument(id ? documents.findIndex(doc => doc.id === id) : markers.firstSearchHitIndex ?? segment.startIndex);
                    }}
                  />
                );
              })}
              {overviewMode === "proportional" && <span
                className="overview-rail__viewport"
                aria-label="视口指示框"
                style={{
                  top: `${overviewViewport.top}%`,
                  height: `${overviewViewport.height}%`
                }}
              />}
            </div>
          </>
        )}
      </div>

      {overviewMenu && createPortal(<FileReferenceMenu position={overviewMenu} busy={false}
        label="文档概览条模式" onClose={() => setOverviewMenu(null)}>
        {([['compressed', '压缩概览'], ['proportional', '按布局高度比例']] as const).map(([mode, label]) =>
          <button key={mode} type="button" role="menuitemradio" aria-checked={overviewMode === mode}
            onClick={() => { onOverviewModeChange?.(mode); setOverviewMenu(null); }}>
            {overviewMode === mode ? '✓ ' : ''}{label}
          </button>)}
      </FileReferenceMenu>, scrollRef.current?.closest('.app-shell') ?? document.body)}

      <footer className="flow-statusbar" aria-label="一图流状态">
        {persistent && <SaveStatusIndicator status={saveStatus} />}
        {(alwaysShowDocumentPath || temporaryDraftIndicator) && temporaryDraftPath && <span className="temporary-draft-path" title={temporaryDraftPath}>{temporaryDraftPath}</span>}
        {sortError && <span className="flow-statusbar__note is-error" role="alert">{sortError}</span>}
        {headHeight > 0 ? documents.length > 1 && activeDocumentIndex >= 0 && <span className="flow-statusbar__summary editor-word-count">第 {activeDocumentIndex + 1} 篇，共 {documents.length} 篇</span>
          : wordCountVisible && <span className="flow-statusbar__summary editor-word-count">{documents.length > 1 && `${activeDocumentIndex >= 0 ? `第 ${activeDocumentIndex + 1} 篇，` : ""}共 ${documents.length} 篇 · `}{totalWords.toLocaleString()} 字</span>}
      </footer>
    </main>
  );
}
