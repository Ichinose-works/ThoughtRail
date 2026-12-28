import type { DocumentSortMode, ThoughtDocument } from "../types";

function stableFallback(left: ThoughtDocument, right: ThoughtDocument): number {
  return left.sequence - right.sequence || left.id.localeCompare(right.id);
}

export function sortDocuments(
  documents: ThoughtDocument[],
  mode: DocumentSortMode
): ThoughtDocument[] {
  const sorted = [...documents];
  sorted.sort((left, right) => {
    switch (mode) {
      case "updated":
        return (right.updatedAt ?? 0) - (left.updatedAt ?? 0) || stableFallback(left, right);
      case "created":
        return (right.createdAt ?? 0) - (left.createdAt ?? 0) || stableFallback(left, right);
      case "title":
        return (
          left.title.localeCompare(right.title, ["zh-CN", "ja-JP"], {
            numeric: true,
            sensitivity: "base"
          }) || stableFallback(left, right)
        );
      default:
        return stableFallback(left, right);
    }
  });
  return sorted;
}

export type DropPlacement = "before" | "after";

export function edgeAutoScrollSpeed(
  pointerY: number,
  top: number,
  bottom: number,
  threshold: number,
  maximumSpeed: number
): number {
  if (threshold <= 0 || maximumSpeed <= 0 || bottom <= top) return 0;
  if (pointerY < top + threshold) {
    const strength = Math.min(1, Math.max(0, (top + threshold - pointerY) / threshold));
    return -Math.ceil(maximumSpeed * strength);
  }
  if (pointerY > bottom - threshold) {
    const strength = Math.min(1, Math.max(0, (pointerY - (bottom - threshold)) / threshold));
    return Math.ceil(maximumSpeed * strength);
  }
  return 0;
}

export function moveDocumentRelative(
  orderedDocumentIds: string[],
  draggedId: string,
  targetId: string,
  placement: DropPlacement
): string[] {
  if (draggedId === targetId || !orderedDocumentIds.includes(draggedId)) {
    return orderedDocumentIds;
  }
  const withoutDragged = orderedDocumentIds.filter((id) => id !== draggedId);
  const targetIndex = withoutDragged.indexOf(targetId);
  if (targetIndex < 0) return orderedDocumentIds;
  const insertionIndex = targetIndex + (placement === "after" ? 1 : 0);
  const reordered = [
    ...withoutDragged.slice(0, insertionIndex),
    draggedId,
    ...withoutDragged.slice(insertionIndex)
  ];
  return reordered.every((id, index) => id === orderedDocumentIds[index])
    ? orderedDocumentIds
    : reordered;
}
