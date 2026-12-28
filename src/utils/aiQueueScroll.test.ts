import { describe, expect, it } from "vitest";
import {
  captureAiQueueScrollPosition,
  restoredAiQueueScrollTop
} from "./aiQueueScroll";

const items = [
  { id: "first", top: 0, height: 80 },
  { id: "second", top: 80, height: 100 },
  { id: "third", top: 180, height: 120 }
];

describe("AI queue scroll position", () => {
  it("restores the same visible job when rows above it change height", () => {
    const position = captureAiQueueScrollPosition(110, items);
    expect(position).toEqual({
      scrollTop: 110,
      anchorJobId: "second",
      anchorOffset: -30
    });

    expect(restoredAiQueueScrollTop(position, [
      { id: "first", top: 0, height: 140 },
      { id: "second", top: 140, height: 100 },
      { id: "third", top: 240, height: 120 }
    ], 300)).toBe(170);
  });

  it("falls back to the nearest valid numeric position when the anchor disappears", () => {
    const position = captureAiQueueScrollPosition(210, items);
    expect(restoredAiQueueScrollTop(position, items.slice(0, 2), 120)).toBe(120);
    expect(restoredAiQueueScrollTop({
      scrollTop: Number.NaN,
      anchorJobId: null,
      anchorOffset: 0
    }, items, 200)).toBe(0);
  });
});
