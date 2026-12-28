import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { maxSubmenuWidth, placeViewportAwareSubmenu, type FloatingMenuPlacement } from "../utils/floatingMenu";

interface FileReferenceMenuProps {
  position: { x: number; y: number };
  anchor?: HTMLButtonElement;
  id?: string;
  busy: boolean;
  onClose: () => void;
  onCollapse?: () => void;
  children: ReactNode;
  label?: string;
  className?: string;
  closeOnBlur?: boolean;
}

function menuControls(menu: HTMLElement) {
  return [...menu.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled)")]
    .filter(element => element.closest('[role="menu"]') === menu);
}

const ParentMenuPlacement = createContext<FloatingMenuPlacement | null>(null);

export function FileReferenceMenu({ position, anchor, id, busy, onClose, onCollapse, children,
  label = "文件引用操作", className = "", closeOnBlur = false }: FileReferenceMenuProps) {
  const menu = useRef<HTMLDivElement>(null);
  const originalFocus = useRef<HTMLElement | null>(null);
  const collapse = useRef(onCollapse);
  collapse.current = onCollapse;
  const [point, setPoint] = useState<FloatingMenuPlacement | null>(null);
  const parentPoint = useContext(ParentMenuPlacement);
  useLayoutEffect(() => {
    originalFocus.current ??= document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, []);
  useLayoutEffect(() => {
    const element = menu.current;
    if (!element) return;
    const parentMenu = anchor?.closest<HTMLElement>('[role="menu"]');
    const place = () => {
      const rect = anchor?.getBoundingClientRect() ?? { left: position.x, right: position.x, top: position.y, bottom: position.y };
      const parent = parentMenu?.getBoundingClientRect();
      if (anchor && parent && parent.height > 0 && (rect.bottom <= parent.top || rect.top >= parent.bottom)) {
        collapse.current?.();
        return;
      }
      const viewport = { width: innerWidth, height: innerHeight };
      let direction = parentMenu?.classList.contains("sidebar-context-submenu") ? parentPoint?.horizontal : undefined;
      if (anchor && parent && parent.width > 0) {
        // Deeper levels continue outwards. When space runs out, overlap only the nearest parent.
        element.style.maxWidth = "";
        direction ??= placeViewportAwareSubmenu(rect, element.getBoundingClientRect(), viewport).horizontal;
        const available = maxSubmenuWidth(parent, direction, viewport.width);
        element.style.maxWidth = `min(calc(100vw - 48px), ${available}px)`;
      }
      const next = placeViewportAwareSubmenu(rect, element.getBoundingClientRect(), viewport, anchor ? 4 : 0, 8, direction);
      setPoint(previous => previous?.left === next.left && previous.top === next.top && previous.horizontal === next.horizontal ? previous : next);
    };
    place();
    let frame = 0;
    const reposition = () => {
      if (!anchor) { place(); return; }
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(reposition);
    observer?.observe(element);
    if (parentMenu) observer?.observe(parentMenu);
    // A child can belong to a third menu; scrolling any of its ancestor menus moves its anchor.
    const scrolled = (event: Event) => {
      if (anchor && event.target instanceof Element && event.target.contains(anchor)) reposition();
    };
    window.addEventListener("resize", reposition);
    if (anchor) window.addEventListener("scroll", scrolled, true);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", scrolled, true);
    };
  }, [anchor, position.x, position.y, parentPoint]);
  const ready = point !== null;
  useEffect(() => {
    const element = menu.current;
    if (ready && !busy && element && !element.contains(document.activeElement)) {
      (menuControls(element)[0] ?? element).focus({ preventScroll: true });
    }
  }, [busy, ready]);
  useEffect(() => {
    // Child panels are DOM descendants of the root. One outside handler dismisses the entire menu.
    if (anchor) return;
    const outside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) onClose(); };
    const escapeOutside = (event: KeyboardEvent) => {
      if (!busy && event.key === "Escape" && !(event.target instanceof Node && menu.current?.contains(event.target))) onClose();
    };
    window.addEventListener("pointerdown", outside);
    if (closeOnBlur) window.addEventListener("blur", onClose);
    window.addEventListener("keydown", escapeOutside);
    return () => {
      window.removeEventListener("pointerdown", outside);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("keydown", escapeOutside);
    };
  }, [anchor, busy, closeOnBlur, onClose]);
  return <ParentMenuPlacement.Provider value={point}><div id={id} ref={menu} className={`sidebar-context-menu file-reference-menu ${anchor ? "sidebar-context-submenu" : ""} ${className}`}
    role="menu" aria-label={label} tabIndex={-1} data-horizontal-placement={anchor ? point?.horizontal : undefined}
    style={{ left: point?.left ?? 0, top: point?.top ?? 0, visibility: point ? "visible" : "hidden" }}
    onMouseDown={event => event.stopPropagation()} onPointerDown={event => event.stopPropagation()}
    onKeyDown={event => {
      if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof HTMLElement)) return;
      if (event.key === "Tab" && !busy) {
        if (!anchor) { onClose(); originalFocus.current?.focus({ preventScroll: true }); }
        return;
      }
      if (event.target.closest('[role="menu"]') !== event.currentTarget) return;
      const input = event.target instanceof HTMLInputElement;
      if (!busy && (event.key === "Escape" || event.key === "ArrowLeft" && anchor && !input)) {
        event.preventDefault(); event.stopPropagation();
        if (anchor) { onCollapse?.(); anchor.focus({ preventScroll: true }); }
        else { onClose(); originalFocus.current?.focus({ preventScroll: true }); }
        return;
      }
      const trigger = event.target.closest<HTMLButtonElement>('button[aria-haspopup="menu"]');
      if (event.key === "ArrowRight" && trigger) {
        event.preventDefault(); event.stopPropagation();
        const childId = trigger.getAttribute("aria-controls");
        const child = childId && document.getElementById(childId);
        if (child) (menuControls(child)[0] ?? child).focus({ preventScroll: true });
        else trigger.click();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) || input && ["Home", "End"].includes(event.key)) return;
      const buttons = menuControls(event.currentTarget);
      if (!buttons.length) return;
      event.preventDefault(); event.stopPropagation();
      const index = buttons.indexOf(document.activeElement as HTMLElement);
      buttons[event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    }}>{children}</div></ParentMenuPlacement.Provider>;
}
