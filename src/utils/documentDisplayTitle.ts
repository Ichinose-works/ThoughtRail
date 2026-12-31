import { untranslated } from "../i18n/runtime";
import type { ThoughtDocument } from "../types";

type NamedDocument = Pick<ThoughtDocument, "title" | "proposedTitle" | "titleLocked" | "titleOrigin">;

export function displayedProposal(document: NamedDocument, enabled = false): string | null {
  if (!enabled || document.titleLocked || (document.titleOrigin && document.titleOrigin !== "temporary")) return null;
  return document.proposedTitle || null;
}

const STORED = untranslated("无标题"), SHOWN = "无标题";
const renamed = (title: string, from: string, to: string) =>
  title === from || title.startsWith(`${from} `) && /^\d+$/u.test(title.slice(from.length + 1)) ? to + title.slice(from.length) : title;
/** Libraries call a draft nobody named 无标题 3 whatever the interface language is. */
export const shownTitle = (title: string): string => renamed(title, STORED, SHOWN);
/** The title to store for what was typed, so an untouched "Untitled 3" is not taken for a new name. */
export const storedTitle = (title: string): string => renamed(title, SHOWN, STORED);
export const isUntitled = (title: string): boolean => /^无标题( \d+)?$/u.test(storedTitle(title));

/** The vault supplies a proposal only when its source body is still current. */
export function documentDisplayTitle(document: NamedDocument, showDraftTitles = false): string {
  return displayedProposal(document, showDraftTitles) ?? shownTitle(document.title);
}
