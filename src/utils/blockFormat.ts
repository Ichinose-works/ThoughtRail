export type FormatMarker = "*" | "**" | "~~" | "_";
export const formatClasses = { "*": "tr-emphasis", "**": "tr-strong", "~~": "tr-strike", "_": "tr-underline" } as const;
export interface BlockFormatRange {
  from: number; to: number; contentFrom: number; contentTo: number; marker: FormatMarker;
  className: typeof formatClasses[FormatMarker];
}

/** Explicit, properly nested pairs. Unclosed/crossed pairs stay literal. */
export function blockFormatRanges(text: string): BlockFormatRange[] {
  const protectedSpans = [...text.matchAll(/`[^`]*`|\]\([^\n]*?\)|(?:https?:\/\/|[A-Za-z]:[\\/])\S+/g)]
    .map(match => ({ from: match.index!, to: match.index! + match[0].length }));
  const stack: { marker: FormatMarker; from: number; size: number }[] = [];
  const ranges: BlockFormatRange[] = [];
  for (const match of text.matchAll(/\/\*\*|\*\*\/|\/\*|\*\/|\/~~|~~\/|\/_|_\//g)) {
    const at = match.index!, token = match[0];
    if ((/\\+$/.exec(text.slice(0, at))?.[0].length ?? 0) % 2 ||
        protectedSpans.some(span => at >= span.from && at < span.to)) continue;
    const opening = token.startsWith("/");
    const marker = (opening ? token.slice(1) : token.slice(0, -1)) as FormatMarker;
    if (opening) stack.push({ marker, from: at, size: token.length });
    else {
      const opened = stack.at(-1);
      if (!opened || opened.marker !== marker) { stack.length = 0; continue; }
      stack.pop();
      if (text.slice(opened.from + opened.size, at).trim()) ranges.push({
        from: opened.from, to: at + token.length, contentFrom: opened.from + opened.size,
        contentTo: at, marker, className: formatClasses[marker]
      });
    }
  }
  return ranges.sort((a, b) => a.from - b.from || b.to - a.to);
}

/** Preserve all offsets/newlines for the ordinary Markdown parser. */
export function maskBlockFormatMarkers(text: string): string {
  const chars = text.split("");
  // Explicit tokens belong to this grammar even when malformed. Do not let
  // their stars/underscores fall back to an unrelated legacy inline pair.
  for (const match of text.matchAll(/\/\*\*|\*\*\/|\/\*|\*\/|\/~~|~~\/|\/_|_\//g)) {
    for (let at = match.index!; at < match.index! + match[0].length; at++) chars[at] = "x";
  }
  return chars.join("");
}
