import { useId, useMemo, useState } from "react";
import type { DocumentSearchMatch, DocumentSearchOccurrences } from "../utils/library";
import { Icon } from "./Icon";

/** Shows an embedded picture by its description; the stored address means nothing to a reader. */
export function readable(text: string, before = false) {
  const plain = text.replace(/!\[([^\]]*)\]\(thoughtrail-asset:[^)]*\)?/gu, "图片 $1");
  return before ? plain.replace(/!\[([^\]]*)$/u, "图片 $1") : plain.replace(/^([^\[\]]*)\]\(thoughtrail-asset:[^)]*\)?/u, "$1");
}

export function HighlightedSnippet({ match }: { match: DocumentSearchMatch }) {
  return <>{readable(match.snippet.slice(0, match.highlightStart), true)}
    {match.highlightEnd > match.highlightStart && <mark>{match.snippet.slice(match.highlightStart, match.highlightEnd)}</mark>}
    {readable(match.snippet.slice(match.highlightEnd))}</>;
}

export function SearchSnippet({ match }: { match: DocumentSearchMatch }) {
  return <span className="document-row__search-hit" title={match.snippet}>
    {match.field !== "body" && <small>{match.label}</small>}
    <span><HighlightedSnippet match={match} /></span>
  </span>;
}

export function SearchOccurrences({ matches, onOpen }: {
  matches: DocumentSearchOccurrences;
  onOpen: (match: DocumentSearchMatch) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [requestedPage, setPage] = useState(0);
  const pageCount = Math.ceil(matches.count / 20);
  const page = Math.max(0, Math.min(requestedPage, pageCount - 1));
  const hits = useMemo(() => expanded ? matches.page(page * 20, 20) : [], [expanded, matches, page]);
  const fields = matches.fields.map(({ label, count }) => `${label} ${count}`).join(" · ");
  const listId = useId();
  // The row already shows a lone hit, its own title and where it lives.
  if (matches.count < 2 || matches.fields.every(({ label }) => label === "标题" || label === "文件夹")) return null;
  return <>
    <button type="button" className="document-row__hit-count" aria-expanded={expanded} aria-controls={listId} title={fields}
      aria-label={`${expanded ? "收起" : "展开"} ${matches.count} 处命中`}
      onClick={() => { setExpanded(!expanded); setPage(0); }}>
      {matches.count} 处 <Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} />
    </button>
    {expanded && <div className="document-row__occurrences" id={listId}>
      {hits.map((match, index) => <button key={index} type="button"
        aria-label={`第 ${page * 20 + index + 1} 处 · ${match.label} · ${match.snippet}`} onClick={() => onOpen(match)}>
        <small>{page * 20 + index + 1}</small><SearchSnippet match={match} />
      </button>)}
      {pageCount > 1 && <div className="document-row__hit-pages">
        <button type="button" aria-label="上一页命中" disabled={page === 0} onClick={() => setPage(page - 1)}><Icon name="chevronLeft" size={14} /></button>
        <span>{page + 1} / {pageCount}</span>
        <button type="button" aria-label="下一页命中" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}><Icon name="chevronRight" size={14} /></button>
      </div>}
    </div>}
  </>;
}
