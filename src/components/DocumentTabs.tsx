import type { ThoughtDocument } from "../types";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { orderedDocumentTabIds } from "../utils/windowState";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { Icon } from "./Icon";

interface DocumentTabsProps {
  documentMap: Map<string, ThoughtDocument>;
  previewId: string | null;
  pinnedIds: string[];
  activeId: string | null;
  hidden?: boolean;
  temporaryDraftIndicator?: boolean;
  onActivate: (documentId: string) => void;
  onPinPreview?: (documentId: string) => void;
  onClosePinned?: (documentId: string) => void;
  /** The flow's own tab, after the drafts. */
  children?: ReactNode;
}

const FLOW_TAB = "flow:";
export const flowTabId = (place: string) => FLOW_TAB + place;
/** The place a tab reads as one page, or null for a draft's own tab. */
export const flowTabPlace = (tabId: string) => tabId.startsWith(FLOW_TAB) ? tabId.slice(FLOW_TAB.length) : null;

export function DocumentTabs({
  documentMap,
  previewId,
  pinnedIds,
  activeId,
  hidden = false,
  temporaryDraftIndicator = true,
  onActivate,
  onPinPreview,
  onClosePinned,
  children
}: DocumentTabsProps) {
  const displayTitle = useDocumentTitleDisplay();
  const tabs = orderedDocumentTabIds(previewId, pinnedIds, documentMap).map(id => {
    const document = documentMap.get(id)!;
    return { id, title: displayTitle(document), // Only an empty one is cleared away on closing; text is safe.
      temporary: temporaryDraftIndicator && document.temporaryDraft && !document.body.trim() };
  });
  return <EditorTabs label="打开的文档" tabs={tabs} previewId={pinnedIds.includes(previewId ?? "") ? null : previewId}
    activeId={activeId} hidden={hidden || !children && tabs.length < 2} onActivate={onActivate} onPinPreview={onPinPreview} onClose={onClosePinned}>{children}</EditorTabs>;
}

interface EditorTabsProps {
  label: string;
  tabs: { id: string; title: string; temporary?: boolean }[];
  previewId: string | null;
  activeId: string | null;
  hidden?: boolean;
  onActivate: (id: string) => void;
  onPinPreview?: (id: string) => void;
  onClose?: (id: string) => void;
  onTabMenu?: (id: string, position: { x: number; y: number }, tab: HTMLButtonElement) => void;
  children?: ReactNode;
}

/** Names the ends that hide tabs; the styles fade those. */
function markOverflow(strip: HTMLElement) {
  const ends = [strip.scrollLeft > 1 && "start", strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1 && "end"].filter(Boolean);
  if (ends.length) strip.dataset.overflow = ends.join(" "); else delete strip.dataset.overflow;
}

export function EditorTabs({ label, tabs, activeId, previewId, hidden, onActivate, onPinPreview, onClose, onTabMenu, children }: EditorTabsProps) {
  const tabsRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = tabsRef.current;
    if (!strip || hidden) return;
    const active = strip.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    const reveal = () => {
      if (!active) { markOverflow(strip); return; }
      const viewport = strip.getBoundingClientRect(), tab = active.parentElement!.getBoundingClientRect();
      // Clear of the fades at both ends.
      const left = viewport.left + 24, right = viewport.right - 24;
      if (tab.right > right) strip.scrollLeft += tab.right - right;
      else if (tab.left < left) strip.scrollLeft += tab.left - left;
      markOverflow(strip);
    };
    reveal();
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(reveal) : null;
    observer?.observe(strip);
    return () => observer?.disconnect();
  }, [activeId, hidden, tabs.map(tab => tab.title).join("\n"), previewId]);

  return (
    <div ref={tabsRef} className="tabs" role="tablist" aria-label={label} hidden={hidden}
      onScroll={event => markOverflow(event.currentTarget)}
      onWheel={event => {
        if (event.deltaX || event.shiftKey || event.ctrlKey) return;
        // The side draft's bar also scrolls its tabs, for the space beside them.
        event.stopPropagation();
        event.currentTarget.scrollLeft += event.deltaY;
      }}>
      {tabs.map(({ id: documentId, title, temporary }) => {
        const preview = documentId === previewId;
        return (
          <div key={documentId} className={`tab${preview ? " tab--preview" : ""}${activeId === documentId ? " is-active" : ""}`}
            onContextMenu={onTabMenu && (event => {
              event.preventDefault(); event.stopPropagation();
              const tab = event.currentTarget.querySelector<HTMLButtonElement>('[role="tab"]')!;
              const bounds = tab.getBoundingClientRect();
              onTabMenu(documentId, { x: event.clientX || bounds.left, y: event.clientY || bounds.bottom }, tab);
            })}>
            <button type="button" role="tab" className="tab__activate"
              aria-selected={activeId === documentId} title={preview && onPinPreview ? `${title} · 双击固定` : title}
              onClick={() => onActivate(documentId)} onDoubleClick={preview && onPinPreview ? () => onPinPreview(documentId) : undefined}>
              <span className="tab__title">{title}</span>
              {temporary && <span className="tab__preview-label">临时</span>}
            </button>
            <span className="tab__tools">
            {preview && onPinPreview && <button type="button" className="tab__pin"
              aria-label={`固定页签 ${title}`} title="固定页签"
              onMouseDown={event => event.preventDefault()}
              onClick={event => {
                if (event.detail === 0) event.currentTarget.closest(".tab")?.querySelector<HTMLElement>('[role="tab"]')?.focus();
                onPinPreview(documentId);
              }}><Icon name="pin" size={13} /></button>}
            {onClose && <button type="button" className="tab__close" aria-label={`关闭 ${title}`}
              onMouseDown={event => { if (activeId !== documentId) event.preventDefault(); }}
              onClick={() => onClose(documentId)}><Icon name="close" size={14} /></button>}
            </span>
          </div>
        );
      })}
      {children}
    </div>
  );
}
