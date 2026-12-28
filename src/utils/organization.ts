import type { AiOrganizationPreparation, ThoughtDocument } from "../types";

function sameTags(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  const sortedLeft = [...left].sort((a, b) => a.localeCompare(b));
  const sortedRight = [...right].sort((a, b) => a.localeCompare(b));
  return sortedLeft.every((tag, index) => tag === sortedRight[index]);
}

export function canRefreshFromOrganizationPreparation(
  dirty: boolean,
  localBody: string | undefined,
  preparedBody: string
): boolean {
  return !dirty && localBody === preparedBody;
}

export function organizationPreparationMatchesDocument(
  preparation: AiOrganizationPreparation,
  current: ThoughtDocument | undefined
): boolean {
  if (!current) return false;
  const expected = preparation.document;
  return (
    current.id === expected.id &&
    current.title === expected.title &&
    current.titleOrigin === expected.titleOrigin &&
    current.titleLocked === expected.titleLocked &&
    current.body === expected.body &&
    current.folderId === expected.folderId &&
    current.status === expected.status &&
    current.kind === expected.kind &&
    current.typeLocked === expected.typeLocked &&
    (current.seriesName ?? "") === (expected.seriesName ?? "") &&
    current.seriesLocked === expected.seriesLocked &&
    current.updatedAt === expected.updatedAt &&
    sameTags(current.tags, expected.tags)
  );
}
