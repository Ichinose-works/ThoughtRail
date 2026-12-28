import { diffHunkIds, diffText, type DiffPart } from "./textDiff";

export interface HistoryRestoreDiff {
  parts: DiffPart[];
  changeCount: number;
  deletedCharacterCount: number;
  insertedCharacterCount: number;
}

function characterCount(value: string): number {
  return Array.from(value).length;
}

export function buildHistoryRestoreDiff(
  currentBody: string,
  historicalBody: string
): HistoryRestoreDiff {
  const parts = diffText(currentBody, historicalBody);
  return {
    parts,
    changeCount: diffHunkIds(parts).length,
    deletedCharacterCount: parts.reduce(
      (count, part) => count + (part.kind === "delete" ? characterCount(part.text) : 0),
      0
    ),
    insertedCharacterCount: parts.reduce(
      (count, part) => count + (part.kind === "insert" ? characterCount(part.text) : 0),
      0
    )
  };
}
