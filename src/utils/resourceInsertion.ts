import { parseThoughtRailFootnotes } from "./footnotes";

export function resourceMarkdownInsertion(body: string, at: number, markdown: string): string {
  const before = body.slice(0, at), after = body.slice(at);
  const note = parseThoughtRailFootnotes(body).definitions.find(note => at >= note.contentFrom && at <= note.to);
  if (note) {
    const linePrefix = before.slice(before.lastIndexOf("\n") + 1);
    // Reuse a current empty continuation line. Do not manufacture a second blank
    // line around resources or strip any of the author's existing newlines.
    const leading = /^ {4,}$/.test(linePrefix) ? "" : "\n    ";
    return `${leading}${markdown.replace(/\n/g, "\n    ")}${!after || after.startsWith("\n") ? "" : "\n    "}`;
  }
  return `${before && !before.endsWith("\n") ? "\n" : ""}${markdown}${!after || after.startsWith("\n") ? "" : "\n"}`;
}
