import { describe, expect, it } from "vitest";
import type { DocumentRelation, ThoughtDocument } from "../types";
import {
  filterRelationCandidates,
  relationAlreadyExists,
  relationDisplayLabel
} from "./documentRelations";

function document(id: string, title: string, body = "正文"): ThoughtDocument {
  return {
    id,
    title,
    body,
    folderId: "inbox",
    kind: "灵感碎片",
    tags: [],
    updatedLabel: "今天",
    updatedAt: Number(id),
    sequence: Number(id),
    viewState: { documentId: id, anchor: 0, head: 0, scrollTop: 0, updatedAt: 0 }
  };
}

function relation(patch: Partial<DocumentRelation> = {}): DocumentRelation {
  return {
    id: "relation",
    fromDocumentId: "2",
    toDocumentId: "1",
    relationType: "sequel_of",
    direction: "outgoing",
    relatedDocumentId: "1",
    relatedTitle: "起点",
    relatedStatus: "inbox",
    createdAt: 1,
    ...patch
  };
}

describe("document relations", () => {
  it("uses direction-aware Chinese labels", () => {
    expect(relationDisplayLabel(relation())).toBe("续作于");
    expect(relationDisplayLabel(relation({ direction: "incoming" }))).toBe("续作");
    expect(relationDisplayLabel(relation({
      relationType: "derived_from",
      direction: "incoming"
    }))).toBe("衍生作品");
    expect(relationDisplayLabel(relation({
      relationType: "related_to",
      direction: "mutual"
    }))).toBe("相关于");
  });

  it("recognizes only the same outgoing directed relation as a duplicate", () => {
    const relations = [relation()];
    expect(relationAlreadyExists(relations, "2", "1", "sequel_of")).toBe(true);
    expect(relationAlreadyExists(relations, "1", "2", "sequel_of")).toBe(false);
  });

  it("treats related-to as mutual when checking duplicates", () => {
    const relations = [relation({
      fromDocumentId: "1",
      toDocumentId: "2",
      relationType: "related_to",
      direction: "mutual",
      relatedDocumentId: "2"
    })];
    expect(relationAlreadyExists(relations, "1", "2", "related_to")).toBe(true);
  });

  it("searches title and body, excludes the current draft, and orders recent blank results", () => {
    const current = document("1", "当前");
    const titleHit = document("2", "雨夜列车");
    const bodyHit = document("3", "别的标题", "列车穿过雨夜");
    const draft = { ...document("4", "雨夜草稿"), isDraft: true };
    expect(filterRelationCandidates([current, bodyHit, titleHit, draft], "1", "雨夜")
      .map(({ id }) => id)).toEqual(["2", "3"]);
    expect(filterRelationCandidates([current, bodyHit, titleHit], "1", "")
      .map(({ id }) => id)).toEqual(["3", "2"]);
  });
});
