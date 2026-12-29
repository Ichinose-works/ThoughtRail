import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  clampSearchPanelPosition, loadSearchPanelPosition, saveSearchPanelPosition,
  type SearchPanelPosition
} from "../utils/searchPanelPosition";
import { Icon } from "./Icon";

interface FloatingSearchPanelProps {
  open: boolean;
  title: string;
  sideId?: string;
  replaceExpanded: boolean;
  onReplaceExpandedChange: (expanded: boolean) => void;
  onClose: () => void;
  children?: ReactNode;
  contentElement?: HTMLElement | null;
  onReady?: () => void;
}

/** Shared nonmodal shell. Both engines retain ownership of their queries and operations. */
export function FloatingSearchPanel({ open, title, sideId, replaceExpanded, onReplaceExpandedChange,
  onClose, children, contentElement, onReady }: FloatingSearchPanelProps) {
  const anchorRef = useRef<HTMLSpanElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const [portalHost, setPortalHost] = useState<Element | null>(null);
  const [position, setPosition] = useState<SearchPanelPosition | null>(null);
  const positionRef = useRef<SearchPanelPosition | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const readyRef = useRef(onReady);
  readyRef.current = onReady;
  const readyPendingRef = useRef(false);
  const dragRef = useRef<{ id: number; x: number; y: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchorRef.current) return;
    // Stay inside the owner's theme and inert/close boundary, outside editor scroll containers.
    setPortalHost(anchorRef.current.closest(".app-shell") ?? anchorRef.current.ownerDocument.body);
  }, [open]);

  function place(next?: SearchPanelPosition) {
    const panel = panelRef.current;
    const owner = panel?.ownerDocument.defaultView;
    if (!panel || !owner) return;
    const rect = panel.getBoundingClientRect();
    const viewport = { width: owner.innerWidth, height: owner.innerHeight };
    const preferred = next ?? positionRef.current ?? loadSearchPanelPosition(owner) ??
      { left: viewport.width - rect.width - (panel.closest(".app-shell")?.querySelector(".overview-rail") ? 88 : 24), top: 56 };
    const clamped = clampSearchPanelPosition(preferred, rect, viewport);
    positionRef.current = clamped;
    setPosition((current) => current?.left === clamped.left && current.top === clamped.top ? current : clamped);
    // Only a place the writer chose is worth keeping; the default suits each view.
    if (next || loadSearchPanelPosition(owner)) saveSearchPanelPosition(owner, clamped);
  }

  useLayoutEffect(() => {
    if (!open || !portalHost || !panelRef.current) return;
    positionRef.current = null;
    if (contentElement) contentRef.current?.append(contentElement);
    readyPendingRef.current = true;
    place();
    const owner = panelRef.current.ownerDocument.defaultView!;
    const resize = () => { dragRef.current = null; place(); };
    const observer = new ResizeObserver(() => place());
    observer.observe(panelRef.current);
    owner.addEventListener("resize", resize);
    owner.visualViewport?.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      owner.removeEventListener("resize", resize);
      owner.visualViewport?.removeEventListener("resize", resize);
      contentElement?.remove();
      dragRef.current = null;
    };
  }, [open, portalHost, contentElement]);

  useLayoutEffect(() => {
    if (!open || !portalHost || !position || !readyPendingRef.current) return;
    readyPendingRef.current = false;
    readyRef.current?.();
  }, [open, portalHost, position !== null, contentElement]);

  useEffect(() => {
    if (!open || !portalHost) return;
    const owner = portalHost.ownerDocument.defaultView!;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        panelRef.current?.closest("[inert]") || panelRef.current?.checkVisibility?.() === false ||
        owner.document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      closeRef.current();
    };
    owner.addEventListener("keydown", onKeyDown);
    return () => owner.removeEventListener("keydown", onKeyDown);
  }, [open, portalHost]);

  return <>
    <span ref={anchorRef} hidden />
    {open && portalHost && createPortal(
      <section ref={panelRef} className="floating-search-panel" aria-label={title} data-search-side-id={sideId}
        data-replace-expanded={replaceExpanded}
        style={{ left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? undefined : "hidden" }}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}>
          <div className="floating-search-panel__drag" role="button" tabIndex={0}
            aria-label="移动搜索面板" title="拖动移动；方向键微调位置"
            onPointerDown={(event) => {
              if (event.button !== 0 || !positionRef.current) return;
              event.preventDefault();
              dragRef.current = { id: event.pointerId, x: event.clientX - positionRef.current.left,
                y: event.clientY - positionRef.current.top };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const drag = dragRef.current;
              if (drag?.id === event.pointerId) place({ left: event.clientX - drag.x, top: event.clientY - drag.y });
            }}
            onPointerUp={(event) => {
              if (dragRef.current?.id !== event.pointerId) return;
              dragRef.current = null;
              event.currentTarget.releasePointerCapture(event.pointerId);
            }}
            onPointerCancel={() => { dragRef.current = null; }}
            onLostPointerCapture={() => { dragRef.current = null; }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 40 : 10;
              const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0],
                ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
              if (!delta || !positionRef.current) return;
              event.preventDefault();
              event.stopPropagation();
              place({ left: positionRef.current.left + delta[0], top: positionRef.current.top + delta[1] });
            }}><span aria-hidden="true">⠿</span></div>
          <button type="button" className="icon-button" aria-expanded={replaceExpanded} aria-label={replaceExpanded ? "收起替换" : "展开替换"}
            title={replaceExpanded ? "收起替换" : "展开替换（Ctrl+H）"} onClick={() => onReplaceExpandedChange(!replaceExpanded)}>
            <Icon name={replaceExpanded ? "chevronDown" : "chevronRight"} size={14} /></button>
          <div ref={contentRef} className="floating-search-panel__body">{children}</div>
          <button type="button" className="icon-button floating-search-panel__close" aria-label="关闭搜索" title="关闭（Esc）" onClick={onClose}><Icon name="close" size={16} /></button>
      </section>, portalHost
    )}
  </>;
}
