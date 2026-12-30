import { diffText } from "../utils/textDiff";
import { storedOffsetFromEditor } from "../utils/library";

/**
 * A passage of a manuscript that is set aside in a side draft. The text stays in the manuscript;
 * positions count every line break as one. `lead` and `tail` are the line breaks hidden with it.
 */
export interface Passage { id: string; sideId: string; from: number; to: number; lead: number; tail: number }
export interface TextRange { from: number; to: number }

const NONE: readonly Passage[] = [];
const lines = (body: string) => body.includes("\r") ? body.replace(/\r\n?/g, "\n") : body;

/** The passage with the line breaks hidden along with it. */
export const extentOf = (passage: Passage): TextRange => ({ from: passage.from - passage.lead, to: passage.to + passage.tail });

/*
 * Positions belong to one exact text. The last few texts of a document are kept with theirs: what
 * its editor holds, what is being saved and what another window stored may all differ for a moment.
 */
interface Version { body: string; passages: readonly Passage[]; at: number }
const versions = new Map<string, Version[]>();
const KEPT = 4;

export function samePassages(a: readonly Passage[], b: readonly Passage[]) {
  return a.length === b.length && a.every((passage, index) => (Object.keys(passage) as (keyof Passage)[])
    .every(key => passage[key] === b[index][key]));
}

/** `at` is when the library stored this state. Without it, this is a change made here, ahead of all that was read so far. */
export function rememberPassages(id: string, body: string, passages: readonly Passage[] = NONE, at?: number) {
  const known = versions.get(id);
  if (!known && !passages.length) return;
  const text = lines(body), previous = known?.find(version => version.body === text);
  const time = at ?? Math.floor(Math.max(0, ...known?.map(version => version.at) ?? [])) + .5;
  // A slow answer must not undo what a later one said about the same text.
  if (previous && previous.at > time) return;
  const next = { body: text, passages: previous && samePassages(previous.passages, passages) ? previous.passages : passages, at: time };
  // A passage that has ended is over for every earlier text too, should the writing come back to it.
  const earlier = known?.filter(version => version !== previous).map(version => {
    const left = version.at > time ? version.passages : version.passages.filter(passage => passages.some(other => other.id === passage.id));
    return left.length === version.passages.length ? version : { ...version, passages: left };
  }) ?? [];
  versions.set(id, [next, ...earlier].slice(0, KEPT));
}
/** Whether this document has had passages here, so that its changes are to be followed. */
export const followsPassages = (id: string) => versions.has(id);

/** A change made here could not be stored: what the library says next is right again. */
export function distrustPassages(id: string) {
  versions.set(id, (versions.get(id) ?? []).map(version => ({ ...version, at: Math.floor(version.at) })));
}

/** The passages of exactly this text, always as the same array while nothing changes. */
export function passagesOf(id: string, body: string): readonly Passage[] {
  const known = versions.get(id);
  if (!known) return NONE;
  const text = lines(body);
  return known.find(version => version.body === text)?.passages ?? NONE;
}

const isSideEditor = (id: string) => id.startsWith("side:");
/** Text without the given ranges, which are in order and apart. */
export function withoutRanges(text: string, ranges: readonly TextRange[]): string {
  let from = 0, shown = "";
  for (const range of ranges) { shown += text.slice(from, range.from); from = Math.max(from, range.to); }
  return shown + text.slice(from);
}
/** What the manuscript does not show. A side draft shows all of its text. */
export function hiddenRanges(document: { id: string; body: string }): TextRange[] {
  return isSideEditor(document.id) ? [] : passagesOf(document.id, document.body).map(extentOf);
}
/** The manuscript as it reads: what is counted, listed and sent to a model. */
export function visibleBody(document: { id: string; body: string }): string {
  const hidden = hiddenRanges(document);
  return hidden.length ? withoutRanges(lines(document.body), hidden) : document.body;
}
/** An editor position counted in the text as it reads. */
export function visiblePosition(hidden: readonly TextRange[], at: number): number {
  return at - hidden.reduce((sum, range) => sum + Math.max(0, Math.min(at, range.to) - range.from), 0);
}
/** The hidden ranges of a stored body, where a Windows line break is two characters. */
export function storedHiddenRanges(document: { id: string; body: string }): TextRange[] {
  return hiddenRanges(document).map(({ from, to }) =>
    ({ from: storedOffsetFromEditor(document.body, from), to: storedOffsetFromEditor(document.body, to) }));
}

/**
 * Puts ranges a model never saw back into its revision, at the place their surroundings went. Models
 * drop and join blank lines; what stood on lines of its own does so again.
 */
export function restoreRanges(original: string, ranges: readonly TextRange[], revised: string): string {
  if (!ranges.length) return revised;
  const parts = diffText(withoutRanges(original, ranges), revised);
  let result = "", copied = 0, part = 0, before = 0, after = 0, breaks = "";
  const add = (text: string) => {
    if (!text) return;
    result += (result.endsWith("\n") || /^\r?\n/.test(text) ? "" : breaks) + text;
    breaks = "";
  };
  for (const range of ranges) {
    const at = visiblePosition(ranges, range.from);
    while (part < parts.length) {
      const { kind, text } = parts[part];
      // What replaces the words just before a range stays before it.
      if (kind === "insert" ? before === at && parts[part - 1]?.kind !== "delete" : before + text.length > at) break;
      if (kind !== "insert") before += text.length;
      if (kind !== "delete") after += text.length;
      part++;
    }
    const place = after + (parts[part]?.kind === "equal" ? at - before : 0);
    add(revised.slice(copied, place));
    if (result) breaks = /(?:\r?\n)+$/.exec(original.slice(0, range.from))?.[0] ?? "";
    add(original.slice(range.from, range.to));
    breaks = /^(?:\r?\n)+/.exec(original.slice(range.to))?.[0] ?? "";
    copied = place;
  }
  add(revised.slice(copied));
  return result;
}

const marker = (id: string) => `[[tr-excerpt:${id}]]`;
const markers = /\[\[tr-excerpt:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})\]\]/g;
/** A side draft as it reads. A passage whose manuscript is not up to date yet is an empty place. */
export function expandSide(sideId: string, raw: string, owner: { id: string; body: string }): { text: string; passages: Passage[] } {
  if (!raw.includes("[[tr-excerpt:")) return { text: raw, passages: [] };
  const kept = new Map(passagesOf(owner.id, owner.body).filter(passage => passage.sideId === sideId).map(passage => [passage.id, passage]));
  const body = lines(owner.body), seen = new Set<string>(), passages: Passage[] = [];
  let text = "", copied = 0;
  for (const match of raw.matchAll(markers)) {
    const id = match[1];
    if (seen.has(id)) continue;
    seen.add(id);
    text += raw.slice(copied, match.index);
    const passage = kept.get(id), from = text.length;
    if (passage) text += body.slice(passage.from, passage.to);
    passages.push({ id, sideId: passage ? sideId : "", from, to: text.length, lead: 0, tail: 0 });
    copied = match.index + match[0].length;
  }
  return { text: text + raw.slice(copied), passages };
}
/** The side draft as it is stored. */
export function collapseSide(text: string, passages: readonly Passage[]): string {
  let raw = "", copied = 0;
  for (const passage of passages) { raw += text.slice(copied, passage.from) + marker(passage.id); copied = passage.to; }
  return raw + text.slice(copied);
}
export const holdsPassage = (raw: string, id: string) => raw.includes(marker(id));

/** The smallest single replacement that turns one text into the other. */
export function textChange(before: string, after: string): { from: number; to: number; insert: string } {
  const limit = Math.min(before.length, after.length);
  let from = 0, end = 0;
  while (from < limit && before.charCodeAt(from) === after.charCodeAt(from)) from++;
  while (end < limit - from && before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)) end++;
  // Never part the two halves of one character.
  if (from && /[\ud800-\udbff]/.test(before[from - 1])) from--;
  if (end && /[\udc00-\udfff]/.test(before[before.length - end])) end--;
  return { from, to: before.length - end, insert: after.slice(from, after.length - end) };
}

/** Whether editors show what is set aside, faintly and in place. */
let shown = false;
const listeners = new Set<() => void>();
export const passagesShown = () => shown;
export function showPassages(value: boolean) {
  if (shown === value) return;
  shown = value;
  for (const listener of listeners) listener();
}
export const observePassagesShown = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
