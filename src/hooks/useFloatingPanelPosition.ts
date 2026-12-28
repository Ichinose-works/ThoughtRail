import { useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes } from "react";
import { clampSearchPanelPosition, loadSearchPanelPosition, saveSearchPanelPosition, type SearchPanelPosition } from "../utils/searchPanelPosition";

/** Uses the search panel's measured bounds, window-local memory and clamping. */
export function useFloatingPanelPosition(storageKey: string) {
  const panelRef = useRef<HTMLElement>(null);
  const [position, setPosition] = useState<SearchPanelPosition | null>(null);
  const current = useRef<SearchPanelPosition | null>(null);
  const drag = useRef<{ id: number; dx: number; dy: number } | null>(null);
  function place(preferred?: SearchPanelPosition) {
    const panel = panelRef.current; const owner = panel?.ownerDocument.defaultView;
    if (!panel || !owner) return;
    const rect = panel.getBoundingClientRect();
    const next = clampSearchPanelPosition(preferred ?? current.current ?? loadSearchPanelPosition(owner, storageKey) ??
      { left: owner.innerWidth - rect.width - 18, top: owner.innerHeight - rect.height - 42 }, rect,
      { width: owner.innerWidth, height: owner.innerHeight });
    current.current = next;
    setPosition((old) => old?.left === next.left && old?.top === next.top ? old : next);
    saveSearchPanelPosition(owner, next, storageKey);
  }
  useLayoutEffect(() => {
    const panel = panelRef.current; const owner = panel?.ownerDocument.defaultView;
    if (!panel || !owner) return;
    place();
    const resize = () => { drag.current = null; place(); };
    const observer = new ResizeObserver(resize); observer.observe(panel);
    owner.addEventListener("resize", resize); owner.visualViewport?.addEventListener("resize", resize);
    return () => { observer.disconnect(); owner.removeEventListener("resize", resize); owner.visualViewport?.removeEventListener("resize", resize); };
  }, [storageKey]);
  const dragProps: HTMLAttributes<HTMLDivElement> = {
    role: "button", tabIndex: 0,
    onPointerDown(event) {
      if (event.button !== 0 || !current.current) return;
      event.preventDefault(); event.stopPropagation();
      drag.current = { id: event.pointerId, dx: event.clientX - current.current.left, dy: event.clientY - current.current.top };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event) {
      if (drag.current?.id === event.pointerId) place({ left: event.clientX - drag.current.dx, top: event.clientY - drag.current.dy });
    },
    onPointerUp(event) {
      if (drag.current?.id !== event.pointerId) return;
      drag.current = null; event.currentTarget.releasePointerCapture(event.pointerId);
    },
    onPointerCancel() { drag.current = null; }, onLostPointerCapture() { drag.current = null; },
    onKeyDown(event) {
      const step = event.shiftKey ? 40 : 10;
      const delta = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
      if (!delta || !current.current) return;
      event.preventDefault(); event.stopPropagation();
      place({ left: current.current.left + delta[0], top: current.current.top + delta[1] });
    }
  };
  const style: CSSProperties = { left: position?.left ?? 0, top: position?.top ?? 0, visibility: position ? undefined : "hidden" };
  return { panelRef, style, dragProps };
}
