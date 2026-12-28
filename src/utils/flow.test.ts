import { describe, expect, it } from "vitest";
import type { ThoughtDocument } from "../types";
import {
  buildFlowOverviewSegments,
  buildFlowLayoutOverviewSegments,
  closestFlowDocumentIndex,
  flowOverviewMarkers,
  flowAnchorFromItems,
  scrollTopForFlowAnchor,
  tagMarkerColor
} from "./flow";

function document(id: string, body: string): ThoughtDocument {
  return {
    id,
    title: `标题 ${id}`,
    body,
    folderId: "inbox",
    kind: "未分类",
    tags: [],
    updatedLabel: "今天",
    sequence: Number(id),
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

describe("flow navigation model", () => {
  it("uses the virtual list offsets without inflating short segments and sums grouped heights", () => {
    const docs = Array.from({length: 501}, (_, i) => document(String(i), "正文"));
    let start=0;
    const items=docs.map((_, index)=>{const size=index===1?100000:1;const item={index,start,end:start+size};start+=size;return item;});
    const segments=buildFlowLayoutOverviewSegments(docs,items,start);
    expect(segments.length).toBeLessThanOrEqual(500);
    expect(segments[0].heightPercent).toBeCloseTo(100001/start*100);
    expect(segments[1].heightPercent).toBeCloseTo(2/start*100);
    expect(segments.at(-1)!.topPercent+segments.at(-1)!.heightPercent).toBeCloseTo(100);
    items[1].end+=500; // Updated layout, not an independent overview estimate.
    expect(buildFlowLayoutOverviewSegments(docs,items,start+500)[0].heightPercent)
      .toBeCloseTo(100501/(start+500)*100);
  });
  it("uses document height to build proportional overview segments", () => {
    const segments = buildFlowOverviewSegments(
      [document("1", "短"), document("2", "很长"), document("3", "中")],
      (body) => ({ 短: 100, 很长: 300, 中: 200 })[body] ?? 1
    );
    expect(segments).toHaveLength(3);
    expect(segments[0].topPercent).toBe(0);
    expect(segments[0].heightPercent).toBeCloseTo(100 / 6);
    expect(segments[2].topPercent + segments[2].heightPercent).toBeCloseTo(100);
  });

  it("groups very large collections to keep the overview DOM bounded", () => {
    const documents = Array.from({ length: 10_000 }, (_, index) =>
      document(String(index), "正文")
    );
    const segments = buildFlowOverviewSegments(documents, () => 100, 500);
    expect(segments).toHaveLength(500);
    expect(segments[0]).toMatchObject({ startIndex: 0, endIndex: 19 });
    expect(segments.at(-1)).toMatchObject({ startIndex: 9980, endIndex: 9999 });
  });

  it("selects the mounted document nearest the viewport center", () => {
    const items = [
      { index: 4, start: 800, end: 1000 },
      { index: 5, start: 1000, end: 1300 },
      { index: 6, start: 1300, end: 1500 }
    ];
    expect(closestFlowDocumentIndex(items, 900, 500)).toBe(5);
    expect(closestFlowDocumentIndex([], 0, 500)).toBeNull();
  });

  it("captures and restores the top visible document with its exact offset", () => {
    const items = [
      { index: 0, start: 0, end: 400 },
      { index: 1, start: 400, end: 900 },
      { index: 2, start: 900, end: 1200 }
    ];
    const anchor = flowAnchorFromItems(
      items,
      [document("0", "a"), document("1", "b"), document("2", "c")],
      475
    );
    expect(anchor).toEqual({ documentId: "1", anchorOffset: -75 });
    expect(scrollTopForFlowAnchor(400, anchor?.anchorOffset ?? 0)).toBe(475);
  });

  it("keeps tag colors deterministic and points grouped search marks at the exact document", () => {
    const tagged = [
      { ...document("0", "a"), tags: ["雨夜"] },
      { ...document("1", "b"), tags: ["列车"] },
      { ...document("2", "c"), tags: [] }
    ];
    const markers = flowOverviewMarkers(
      { startIndex: 0, endIndex: 2 },
      tagged,
      new Set(["1"])
    );
    expect(markers.tagColor).toBe(tagMarkerColor("雨夜"));
    expect(tagMarkerColor("雨夜")).toBe(tagMarkerColor("雨夜"));
    expect(markers.firstSearchHitIndex).toBe(1);
  });
});
