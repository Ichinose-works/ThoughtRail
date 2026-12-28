export interface EditorCommentRange { from: number; to: number }

/** Triple backticks belong to ThoughtRail comments, including an open tail. */
export function editorCommentRanges(text: string): EditorCommentRange[] {
  const ranges: EditorCommentRange[] = [];
  const markerFrom = (start: number) => {
    let at = text.indexOf("```", start);
    while (at >= 0 && (/\\+$/.exec(text.slice(0, at))?.[0].length ?? 0) % 2) at = text.indexOf("```", at + 3);
    return at;
  };
  let from = markerFrom(0);
  while (from >= 0) {
    const closing = markerFrom(from + 3);
    const to = closing < 0 ? text.length : closing + 3;
    ranges.push({ from, to });
    from = markerFrom(to);
  }
  return ranges;
}

/** Parser-only input: keep UTF-16 offsets/newlines; never dispatch this text. */
export function markdownWithoutComments(text: string): string {
  const comments = editorCommentRanges(text);
  let from = 0;
  const parts: string[] = [];
  for (const comment of comments) {
    parts.push(text.slice(from, comment.from));
    // Non-whitespace prevents a comment prefix from turning trailing prose into
    // an indented code block. All Markdown metacharacters inside are neutral.
    parts.push(text.slice(comment.from, comment.to).replace(/[^\r\n]/g, "\u200b"));
    from = comment.to;
  }
  parts.push(text.slice(from));
  return parts.join("");
}
