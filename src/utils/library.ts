import type { EditorRevealRequest, SemanticSearchHit, ThoughtDocument, ThoughtFolder } from "../types";
import { displayedProposal, shownTitle } from "./documentDisplayTitle";
import { documentTypeLabel } from "./documentTypes";

export const RECENT_FOLDER_ID = "recent";
export const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const TAG_VIEW_PREFIX = "tag:";
export const ROOT_FOLDER_ID = "inbox";
export const ROOT_FOLDER_LABEL = "未整理";
export const ROOT_FOLDER_DETAIL_LABEL = "未整理（未归入文件夹）";

export function folderDisplayName(folderId: string, folders: readonly ThoughtFolder[]): string {
  if (folderId === ROOT_FOLDER_ID) return ROOT_FOLDER_LABEL;
  return folders.find((folder) => folder.id === folderId)?.name ?? "";
}

export function tagViewId(tagName: string): string {
  return `${TAG_VIEW_PREFIX}${encodeURIComponent(tagName)}`;
}

export function tagNameFromViewId(viewId: string): string | null {
  if (!viewId.startsWith(TAG_VIEW_PREFIX)) return null;
  try {
    return decodeURIComponent(viewId.slice(TAG_VIEW_PREFIX.length));
  } catch {
    return null;
  }
}

export function publicFolderRoute(viewId: string, publicTags: ReadonlySet<string>, fallback: string): string {
  if (!viewId.startsWith(TAG_VIEW_PREFIX)) return viewId;
  const name = tagNameFromViewId(viewId);
  return name && publicTags.has(name) ? viewId : fallback;
}

export interface FolderTreeItem extends ThoughtFolder {
  depth: number;
}

export type DocumentSearchMatchField = "title" | "body" | "type" | "series" | "tag" | "folder" | "semantic";
export type DocumentSearchFields = "all" | "title" | "body";

export interface DocumentSearchMatch {
  field: DocumentSearchMatchField;
  label: string;
  snippet: string;
  highlightStart: number;
  highlightEnd: number;
  documentStart: number | null;
  documentEnd: number | null;
  /** The exact body searched, used to validate offsets against the live editor. */
  sourceBody?: string;
}

function searchPatterns(query: string) {
  const tokens = new Map(query.trim().split(/\s+/u).filter(Boolean).map(token => [token.toLowerCase(), token]));
  return Array.from(tokens.values(), token => new RegExp(token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "igu"));
}

function compactSnippet(value: string, matchIndex: number, matchLength: number) {
  const contextBefore = 4;
  const contextAfter = 64;
  const rawStart = Math.max(0, matchIndex - contextBefore);
  const rawEnd = Math.min(value.length, matchIndex + matchLength + contextAfter);
  const prefix = rawStart > 0 ? "…" : "";
  const suffix = rawEnd < value.length ? "…" : "";
  const before = value.slice(rawStart, matchIndex).replace(/\s+/gu, " ");
  const matched = value.slice(matchIndex, matchIndex + matchLength).replace(/\s+/gu, " ");
  const after = value.slice(matchIndex + matchLength, rawEnd).replace(/\s+/gu, " ");
  return {
    snippet: `${prefix}${before}${matched}${after}${suffix}`,
    highlightStart: prefix.length + before.length,
    highlightEnd: prefix.length + before.length + matched.length
  };
}

interface SearchField { field: DocumentSearchMatchField; label: string; value: string }

function matchingFields(
  document: ThoughtDocument,
  patterns: RegExp[],
  folders: ThoughtFolder[],
  scope: DocumentSearchFields,
  showDraftTitles: boolean
): SearchField[] {
  if (!patterns.length) return [];
  const fields: SearchField[] = [];
  if (scope !== "body") {
    const proposal = document.proposedTitle !== document.title && displayedProposal(document, showDraftTitles);
    if (proposal) fields.push({ field: "title", label: "拟题", value: proposal });
    fields.push({ field: "title", label: proposal ? "正式标题" : "标题", value: shownTitle(document.title) });
  }
  if (scope !== "title") fields.push({ field: "body", label: "正文", value: document.body });
  if (scope === "all") fields.push(
    { field: "series", label: "系列", value: document.seriesName ?? "" },
    ...document.tags.map(value => ({ field: "tag" as const, label: "标签", value })),
    { field: "type", label: "类型", value: documentTypeLabel(document.kind) },
    { field: "folder", label: "文件夹", value: folderDisplayName(document.folderId, folders) }
  );
  return patterns.every(pattern => fields.some(({ value }) => {
    pattern.lastIndex = 0;
    return pattern.test(value);
  })) ? fields : [];
}

/** Merge the per-term matches in source order without collecting the entire document's snippets. */
function* searchRanges(fields: SearchField[], patterns: RegExp[]) {
  for (const field of fields) {
    const pending = patterns.map(pattern => { pattern.lastIndex = 0; return pattern.exec(field.value); });
    let lastStart = -1, lastEnd = -1;
    for (;;) {
      let first: RegExpExecArray | null = null, winner = 0;
      for (let i = 0; i < pending.length; i++) {
        const match = pending[i];
        if (match && (!first || match.index < first.index || (match.index === first.index && match[0].length > first[0].length))) {
          first = match; winner = i;
        }
      }
      if (!first) break;
      const from = first.index, to = from + first[0].length;
      if (from !== lastStart || to !== lastEnd) yield { field, from, to };
      lastStart = from; lastEnd = to;
      pending[winner] = patterns[winner].exec(field.value);
    }
  }
}

function snippetFor({ field: { field, label, value }, from, to }: { field: SearchField; from: number; to: number }): DocumentSearchMatch {
  return { field, label, ...compactSnippet(value, from, to - from),
    documentStart: field === "body" ? from : null, documentEnd: field === "body" ? to : null,
    ...(field === "body" && { sourceBody: value }) };
}

export interface DocumentSearchOccurrences {
  count: number;
  fields: Array<{ label: string; count: number }>;
  first: DocumentSearchMatch | null;
  page: (start: number, limit: number) => DocumentSearchMatch[];
}

export function documentSearchOccurrences(document: ThoughtDocument, query: string, folders: ThoughtFolder[] = [],
  scope: DocumentSearchFields = "all", showDraftTitles = false): DocumentSearchOccurrences {
  const patterns = searchPatterns(query);
  const fields = matchingFields(document, patterns, folders, scope, showDraftTitles);
  const counts = new Map<string, number>();
  let count = 0, first: DocumentSearchMatch | null = null;
  for (const range of searchRanges(fields, patterns)) {
    if (count++ === 0) first = snippetFor(range);
    const label = range.field.label;
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return { count, first, fields: Array.from(counts, ([label, count]) => ({ label, count })), page(start, limit) {
    const result: DocumentSearchMatch[] = [];
    let index = 0;
    for (const range of searchRanges(fields, patterns)) {
      if (index++ < start) continue;
      if (result.length >= limit) break;
      result.push(snippetFor(range));
    }
    return result;
  } };
}

function firstMatch(document: ThoughtDocument, patterns: RegExp[], folders: ThoughtFolder[], scope: DocumentSearchFields, showDraftTitles: boolean) {
  const result = searchRanges(matchingFields(document, patterns, folders, scope, showDraftTitles), patterns).next();
  return result.done ? null : snippetFor(result.value);
}

export function findDocumentSearchMatch(document: ThoughtDocument, query: string, folders: ThoughtFolder[] = [],
  scope: DocumentSearchFields = "all", showDraftTitles = false): DocumentSearchMatch | null {
  return firstMatch(document, searchPatterns(query), folders, scope, showDraftTitles);
}

export function storedOffsetFromEditor(text: string, offset: number): number {
  let stored = offset;
  for (let i = text.indexOf("\r\n"); i >= 0 && i < stored; i = text.indexOf("\r\n", i + 2)) stored++;
  return stored;
}

/** Older result rows can survive a save or IME flush. Only relocate an unambiguous passage. */
export function resolveEditorReveal(request: Pick<EditorRevealRequest, "anchor" | "head" | "sourceBody">,
  currentBody: string): { anchor: number; head: number } | null {
  const { anchor, head, sourceBody } = request;
  if (sourceBody === undefined || sourceBody === currentBody) {
    return { anchor: Math.max(0, Math.min(anchor, currentBody.length)), head: Math.max(0, Math.min(head, currentBody.length)) };
  }
  if (anchor < 0 || head <= anchor || head > sourceBody.length) return null;
  // A Windows import may retain CRLF in the vault while CodeMirror exposes LF positions.
  if (sourceBody.includes("\r") || currentBody.includes("\r")) {
    const normalized = currentBody.replace(/\r\n?/g, "\n");
    const range = resolveEditorReveal({ sourceBody: sourceBody.replace(/\r\n?/g, "\n"),
      anchor: sourceBody.slice(0, anchor).replace(/\r\n/g, "\n").length,
      head: sourceBody.slice(0, head).replace(/\r\n/g, "\n").length }, normalized);
    return range && normalized !== currentBody
      ? { anchor: storedOffsetFromEditor(currentBody, range.anchor), head: storedOffsetFromEditor(currentBody, range.head) } : range;
  }
  for (const radius of [32, 16, 8, 4]) {
    const start = Math.max(0, anchor - radius);
    const passage = sourceBody.slice(start, head + radius);
    const at = currentBody.indexOf(passage);
    if (at < 0 || currentBody.lastIndexOf(passage) !== at || sourceBody.lastIndexOf(passage) !== start || sourceBody.indexOf(passage) !== start) continue;
    return { anchor: at + anchor - start, head: at + head - start };
  }
  return null;
}

function compareFolders(left: ThoughtFolder, right: ThoughtFolder): number {
  return left.rank.localeCompare(right.rank) || left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
}

export function flattenFolderTree(folders: ThoughtFolder[]): FolderTreeItem[] {
  const visibleFolders = folders.filter((folder) => folder.id !== ROOT_FOLDER_ID);
  const byParent = new Map<string | null, ThoughtFolder[]>();
  const knownIds = new Set(visibleFolders.map((folder) => folder.id));
  for (const folder of visibleFolders) {
    const parentId = folder.parentId && knownIds.has(folder.parentId) ? folder.parentId : null;
    const siblings = byParent.get(parentId) ?? [];
    siblings.push(folder);
    byParent.set(parentId, siblings);
  }
  for (const siblings of byParent.values()) siblings.sort(compareFolders);

  const result: FolderTreeItem[] = [];
  const visited = new Set<string>();
  function append(parentId: string | null, depth: number) {
    for (const folder of byParent.get(parentId) ?? []) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      result.push({ ...folder, depth });
      append(folder.id, depth + 1);
    }
  }
  append(null, 0);
  for (const folder of visibleFolders.sort(compareFolders)) {
    if (!visited.has(folder.id)) result.push({ ...folder, depth: 0 });
  }
  return result;
}

export function filterDocumentsForView(
  documents: ThoughtDocument[],
  activeFolderId: string,
  query: string,
  now = Date.now(),
  folders: ThoughtFolder[] = [],
  scope: DocumentSearchFields = "all",
  showDraftTitles = false
): ThoughtDocument[] {
  const patterns = searchPatterns(query);
  const filtered = documents.filter((document) => {
    if (document.draftVisible === false || document.status === "trashed") return false;
    const activeTag = tagNameFromViewId(activeFolderId)?.toLocaleLowerCase() ?? null;
    const belongsToView =
      activeFolderId === "all" ||
      (activeFolderId === RECENT_FOLDER_ID
        ? (document.updatedAt ?? 0) >= now - RECENT_WINDOW_MS
        : activeTag
          ? document.tags.some((tag) => tag.toLocaleLowerCase() === activeTag)
          : document.folderId === activeFolderId);
    if (!belongsToView) return false;
    return !patterns.length || matchingFields(document, patterns, folders, scope, showDraftTitles).length > 0;
  });
  if (activeFolderId !== RECENT_FOLDER_ID) return filtered;
  return [...filtered].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
}

export function rankDocumentsForHybridSearch(
  documents: ThoughtDocument[],
  activeFolderId: string,
  query: string,
  semanticHits: SemanticSearchHit[],
  now = Date.now(),
  folders: ThoughtFolder[] = [],
  scope: DocumentSearchFields = "all",
  showDraftTitles = false
): ThoughtDocument[] {
  if (!query.trim()) return filterDocumentsForView(documents, activeFolderId, "", now, folders);
  const documentsInView = filterDocumentsForView(documents, activeFolderId, "", now, folders);
  const patterns = searchPatterns(query);
  // Current embeddings combine fields; limited-field search explicitly uses keywords.
  const semanticById = new Map((scope === "all" ? semanticHits : []).map((hit) => [hit.documentId, hit]));
  const fieldBoost: Record<DocumentSearchMatchField, number> = {
    title: 0.5,
    body: 0.35,
    series: 0.25,
    tag: 0.25,
    type: 0.15,
    folder: 0.1,
    semantic: 0
  };
  return documentsInView
    .map((document, originalIndex) => {
      const match = firstMatch(document, patterns, folders, scope, showDraftTitles);
      const semantic = semanticById.get(document.id);
      if (!match && (!semantic || semantic.score < 0.4)) return null;
      const score = match
        ? 2 + fieldBoost[match.field] + Math.max(0, semantic?.score ?? 0) * 0.25
        : semantic!.score;
      return { document, score, originalIndex };
    })
    .filter((item): item is { document: ThoughtDocument; score: number; originalIndex: number } => Boolean(item))
    .sort((left, right) => right.score - left.score || left.originalIndex - right.originalIndex)
    .map(({ document }) => document);
}
