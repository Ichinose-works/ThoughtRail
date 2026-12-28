export interface FlowSearchDocument {
  id: string;
  body: string;
}

export interface FlowSearchMatch {
  documentId: string;
  anchor: number;
  head: number;
}

export interface FlowReplacePlanItem {
  documentId: string;
  expectedBody: string;
  newBody: string;
  matchCount: number;
}

export interface FlowSearchPreview {
  matches: FlowSearchMatch[];
  matchCount: number;
  affectedDocumentCount: number;
  replacements: FlowReplacePlanItem[];
}

function escapeRegularExpression(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function buildFlowSearchPreview(
  documents: readonly FlowSearchDocument[],
  includedDocumentIds: ReadonlySet<string> | null,
  query: string,
  replacement: string,
  caseSensitive: boolean,
  selection?: { documentId: string; from: number; to: number }
): FlowSearchPreview {
  if (!query) {
    return {
      matches: [],
      matchCount: 0,
      affectedDocumentCount: 0,
      replacements: []
    };
  }

  const flags = caseSensitive ? "gu" : "giu";
  const pattern = escapeRegularExpression(query);
  const matches: FlowSearchMatch[] = [];
  const replacements: FlowReplacePlanItem[] = [];

  for (const document of documents) {
    if (selection && selection.documentId !== document.id) continue;
    if (includedDocumentIds && !includedDocumentIds.has(document.id)) continue;
    const expression = new RegExp(pattern, flags);
    const documentMatches = [...document.body.matchAll(expression)].filter(match => !selection ||
      (match.index >= selection.from && match.index + match[0].length <= selection.to));
    if (documentMatches.length === 0) continue;

    for (const match of documentMatches) {
      const anchor = match.index ?? 0;
      matches.push({
        documentId: document.id,
        anchor,
        head: anchor + match[0].length
      });
    }
    let newBody = document.body;
    for (const match of [...documentMatches].reverse()) {
      newBody = newBody.slice(0, match.index) + replacement + newBody.slice(match.index + match[0].length);
    }
    if (newBody !== document.body) {
      replacements.push({
        documentId: document.id,
        expectedBody: document.body,
        newBody,
        matchCount: documentMatches.length
      });
    }
  }

  return {
    matches,
    matchCount: matches.length,
    affectedDocumentCount: replacements.length,
    replacements
  };
}
