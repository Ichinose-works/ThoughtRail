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
    let counted = 0, shortened = 0;
    const documentMatches = [...document.body.matchAll(expression)].filter(match => {
      shortened += document.body.slice(counted, match.index).split("\r\n").length - 1;
      counted = match.index;
      const anchor = match.index - shortened, head = anchor + match[0].length;
      if (selection && (anchor < selection.from || head > selection.to)) return false;
      matches.push({ documentId: document.id, anchor, head });
      return true;
    });
    if (documentMatches.length === 0) continue;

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
