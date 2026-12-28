import type { FlowViewAnchor, ThoughtDocument } from "../types";

export interface FlowOverviewSegment {
  key: string;
  startIndex: number;
  endIndex: number;
  topPercent: number;
  heightPercent: number;
  title: string;
}

export interface MeasuredFlowItem {
  index: number;
  start: number;
  end: number;
}

const TAG_MARKER_COLORS = [
  "#5f837c",
  "#6d7894",
  "#806d99",
  "#9a765e",
  "#5d7891",
  "#8a6f78",
  "#708459"
] as const;

export interface FlowOverviewMarkers {
  tagColor: string | null;
  firstSearchHitIndex: number | null;
}

export function tagMarkerColor(tagName: string): string {
  let hash = 0;
  for (const character of tagName.normalize("NFKC")) {
    hash = (Math.imul(hash, 31) + (character.codePointAt(0) ?? 0)) >>> 0;
  }
  return TAG_MARKER_COLORS[hash % TAG_MARKER_COLORS.length];
}

export function flowOverviewMarkers(
  segment: Pick<FlowOverviewSegment, "startIndex" | "endIndex">,
  documents: readonly ThoughtDocument[],
  searchHitDocumentIds: ReadonlySet<string>
): FlowOverviewMarkers {
  let tagColor: string | null = null;
  let firstSearchHitIndex: number | null = null;
  for (let index = segment.startIndex; index <= segment.endIndex; index += 1) {
    const document = documents[index];
    if (!document) continue;
    if (!tagColor && document.tags[0]) tagColor = tagMarkerColor(document.tags[0]);
    if (firstSearchHitIndex === null && searchHitDocumentIds.has(document.id)) {
      firstSearchHitIndex = index;
    }
    if (tagColor && firstSearchHitIndex !== null) break;
  }
  return { tagColor, firstSearchHitIndex };
}

export function buildFlowOverviewSegments(
  documents: ThoughtDocument[],
  estimateHeight: (body: string) => number,
  maxSegments = 500,
  displayTitle: (document: ThoughtDocument) => string = document => document.title
): FlowOverviewSegment[] {
  if (documents.length === 0 || maxSegments <= 0) return [];
  const groupSize = Math.max(1, Math.ceil(documents.length / maxSegments));
  const groups: Array<{
    startIndex: number;
    endIndex: number;
    weight: number;
  }> = [];

  for (let startIndex = 0; startIndex < documents.length; startIndex += groupSize) {
    const endIndex = Math.min(documents.length - 1, startIndex + groupSize - 1);
    let weight = 0;
    for (let index = startIndex; index <= endIndex; index += 1) {
      weight += Math.max(1, estimateHeight(documents[index].body));
    }
    groups.push({ startIndex, endIndex, weight });
  }

  const totalWeight = groups.reduce((total, group) => total + group.weight, 0);
  let consumedWeight = 0;
  return groups.map((group) => {
    const first = documents[group.startIndex];
    const last = documents[group.endIndex];
    const segment = {
      key: `${first.id}:${last.id}`,
      startIndex: group.startIndex,
      endIndex: group.endIndex,
      topPercent: (consumedWeight / totalWeight) * 100,
      heightPercent: (group.weight / totalWeight) * 100,
      title:
        group.startIndex === group.endIndex
          ? displayTitle(first)
          : `${displayTitle(first)} ～ ${displayTitle(last)}（${group.endIndex - group.startIndex + 1} 篇）`
    };
    consumedWeight += group.weight;
    return segment;
  });
}

export function closestFlowDocumentIndex(
  items: MeasuredFlowItem[],
  scrollTop: number,
  viewportHeight: number
): number | null {
  if (items.length === 0) return null;
  const viewportCenter = scrollTop + viewportHeight / 2;
  let closest = items[0];
  let closestDistance = Math.abs((closest.start + closest.end) / 2 - viewportCenter);
  for (const item of items.slice(1)) {
    const distance = Math.abs((item.start + item.end) / 2 - viewportCenter);
    if (distance < closestDistance) {
      closest = item;
      closestDistance = distance;
    }
  }
  return closest.index;
}

export function buildFlowLayoutOverviewSegments(
  documents: ThoughtDocument[], items: readonly MeasuredFlowItem[], totalHeight: number, maxSegments = 500,
  displayTitle: (document: ThoughtDocument) => string = document => document.title
): FlowOverviewSegment[] {
  if (!documents.length || totalHeight <= 0 || maxSegments <= 0) return [];
  const groupSize = Math.max(1, Math.ceil(documents.length / maxSegments));
  const segments: FlowOverviewSegment[] = [];
  for (let startIndex = 0; startIndex < documents.length; startIndex += groupSize) {
    const endIndex = Math.min(documents.length - 1, startIndex + groupSize - 1);
    const start = items[startIndex], end = items[endIndex];
    if (!start || !end) continue;
    const first = documents[startIndex], last = documents[endIndex];
    segments.push({ key: `${first.id}:${last.id}`, startIndex, endIndex,
      topPercent: start.start / totalHeight * 100,
      heightPercent: (end.end - start.start) / totalHeight * 100,
      title: startIndex === endIndex ? displayTitle(first) : `${displayTitle(first)} ～ ${displayTitle(last)}（${endIndex-startIndex+1} 篇）` });
  }
  return segments;
}

export function flowAnchorFromItems(
  items: MeasuredFlowItem[],
  documents: ThoughtDocument[],
  scrollTop: number
): FlowViewAnchor | null {
  if (items.length === 0) return null;
  const anchorItem = items.find((item) => item.end > scrollTop) ?? items.at(-1);
  const document = anchorItem ? documents[anchorItem.index] : null;
  if (!anchorItem || !document) return null;
  return {
    documentId: document.id,
    anchorOffset: anchorItem.start - scrollTop
  };
}

export function scrollTopForFlowAnchor(itemStart: number, anchorOffset: number): number {
  return Math.max(0, itemStart - anchorOffset);
}
