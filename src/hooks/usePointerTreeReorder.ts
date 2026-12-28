import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { edgeAutoScrollSpeed } from "../utils/sorting";
import type { SidebarTreeDropPlacement } from "../utils/sidebarTree";

export type TreeReorderKind = "document" | "folder";

export interface TreeReorderItem {
  kind: TreeReorderKind;
  id: string;
  parentId: string | null;
  documentIds?: string[];
  documentOrder?: string[];
}

export interface PointerTreeDropTarget extends TreeReorderItem {
  placement: SidebarTreeDropPlacement;
}

export type TreeReorderEndReason = "pointerup" | "escape" | "pointercancel" | "blur";

export function shouldSuppressPostDragClick(
  reason: TreeReorderEndReason,
  dragStarted: boolean
): boolean {
  return reason === "pointerup" && dragStarted;
}

interface PointerTreeHit extends TreeReorderItem {
  top: number;
  height: number;
  dropDisabled?: boolean;
  acceptsInside?: TreeReorderAccepts;
  parentAccepts?: TreeReorderAccepts;
}

export type TreeReorderAccepts = TreeReorderKind | "both" | "none";

function acceptsKind(accepts: TreeReorderAccepts | undefined, kind: TreeReorderKind): boolean {
  return accepts === "both" || accepts === kind;
}

export function hasExceededDragThreshold(
  startX: number,
  startY: number,
  clientX: number,
  clientY: number,
  threshold: number
): boolean {
  return Math.hypot(clientX - startX, clientY - startY) >= Math.max(0, threshold);
}

export function pointerTreeDropTarget(
  dragged: TreeReorderItem,
  hit: PointerTreeHit | null,
  clientY: number
): PointerTreeDropTarget | null {
  if (
    !hit ||
    hit.dropDisabled ||
    hit.height <= 0 ||
    (hit.kind === dragged.kind && hit.id === dragged.id) ||
    (hit.kind === "document" && dragged.documentIds?.includes(hit.id))
  ) return null;
  const relativeY = Math.max(0, Math.min(1, (clientY - hit.top) / hit.height));
  if (
    hit.kind === "folder" &&
    relativeY >= 0.25 &&
    relativeY <= 0.75 &&
    acceptsKind(hit.acceptsInside, dragged.kind)
  ) {
    return {
      kind: hit.kind,
      id: hit.id,
      parentId: hit.parentId,
      placement: "inside"
    };
  }
  if (!acceptsKind(hit.parentAccepts, dragged.kind)) return null;
  return {
    kind: hit.kind,
    id: hit.id,
    parentId: hit.parentId,
    placement: relativeY >= 0.5 ? "after" : "before"
  };
}

interface PointerTreeReorderOptions {
  rootRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  onReorder?: (dragged: TreeReorderItem, target: PointerTreeDropTarget) => void;
  movementThreshold?: number;
  edgeThreshold?: number;
  maximumScrollSpeed?: number;
}

const ROOT_PARENT_TOKEN = "__thought-rail-root__";

function itemFromElement(element: HTMLElement): PointerTreeHit | null {
  const kind = element.dataset.reorderKind;
  const id = element.dataset.reorderId;
  if ((kind !== "document" && kind !== "folder") || !id) return null;
  const rect = element.getBoundingClientRect();
  const parentToken = element.dataset.reorderParentId;
  return {
    kind,
    id,
    parentId: !parentToken || parentToken === ROOT_PARENT_TOKEN ? null : parentToken,
    top: rect.top,
    height: rect.height,
    dropDisabled: element.dataset.reorderDropDisabled === "true",
    acceptsInside: (element.dataset.reorderAcceptsInside ?? "none") as TreeReorderAccepts,
    parentAccepts: (element.dataset.reorderParentAccepts ?? "none") as TreeReorderAccepts
  };
}

export function treeReorderParentToken(parentId: string | null): string {
  return parentId ?? ROOT_PARENT_TOKEN;
}

export function usePointerTreeReorder({
  rootRef,
  scrollRef,
  onReorder,
  movementThreshold = 5,
  edgeThreshold = 44,
  maximumScrollSpeed = 16
}: PointerTreeReorderOptions) {
  const [draggedItem, setDraggedItem] = useState<TreeReorderItem | null>(null);
  const [dropTarget, setDropTarget] = useState<PointerTreeDropTarget | null>(null);
  const pendingRef = useRef<{
    item: TreeReorderItem;
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const draggedRef = useRef<TreeReorderItem | null>(null);
  const dropTargetRef = useRef<PointerTreeDropTarget | null>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const animationFrameRef = useRef<number | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;

  const updateDropTarget = useCallback((clientX: number, clientY: number) => {
    const root = rootRef.current;
    const dragged = draggedRef.current;
    if (!root || !dragged || typeof globalThis.document.elementsFromPoint !== "function") return;
    const targetElement = globalThis.document
      .elementsFromPoint(clientX, clientY)
      .map((element) => element.closest<HTMLElement>("[data-reorder-kind][data-reorder-id]"))
      .find((element) => element && root.contains(element));
    const nextTarget = pointerTreeDropTarget(
      dragged,
      targetElement ? itemFromElement(targetElement) : null,
      clientY
    );
    dropTargetRef.current = nextTarget;
    setDropTarget((current) =>
      current?.kind === nextTarget?.kind &&
      current?.id === nextTarget?.id &&
      current?.parentId === nextTarget?.parentId &&
      current?.placement === nextTarget?.placement
        ? current
        : nextTarget
    );
  }, [rootRef]);

  const stopAnimation = useCallback(() => {
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
  }, []);

  const clearSession = useCallback((suppressClick: boolean) => {
    pendingRef.current = null;
    draggedRef.current = null;
    dropTargetRef.current = null;
    setDraggedItem(null);
    setDropTarget(null);
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressClickRef.current = suppressClick;
    if (suppressClick) {
      // A compatibility click, when emitted, follows the pointerup in the same
      // event turn. Expire the guard so a cancelled/no-target drag cannot eat
      // the user's next deliberate click.
      suppressClickTimerRef.current = setTimeout(() => {
        suppressClickRef.current = false;
        suppressClickTimerRef.current = null;
      }, 0);
    }
    stopAnimation();
    globalThis.document.body.classList.remove("is-tree-reordering");
  }, [stopAnimation]);

  const startAutoScroll = useCallback(() => {
    if (animationFrameRef.current !== null) return;
    function animate() {
      const scrollElement = scrollRef.current;
      if (!scrollElement || !draggedRef.current) {
        animationFrameRef.current = null;
        return;
      }
      const rect = scrollElement.getBoundingClientRect();
      const speed = edgeAutoScrollSpeed(
        pointerRef.current.y,
        rect.top,
        rect.bottom,
        edgeThreshold,
        maximumScrollSpeed
      );
      if (speed !== 0) {
        scrollElement.scrollTop += speed;
        updateDropTarget(pointerRef.current.x, pointerRef.current.y);
      }
      animationFrameRef.current = requestAnimationFrame(animate);
    }
    animationFrameRef.current = requestAnimationFrame(animate);
  }, [edgeThreshold, maximumScrollSpeed, scrollRef, updateDropTarget]);

  useEffect(() => {
    function handlePointerMove(event: PointerEvent) {
      const pending = pendingRef.current;
      if (!pending || event.pointerId !== pending.pointerId) return;
      pointerRef.current = { x: event.clientX, y: event.clientY };
      if (!draggedRef.current && hasExceededDragThreshold(
        pending.startX,
        pending.startY,
        event.clientX,
        event.clientY,
        movementThreshold
      )) {
        draggedRef.current = pending.item;
        setDraggedItem(pending.item);
        globalThis.document.body.classList.add("is-tree-reordering");
        startAutoScroll();
      }
      if (!draggedRef.current) return;
      event.preventDefault();
      updateDropTarget(event.clientX, event.clientY);
    }

    function handlePointerUp(event: PointerEvent) {
      const pending = pendingRef.current;
      if (!pending || event.pointerId !== pending.pointerId) return;
      const dragged = draggedRef.current;
      if (!dragged) {
        clearSession(false);
        return;
      }
      event.preventDefault();
      updateDropTarget(event.clientX, event.clientY);
      const target = dropTargetRef.current;
      if (target) onReorderRef.current?.(dragged, target);
      clearSession(shouldSuppressPostDragClick("pointerup", true));
    }

    function handlePointerCancel(event: PointerEvent) {
      if (pendingRef.current?.pointerId === event.pointerId) {
        clearSession(shouldSuppressPostDragClick("pointercancel", Boolean(draggedRef.current)));
      }
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape" && pendingRef.current) {
        event.preventDefault();
        clearSession(shouldSuppressPostDragClick("escape", Boolean(draggedRef.current)));
      }
    }

    function handleBlur() {
      if (pendingRef.current) {
        clearSession(shouldSuppressPostDragClick("blur", Boolean(draggedRef.current)));
      }
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp, { passive: false });
    window.addEventListener("pointercancel", handlePointerCancel);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("blur", handleBlur);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("blur", handleBlur);
      clearSession(false);
    };
  }, [clearSession, movementThreshold, startAutoScroll, updateDropTarget]);

  const startPointerReorder = useCallback((
    event: React.PointerEvent<HTMLElement>,
    item: TreeReorderItem
  ) => {
    if (
      event.button !== 0 ||
      (event.target as HTMLElement).closest("[data-tree-drag-ignore='true']")
    ) return;
    pendingRef.current = {
      item,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY
    };
    pointerRef.current = { x: event.clientX, y: event.clientY };
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressClickRef.current = false;
  }, []);

  const consumeClickSuppression = useCallback(() => {
    if (!suppressClickRef.current) return false;
    if (suppressClickTimerRef.current !== null) {
      clearTimeout(suppressClickTimerRef.current);
      suppressClickTimerRef.current = null;
    }
    suppressClickRef.current = false;
    return true;
  }, []);

  return {
    draggedItem,
    dropTarget,
    startPointerReorder,
    consumeClickSuppression,
    stopDragging: () => clearSession(Boolean(draggedRef.current))
  };
}
