export interface FlowSearchDocument {
  id: string;
  body: string;
}

/** Editor positions: a Windows line break stored as two characters counts as one, as it does on screen. */
export interface FlowSearchMatch {
  documentId: string;
  anchor: number;
  head: number;
}

/** What replacing one match does to the stored text, where a Windows line break is two characters. */
export interface FlowSearchEdit {
  from: number;
  to: number;
  insert: string;
}

export interface FlowReplacePlanItem {
  documentId: string;
  expectedBody: string;
  newBody: string;
  matchCount: number;
}

export interface FlowSearchPreview {
  matches: FlowSearchMatch[];
  /** One for each match, in the same order. */
  edits: FlowSearchEdit[];
  matchCount: number;
  affectedDocumentCount: number;
  replacements: FlowReplacePlanItem[];
  /** The pattern is not a valid regular expression. */
  invalid?: boolean;
}

export interface FlowSearchOptions {
  caseSensitive?: boolean;
  wholeWord?: boolean;
  regexp?: boolean;
}

const WORD = /[\p{L}\p{N}_]/u;
const wordBefore = (text: string, at: number) => WORD.test(Array.from(text.slice(Math.max(0, at - 2), at)).at(-1) ?? "");
const wordAfter = (text: string, at: number) => WORD.test(String.fromCodePoint(text.codePointAt(at) ?? 32));

function searchPattern(query: string, { caseSensitive, regexp }: FlowSearchOptions): RegExp | null {
  try {
    return new RegExp(regexp ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), `gmu${caseSensitive ? "" : "i"}`);
  } catch { return null; }
}

/** `$1` and `$&` stand for what was found, as in the single draft's own search. */
const expand = (match: RegExpMatchArray, template: string) => template.replace(/\$(?:([$&])|(\d{1,2}))/gu, (whole, sign, group) =>
  sign === "$" ? "$" : sign === "&" ? match[0] : Number(group) && Number(group) < match.length ? match[Number(group)] ?? "" : whole);

export const applyFlowEdit = (body: string, { from, to, insert }: FlowSearchEdit) => body.slice(0, from) + insert + body.slice(to);

export function buildFlowSearchPreview(
  documents: readonly FlowSearchDocument[],
  includedDocumentIds: ReadonlySet<string> | null,
  query: string,
  replacement: string,
  options: FlowSearchOptions,
  selection?: { documentId: string; from: number; to: number }
): FlowSearchPreview {
  const preview: FlowSearchPreview = { matches: [], edits: [], matchCount: 0, affectedDocumentCount: 0, replacements: [] };
  if (!query) return preview;
  const pattern = searchPattern(query, options);
  if (!pattern) return { ...preview, invalid: true };

  for (const document of documents) {
    if (selection && selection.documentId !== document.id) continue;
    if (includedDocumentIds && !includedDocumentIds.has(document.id)) continue;
    const { body } = document, text = body.replaceAll("\r\n", "\n"), edits: FlowSearchEdit[] = [];
    // Searched as the editor shows it; each Windows break before a position moves it on by one in the stored text.
    let passed = 0, extra = 0;
    const stored = (position: number) => {
      while (passed < position) { if (body.startsWith("\r\n", passed + extra)) extra++; passed++; }
      return position + extra;
    };
    for (const match of text.matchAll(pattern)) {
      const anchor = match.index, head = anchor + match[0].length;
      if (anchor === head) continue;
      if (options.wholeWord && (wordBefore(text, anchor) && wordAfter(text, anchor) || wordBefore(text, head) && wordAfter(text, head))) continue;
      if (selection && (anchor < selection.from || head > selection.to)) continue;
      preview.matches.push({ documentId: document.id, anchor, head });
      edits.push({ from: stored(anchor), to: stored(head), insert: options.regexp ? expand(match, replacement) : replacement });
    }
    if (!edits.length) continue;
    preview.edits.push(...edits);
    const newBody = edits.reduceRight(applyFlowEdit, body);
    if (newBody !== body) preview.replacements.push({ documentId: document.id, expectedBody: body, newBody, matchCount: edits.length });
  }
  preview.matchCount = preview.matches.length;
  preview.affectedDocumentCount = preview.replacements.length;
  return preview;
}
