import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { edgeAutoScrollSpeed } from "../utils/sorting";
import type { DropPlacement } from "../utils/sorting";

export interface PointerDocumentDropTarget {
  documentId: string;
  placement: DropPlacement;
}

interface PointerDocumentHit {
  documentId: string;
  top: number;
  height: number;
}

export function pointerDocumentDropTarget(
  draggedDocumentId: string,
  hit: PointerDocumentHit | null,
  clientY: number
): PointerDocumentDropTarget | null {
  if (!hit || hit.documentId === draggedDocumentId || hit.height <= 0) return null;
  return {
    documentId: hit.documentId,
    placement: clientY >= hit.top + hit.height / 2 ? "after" : "before"
  };
}

interface PointerReorderOptions {
  enabled: boolean;
  rootRef: RefObject<HTMLElement | null>;
  scrollRef: RefObject<HTMLElement | null>;
  onReorder?: (
    draggedDocumentId: string,
    targetDocumentId: string,
    placement: DropPlacement
  ) => void;
  edgeThreshold?: number;
  maximumScrollSpeed?: number;
}

export function usePointerDocumentReorder({
  enabled,
  rootRef,
  scrollRef,
  onReorder,
  edgeThreshold = 72,
  maximumScrollSpeed = 24
}: PointerReorderOptions) {
  const [draggedDocumentId, setDraggedDocumentId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<PointerDocumentDropTarget | null>(null);
  const draggedRef = useRef<string | null>(null);
  const dropTargetRef = useRef<PointerDocumentDropTarget | null>(null);
  const pointerRef = useRef({ x: 0, y: 0 });
  const animationFrameRef = useRef<number | null>(null);

  const updateDropTarget = useCallback(
    (clientX: number, clientY: number) => {
      const root = rootRef.current;
      const draggedId = draggedRef.current;
      if (!root || !draggedId) return;

      const targetElement = globalThis.document
        .elementsFromPoint(clientX, clientY)
        .map((element) => element.closest<HTMLElement>("[data-reorder-document-id]"))
        .find((element) => element && root.contains(element));
      const documentId = targetElement?.dataset.reorderDocumentId;
      const rect = targetElement?.getBoundingClientRect();
      const nextTarget = pointerDocumentDropTarget(
        draggedId,
        targetElement && documentId && rect
          ? { documentId, top: rect.top, height: rect.height }
          : null,
        clientY
      );
      dropTargetRef.current = nextTarget;
      setDropTarget((current) =>
        current?.documentId === nextTarget?.documentId &&
        current?.placement === nextTarget?.placement
          ? current
          : nextTarget
      );
    },
    [rootRef]
  );

  const stopDragging = useCallback(() => {
    draggedRef.current = null;
    dropTargetRef.current = null;
    setDraggedDocumentId(null);
    setDropTarget(null);
    if (animationFrameRef.current !== null) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    globalThis.document.body.classList.remove("is-document-reordering");
  }, []);

  useEffect(() => {
    if (!draggedDocumentId) return;

    function animate() {
      const scrollElement = scrollRef.current;
      if (!scrollElement || !draggedRef.current) return;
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

    function handlePointerMove(event: PointerEvent) {
      event.preventDefault();
      pointerRef.current = { x: event.clientX, y: event.clientY };
      updateDropTarget(event.clientX, event.clientY);
    }

    function handlePointerUp(event: PointerEvent) {
      event.preventDefault();
      updateDropTarget(event.clientX, event.clientY);
      const draggedId = draggedRef.current;
      const target = dropTargetRef.current;
      if (draggedId && target) {
        onReorder?.(draggedId, target.documentId, target.placement);
      }
      stopDragging();
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") stopDragging();
    }

    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp, { passive: false });
    window.addEventListener("pointercancel", stopDragging);
    window.addEventListener("blur", stopDragging);
    window.addEventListener("keydown", handleKeyDown);
    animationFrameRef.current = requestAnimationFrame(animate);
    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", stopDragging);
      window.removeEventListener("blur", stopDragging);
      window.removeEventListener("keydown", handleKeyDown);
      if (animationFrameRef.current !== null) {
        cancelAnimationFrame(animationFrameRef.current);
        animationFrameRef.current = null;
      }
    };
  }, [
    draggedDocumentId,
    edgeThreshold,
    maximumScrollSpeed,
    onReorder,
    scrollRef,
    stopDragging,
    updateDropTarget
  ]);

  useEffect(() => {
    if (!enabled) stopDragging();
  }, [enabled, stopDragging]);

  const startDragging = useCallback(
    (event: React.PointerEvent<HTMLElement>, documentId: string) => {
      if (!enabled || event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      pointerRef.current = { x: event.clientX, y: event.clientY };
      draggedRef.current = documentId;
      dropTargetRef.current = null;
      setDraggedDocumentId(documentId);
      setDropTarget(null);
      globalThis.document.body.classList.add("is-document-reordering");
    },
    [enabled]
  );

  return { draggedDocumentId, dropTarget, startDragging, stopDragging };
}
