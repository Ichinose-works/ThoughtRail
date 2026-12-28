import type {
  DocumentRelation,
  DocumentRelationType,
  ThoughtDocument
} from "../types";

export const DOCUMENT_RELATION_OPTIONS: ReadonlyArray<{
  value: DocumentRelationType;
  label: string;
  help: string;
}> = [
  { value: "sequel_of", label: "续作于", help: "当前文档是目标文档的续作" },
  { value: "derived_from", label: "衍生自", help: "当前文档由目标文档衍生" },
  { value: "related_to", label: "相关于", help: "两篇文档建立双向相关关系" }
];

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/\s+/gu, " ").trim();
}

export function relationDisplayLabel(relation: DocumentRelation): string {
  if (relation.relationType === "related_to") return "相关于";
  if (relation.relationType === "sequel_of") {
    return relation.direction === "outgoing" ? "续作于" : "续作";
  }
  return relation.direction === "outgoing" ? "衍生自" : "衍生作品";
}

export function relationAlreadyExists(
  relations: readonly DocumentRelation[],
  currentDocumentId: string,
  targetDocumentId: string,
  relationType: DocumentRelationType
): boolean {
  return relations.some((relation) => {
    if (relation.relationType !== relationType) return false;
    if (relationType === "related_to") {
      return relation.relatedDocumentId === targetDocumentId;
    }
    return relation.fromDocumentId === currentDocumentId
      && relation.toDocumentId === targetDocumentId;
  });
}

export function filterRelationCandidates(
  documents: readonly ThoughtDocument[],
  currentDocumentId: string,
  query: string,
  limit = 12,
  displayTitle: (document: ThoughtDocument) => string = document => document.title
): ThoughtDocument[] {
  const normalizedQuery = normalizeSearchText(query);
  const candidates = documents.filter(
    (document) => !document.isDraft && document.id !== currentDocumentId
  );
  if (!normalizedQuery) {
    return [...candidates]
      .sort((left, right) =>
        (right.updatedAt ?? 0) - (left.updatedAt ?? 0)
        || left.sequence - right.sequence
        || left.id.localeCompare(right.id)
      )
      .slice(0, limit);
  }
  return candidates
    .map((document) => {
      const titles = [normalizeSearchText(document.title), normalizeSearchText(displayTitle(document))];
      const metadata = normalizeSearchText(
        [document.kind, document.seriesName ?? "", ...document.tags].join(" ")
      );
      const score = titles.some(title => title.startsWith(normalizedQuery))
        ? 0
        : titles.some(title => title.includes(normalizedQuery))
          ? 1
          : metadata.includes(normalizedQuery)
            ? 2
            : normalizeSearchText(document.body).includes(normalizedQuery)
              ? 3
              : Number.POSITIVE_INFINITY;
      return { document, score };
    })
    .filter(({ score }) => Number.isFinite(score))
    .sort((left, right) =>
      left.score - right.score
      || (right.document.updatedAt ?? 0) - (left.document.updatedAt ?? 0)
      || left.document.sequence - right.document.sequence
      || left.document.id.localeCompare(right.document.id)
    )
    .slice(0, limit)
    .map(({ document }) => document);
}
