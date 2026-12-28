import { useId, useMemo, useState } from "react";
import type { DocumentSearchMatch, DocumentSearchOccurrences } from "../utils/library";

export function SearchSnippet({ match }: { match: DocumentSearchMatch }) {
  return <span className="document-row__search-hit" title={match.snippet}>
    <small>{match.label}</small>
    <span>{match.snippet.slice(0, match.highlightStart)}
      {match.highlightEnd > match.highlightStart && <mark>{match.snippet.slice(match.highlightStart, match.highlightEnd)}</mark>}
      {match.snippet.slice(match.highlightEnd)}</span>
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
  if (!matches.count) return null;
  return <>
    <button type="button" className="document-row__hit-count" aria-expanded={expanded} aria-controls={listId} title={fields}
      aria-label={`${expanded ? "收起" : "展开"} ${matches.count} 处命中`}
      onClick={() => { setExpanded(!expanded); setPage(0); }}>
      {matches.count} 处 {expanded ? "▴" : "▾"}
    </button>
    {matches.fields.length > 1 && <span className="document-row__hit-fields" title={fields}>{fields}</span>}
    {expanded && <div className="document-row__occurrences" id={listId}>
      {hits.map((match, index) => <button key={index} type="button"
        aria-label={`第 ${page * 20 + index + 1} 处 · ${match.label} · ${match.snippet}`} onClick={() => onOpen(match)}>
        <small>{page * 20 + index + 1}</small><SearchSnippet match={match} />
      </button>)}
      {pageCount > 1 && <div className="document-row__hit-pages">
        <button type="button" aria-label="上一页命中" disabled={page === 0} onClick={() => setPage(page - 1)}>‹</button>
        <span>{page + 1} / {pageCount}</span>
        <button type="button" aria-label="下一页命中" disabled={page + 1 >= pageCount} onClick={() => setPage(page + 1)}>›</button>
      </div>}
    </div>}
  </>;
}
