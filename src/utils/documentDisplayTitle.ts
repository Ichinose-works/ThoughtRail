import type { ThoughtDocument } from "../types";

type NamedDocument = Pick<ThoughtDocument, "title" | "proposedTitle" | "titleLocked" | "titleOrigin">;

export function displayedProposal(document: NamedDocument, enabled = false): string | null {
  if (!enabled || document.titleLocked || (document.titleOrigin && document.titleOrigin !== "temporary")) return null;
  return document.proposedTitle || null;
}

/** The vault supplies a proposal only when its source body is still current. */
export function documentDisplayTitle(document: NamedDocument, showDraftTitles = false): string {
  return displayedProposal(document, showDraftTitles) ?? document.title;
}
