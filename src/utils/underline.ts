export interface UnderlineRange { from: number; to: number; marker: number }

/** Delimited prose only; ordinary identifiers, destinations and code are not formatting. */
export function underlineRanges(text: string): UnderlineRange[] {
  const excluded = [...text.matchAll(/`+[^`\n]*`+|\]\((?:\\.|[^)\n])*\)|(?:https?:\/\/|[A-Za-z]:[\\/])[^\s<>]+|^ {0,3}\[[^\]\n]+\]:[^\n]*|<[^>\n]+>/gm)]
    .map(match => ({from:match.index!,to:match.index!+match[0].length}));
  const opened = new Map<number,number>(), ranges: UnderlineRange[] = [];
  const word = (char: string) => /[\p{L}\p{N}_/\\]/u.test(char);
  for (const match of text.matchAll(/_+/g)) {
    const at = match.index!, size = match[0].length, before = text[at-1] ?? "", after = text[at+size] ?? "";
    if (size > 2 || (/\\+$/.exec(text.slice(0,at))?.[0].length ?? 0)%2 || excluded.some(span => at >= span.from && at < span.to)) continue;
    const start = opened.get(size);
    if (start !== undefined && /\S/.test(before) && !word(after)) {
      opened.delete(size);
      ranges.push({from:start,to:at+size,marker:size});
    } else if (!word(before) && /\S/.test(after)) opened.set(size,at);
  }
  return ranges;
}
