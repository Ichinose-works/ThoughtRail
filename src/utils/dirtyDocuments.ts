export function collectDirtyDocumentIds(
  documentIds: Iterable<string>,
  dirtyBodyIds: ReadonlySet<string>,
  dirtyViewStateIds: ReadonlySet<string>
): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const documentId of documentIds) {
    if (seen.has(documentId)) continue;
    if (!dirtyBodyIds.has(documentId) && !dirtyViewStateIds.has(documentId)) continue;
    seen.add(documentId);
    result.push(documentId);
  }
  return result;
}

export function remapDirtyDocumentId(
  dirtyIds: Set<string>,
  previousId: string,
  nextId: string
): boolean {
  if (!dirtyIds.delete(previousId)) return false;
  dirtyIds.add(nextId);
  return true;
}
