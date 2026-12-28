import { useEffect, useRef } from "react";

export function shouldDismissDocumentSelection(event: PointerEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
      !target?.closest(".app-shell") || target.closest(
        'button, a, input, textarea, select, [role="button"], [role="tab"], [role="menu"], [role="menuitem"], [role="dialog"], [role="separator"], .floating-search-panel, .document-statistics-popover, [data-reorder-kind]'
      ) || document.querySelector('[role="dialog"][aria-modal="true"], .is-dragging')) return false;
  // Native scrollbar hits can target their scroller or an ancestor. Check real
  // client bounds, including RTL/left scrollbars, without reserving a fixed strip.
  for (let element: Element | null = target; element; element = element.parentElement) {
    if (!(element instanceof HTMLElement) || !element.offsetWidth || !element.offsetHeight) continue;
    const rect = element.getBoundingClientRect();
    const x = event.clientX - rect.left, y = event.clientY - rect.top;
    if (x < 0 || y < 0 || x >= rect.width || y >= rect.height) continue;
    if (element.offsetWidth > element.clientWidth && (x < element.clientLeft || x >= element.clientLeft + element.clientWidth)) return false;
    if (element.offsetHeight > element.clientHeight && (y < element.clientTop || y >= element.clientTop + element.clientHeight)) return false;
  }
  return true;
}

/** Cancels only sidebar selection. Never prevent the editor's own pointer action. */
export function useDocumentSelectionDismissal(active: boolean, dismiss: () => void) {
  const latest = useRef(dismiss); latest.current = dismiss;
  useEffect(() => {
    if (!active) return;
    const onPointer = (event: PointerEvent) => { if (shouldDismissDocumentSelection(event)) latest.current(); };
    window.addEventListener("pointerdown", onPointer, true);
    return () => window.removeEventListener("pointerdown", onPointer, true);
  }, [active]);
}
