import { parser } from "@lezer/markdown";
import { editorCommentRanges, markdownWithoutComments } from "./editorComments";

export interface ThoughtRailFootnoteReference {
  id: string;
  normalizedId: string;
  from: number;
  to: number;
}

export interface ThoughtRailFootnoteDefinition {
  id: string;
  normalizedId: string;
  from: number;
  to: number;
  markerFrom: number;
  markerTo: number;
  contentFrom: number;
  contentTo: number;
  content: string;
}

export interface ThoughtRailFootnoteIndex {
  references: ThoughtRailFootnoteReference[];
  definitions: ThoughtRailFootnoteDefinition[];
}

export type ThoughtRailFootnoteOccurrence =
  | { kind: "reference"; value: ThoughtRailFootnoteReference }
  | { kind: "definition"; value: ThoughtRailFootnoteDefinition };

export interface ThoughtRailFootnoteInsertion {
  id: string;
  changes: Array<{ from: number; to: number; insert: string }>;
  cursor: number;
}

interface TextLine {
  from: number;
  to: number;
  text: string;
}

interface TextRange {
  from: number;
  to: number;
}

function normalizeFootnoteId(id: string): string {
  return id.trim().normalize("NFC");
}

function collectLines(text: string): TextLine[] {
  const lines: TextLine[] = [];
  let from = 0;
  while (from <= text.length) {
    const newline = text.indexOf("\n", from);
    const rawTo = newline === -1 ? text.length : newline;
    const to = rawTo > from && text[rawTo - 1] === "\r" ? rawTo - 1 : rawTo;
    lines.push({ from, to, text: text.slice(from, to) });
    if (newline === -1) break;
    from = newline + 1;
  }
  return lines;
}

function collectLiteralRanges(text: string): TextRange[] {
  const ranges: TextRange[] = editorCommentRanges(text);
  parser.parse(markdownWithoutComments(text)).iterate({ enter(node) {
    if (["InlineCode", "FencedCode", "CodeBlock", "CommentBlock", "Comment"].includes(node.name)) {
      ranges.push({ from: node.from, to: node.to });
      return false;
    }
  } });
  return ranges;
}

function isInsideRanges(from: number, to: number, ranges: TextRange[]): boolean {
  return ranges.some((range) => from < range.to && to > range.from);
}

export function parseThoughtRailFootnotes(text: string): ThoughtRailFootnoteIndex {
  if (!text.includes("[^")) return { references: [], definitions: [] };
  const lines = collectLines(text);
  const literalRanges = collectLiteralRanges(text);
  const definitions: ThoughtRailFootnoteDefinition[] = [];

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex];
    const match = /^( {0,3})\[\^([^\]\s\[]+)\]:[ \t]*(.*)$/.exec(line.text);
    if (!match) continue;
    const markerFrom = line.from + match[1].length;
    const id = match[2];
    const normalizedId = normalizeFootnoteId(id);
    if (!normalizedId) continue;

    const markerTo = line.from + line.text.indexOf("]:") + 2;
    if (isInsideRanges(markerFrom, markerTo, literalRanges)) continue;
    const firstContent = match[3];
    const firstContentFrom = line.to - firstContent.length;
    const contentLines = [firstContent];
    let definitionTo = line.to;
    let contentTo = line.to;

    let continuationIndex = lineIndex + 1;
    while (continuationIndex < lines.length) {
      if (/^(?:\t| {2,})$/.test(lines[continuationIndex].text)) {
        contentLines.push("");
        definitionTo = contentTo = lines[continuationIndex].to;
        continuationIndex += 1;
        continue;
      }
      let next = continuationIndex;
      // Empty separator lines belong to a note only when an indented paragraph
      // follows. Keep legacy two-space continuations readable; new input uses four.
      while (next < lines.length && !lines[next].text.trim()) next += 1;
      if (next === lines.length) break;
      const continuation = lines[next];
      if (/^ {0,3}\[\^[^\]\s\[]+\]:/.test(continuation.text)) break;
      const continuationMatch = /^(?:\t| {4}| {2})(.*)$/.exec(continuation.text);
      if (!continuationMatch) break;
      while (continuationIndex < next) { contentLines.push(""); continuationIndex += 1; }
      contentLines.push(continuationMatch[1]);
      definitionTo = continuation.to;
      contentTo = continuation.to;
      continuationIndex += 1;
    }

    definitions.push({
      id,
      normalizedId,
      from: line.from,
      to: definitionTo,
      markerFrom,
      markerTo,
      contentFrom: firstContentFrom,
      contentTo,
      content: contentLines.join("\n").trim()
    });
    lineIndex = continuationIndex - 1;
  }

  const references: ThoughtRailFootnoteReference[] = [];
  for (const match of text.matchAll(/\[\^([^\]\s\[]+)\]/g)) {
    const from = match.index ?? 0;
    const to = from + match[0].length;
    let slashes = 0;
    for (let before = from - 1; before >= 0 && text[before] === "\\"; before -= 1) slashes += 1;
    if (slashes % 2 || isInsideRanges(from, to, literalRanges) || isInsideRanges(from, to, definitions)) continue;
    const id = match[1].trim();
    const normalizedId = normalizeFootnoteId(id);
    if (!normalizedId) continue;
    references.push({ id, normalizedId, from, to });
  }

  return { references, definitions };
}

/** Neutralize only footnote structure in parser input, never in the saved text.
 * Markdown otherwise treats a definition as a link and its paragraphs as code. */
export function markdownWithoutFootnoteStructure(text: string): string {
  const definitions = parseThoughtRailFootnotes(text).definitions;
  const spans: TextRange[] = [];
  for (const definition of definitions) {
    spans.push({ from: definition.from, to: definition.contentFrom });
    for (const line of collectLines(text.slice(definition.from, definition.to)).slice(1)) {
      const indentation = /^[ \t]+/.exec(line.text)?.[0];
      if (indentation && line.text.trim()) spans.push({ from: definition.from + line.from, to: definition.from + line.from + indentation.length });
    }
  }
  let result = "", from = 0;
  for (const span of spans) {
    result += text.slice(from, span.from) + text.slice(span.from, span.to).replace(/[^\r\n]/g, "\u200b");
    from = span.to;
  }
  return result + text.slice(from);
}

export function findThoughtRailFootnoteDefinition(
  index: ThoughtRailFootnoteIndex,
  normalizedId: string
): ThoughtRailFootnoteDefinition | undefined {
  return index.definitions.find((definition) => definition.normalizedId === normalizedId);
}

export function findThoughtRailFootnoteReference(
  index: ThoughtRailFootnoteIndex,
  normalizedId: string
): ThoughtRailFootnoteReference | undefined {
  return index.references.find((reference) => reference.normalizedId === normalizedId);
}

export function findThoughtRailFootnoteAt(
  index: ThoughtRailFootnoteIndex,
  position: number
): ThoughtRailFootnoteOccurrence | null {
  const reference = index.references.find(
    (candidate) => position >= candidate.from && position <= candidate.to
  );
  if (reference) return { kind: "reference", value: reference };
  const definition = index.definitions.find(
    (candidate) => position >= candidate.markerFrom && position <= candidate.markerTo
  );
  return definition ? { kind: "definition", value: definition } : null;
}

export function buildThoughtRailFootnoteInsertion(
  text: string,
  insertionAt: number
): ThoughtRailFootnoteInsertion {
  const safeInsertionAt = Math.max(0, Math.min(text.length, insertionAt));
  const index = parseThoughtRailFootnotes(text);
  const numericIds = [...index.references, ...index.definitions]
    .map((entry) => entry.normalizedId)
    .filter((id) => /^\d+$/.test(id))
    .map(Number)
    .filter(Number.isSafeInteger);
  const id = String((numericIds.length === 0 ? 0 : Math.max(...numericIds)) + 1);
  const reference = `[^${id}]`;
  const definition = `[^${id}]: `;

  if (safeInsertionAt === text.length) {
    const insert = `${reference}\n\n${definition}`;
    return {
      id,
      changes: [{ from: safeInsertionAt, to: safeInsertionAt, insert }],
      cursor: text.length + insert.length
    };
  }

  const separator = text.endsWith("\n\n") ? "" : text.endsWith("\n") ? "\n" : "\n\n";
  const appendedDefinition = `${separator}${definition}`;
  return {
    id,
    changes: [
      { from: safeInsertionAt, to: safeInsertionAt, insert: reference },
      { from: text.length, to: text.length, insert: appendedDefinition }
    ],
    cursor: text.length + reference.length + appendedDefinition.length
  };
}
