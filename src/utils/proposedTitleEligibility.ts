import type { ThoughtDocument } from "../types";

export function canProposeTitle(document: ThoughtDocument) {
  return !document.isDraft && document.status !== "trashed" && document.titleOrigin === "temporary" &&
    !document.titleLocked && !!document.body.trim() && !document.proposedTitle;
}
