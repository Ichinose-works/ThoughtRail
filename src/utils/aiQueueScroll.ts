export interface AiQueueScrollPosition {
  scrollTop: number;
  anchorJobId: string | null;
  anchorOffset: number;
}

export interface AiQueueItemLayout {
  id: string;
  top: number;
  height: number;
}

export const EMPTY_AI_QUEUE_SCROLL_POSITION: AiQueueScrollPosition = {
  scrollTop: 0,
  anchorJobId: null,
  anchorOffset: 0
};

function safeNumber(value: number): number {
  return Number.isFinite(value) ? Math.max(0, value) : 0;
}

export function captureAiQueueScrollPosition(
  scrollTop: number,
  items: AiQueueItemLayout[]
): AiQueueScrollPosition {
  const safeScrollTop = safeNumber(scrollTop);
  const anchor = items.find((item) => item.top + item.height > safeScrollTop) ?? null;
  return {
    scrollTop: safeScrollTop,
    anchorJobId: anchor?.id ?? null,
    anchorOffset: anchor ? anchor.top - safeScrollTop : 0
  };
}

export function restoredAiQueueScrollTop(
  position: AiQueueScrollPosition,
  items: AiQueueItemLayout[],
  maximumScrollTop: number
): number {
  const maximum = safeNumber(maximumScrollTop);
  const anchor = position.anchorJobId
    ? items.find((item) => item.id === position.anchorJobId)
    : null;
  const desired = anchor
    ? anchor.top - position.anchorOffset
    : safeNumber(position.scrollTop);
  return Math.min(maximum, Math.max(0, desired));
}
