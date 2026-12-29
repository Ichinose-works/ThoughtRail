import type { ThoughtDocument } from "../types";

const midnight = (now: number, back: number) => { const day = new Date(now); return new Date(day.getFullYear(), day.getMonth(), day.getDate() - back).getTime(); };

/** Newest first, under the day they were last touched. */
export function documentsByDay(documents: readonly ThoughtDocument[], now = Date.now()): { label: string; documents: ThoughtDocument[] }[] {
  const days: { label: string; from: number; documents: ThoughtDocument[] }[] = [
    { label: "今天", from: midnight(now, 0), documents: [] },
    { label: "昨天", from: midnight(now, 1), documents: [] },
    { label: "最近 7 天", from: -Infinity, documents: [] }
  ];
  for (const document of documents) days.find(day => (document.displayModifiedAt ?? document.updatedAt ?? 0) >= day.from)!.documents.push(document);
  return days.filter(day => day.documents.length);
}

/** The first words of a draft, without the marks around them. */
export function openingWords(body: string, length = 40): string {
  for (const line of body.slice(0, 2_000).split("\n")) {
    const text = line.replace(/!\[([^\]]*)\]\([^)]*\)?/gu, "$1").replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
      .replace(/^[\s>#*+-]+|^\s*\d+[.)]\s+/u, "").replace(/[*_~`]{1,3}/gu, "").trim();
    if (text) return Array.from(text).slice(0, length).join("");
  }
  return "";
}
