import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FloatingSearchPanel } from "./FloatingSearchPanel";
import { Icon } from "./Icon";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import type { ThoughtDocument } from "../types";
import { markSearchMatches, resetSearchHit, sameMatch, searchStepBase, seekSearchHit, shownSearchHit, subscribeSearchHit, unmarkSearchHit } from "../searchHit";
import { ask } from "./AskDialog";
import { captureDocumentSearchSelection, clearExpectedSearchReplacement, expectSelectionSearchReplacement,
  listenSelectionSearch, type SearchSelectionRange } from "../selectionSearch";
import {
  applyFlowEdit,
  buildFlowSearchPreview,
  type FlowReplacePlanItem,
  type FlowSearchOptions,
  type FlowSearchMatch
} from "../utils/flowSearchReplace";

interface FlowSearchPanelProps {
  open: boolean;
  replaceExpanded: boolean;
  documents: readonly ThoughtDocument[];
  selectedDocumentIds: readonly string[];
  activeDocumentId?: string | null;
  busy?: boolean;
  notice?: OperationNoticeValue | null;
  error?: string | null;
  focusRequest?: { action: "find" | "replace"; requestId: number } | null;
  onClose: () => void;
  onReplaceExpandedChange: (expanded: boolean) => void;
  onReveal: (match: FlowSearchMatch) => void;
  onHitsChange?: (documentIds: string[]) => void;
  onReplaceAll: (
    replacements: readonly FlowReplacePlanItem[],
    matchCount: number
  ) => void | boolean | Promise<void | boolean>;
}

export function FlowSearchPanel({
  open,
  replaceExpanded,
  documents,
  selectedDocumentIds,
  activeDocumentId = null,
  busy = false,
  notice,
  error,
  focusRequest = null,
  onClose,
  onReplaceExpandedChange,
  onReveal,
  onHitsChange,
  onReplaceAll
}: FlowSearchPanelProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [options, setOptions] = useState<FlowSearchOptions>({});
  const [scope, setScope] = useState<"selected" | "all" | "text">("all");
  const [selectionScope, setSelectionScope] = useState<{ documentId: string; range: SearchSelectionRange | null } | null>(null);
  const activeIdRef = useRef(activeDocumentId);
  activeIdRef.current = activeDocumentId;
  const hit = useSyncExternalStore(subscribeSearchHit, shownSearchHit);
  const visibleDocumentIds = useMemo(
    () => new Set(documents.map((document) => document.id)),
    [documents]
  );
  const selectedIdsInFlow = useMemo(
    () => selectedDocumentIds.filter((documentId) => visibleDocumentIds.has(documentId)),
    [selectedDocumentIds, visibleDocumentIds]
  );
  const includedDocumentIds = useMemo(
    () => scope === "selected" ? new Set(selectedIdsInFlow) : scope === "text"
      ? new Set(selectionScope?.range ? [selectionScope.documentId] : []) : null,
    [scope, selectedIdsInFlow, selectionScope]
  );
  const preview = useMemo(
    () => buildFlowSearchPreview(
      documents,
      includedDocumentIds,
      query,
      replacement,
      options,
      scope === "text" && selectionScope?.range ? { documentId: selectionScope.documentId, ...selectionScope.range } : undefined
    ),
    [options, documents, includedDocumentIds, query, replacement, scope, selectionScope]
  );

  const hitDocumentIds = useMemo(() => [...new Set(preview.matches.map(match => match.documentId))], [preview.matches]);
  // Every match is marked in the cards on screen, and the overview shows which documents have any.
  useEffect(() => {
    onHitsChange?.(open ? hitDocumentIds : []);
    markSearchMatches(open ? preview.matches : []);
  }, [open, preview.matches]);
  useEffect(() => () => { markSearchMatches([]); onHitsChange?.([]); }, []);

  const currentMatchIndex = useMemo(() => hit ? preview.matches.findIndex(match => sameMatch(match, hit)) : -1, [hit, preview.matches]);
  useEffect(() => { if (hit && currentMatchIndex < 0) unmarkSearchHit(); }, [hit, currentMatchIndex]);

  useEffect(() => {
    if (!open) return;
    resetSearchHit();
    setScope(selectedIdsInFlow.length > 0 ? "selected" : "all");
    setSelectionScope(activeDocumentId ? { documentId: activeDocumentId,
      range: captureDocumentSearchSelection(activeDocumentId).range } : null);
  }, [open]);

  useEffect(() => listenSelectionSearch((documentId, next) => {
    if (documentId !== activeIdRef.current) return;
    setSelectionScope(current => current?.documentId === documentId ? { documentId, range: next.range } : current);
  }), []);
  useEffect(() => {
    if (!open) return;
    setSelectionScope(current => current && current.documentId !== activeDocumentId ? { ...current, range: null } : current);
  }, [activeDocumentId, open]);
  const takeRange = () => {
    const documentId = activeIdRef.current;
    const range = documentId ? captureDocumentSearchSelection(documentId).range : null;
    if (documentId && range) setSelectionScope({ documentId, range });
  };
  // Without a range, the next passage the author selects in a card becomes it. A range lost to an
  // outside change is not replaced by whatever the editor still has selected.
  const awaitingRange = open && scope === "text" && !selectionScope?.range;
  useEffect(() => {
    if (!awaitingRange) return;
    const capture = (event: Event) => {
      if ((event.target as Element | null)?.closest?.(".flow-card")) requestAnimationFrame(takeRange);
    };
    window.addEventListener("pointerup", capture);
    window.addEventListener("keyup", capture);
    return () => { window.removeEventListener("pointerup", capture); window.removeEventListener("keyup", capture); };
  }, [awaitingRange]);

  useEffect(() => {
    if (!open || !focusRequest) return;
    const frame = requestAnimationFrame(() => {
      const target = focusRequest.action === "replace" && searchInputRef.current?.value
        ? replaceInputRef.current
        : searchInputRef.current;
      target?.focus();
      target?.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [focusRequest?.requestId, open]);

  function chooseScope(next: typeof scope) {
    setScope(next);
    if (next === "text" && !selectionScope?.range) takeRange();
    resetSearchHit();
  }

  /** `from` is where the text just put in ends, so that a match inside it is not taken for the next one. */
  function revealRelativeMatch(direction: -1 | 1, from?: { documentId: string; anchor: number }) {
    const { matches } = preview;
    if (matches.length === 0) return;
    const visited = from ? null : searchStepBase(), base = from ?? visited;
    let nextIndex = visited ? matches.findIndex(match => sameMatch(match, visited)) : -1;
    if (nextIndex >= 0) nextIndex += direction;
    else {
      // The match is gone from the results, or none was visited yet: go on from where it was.
      const rank = new Map(documents.map((document, index) => [document.id, index]));
      const found = base ? matches.findIndex(match =>
        (rank.get(match.documentId)! - (rank.get(base.documentId) ?? -1) || match.anchor - base.anchor) >= 0) : 0;
      const after = found < 0 ? matches.length : found;
      nextIndex = direction > 0 ? after : after - 1;
    }
    const next = matches[(nextIndex + matches.length) % matches.length];
    seekSearchHit(next);
    onReveal(next);
  }

  // One at a time: swap the match in view, then go on to the next once the text has caught up.
  const advanceFrom = useRef<{ matches: readonly FlowSearchMatch[]; documentId: string; anchor: number } | null>(null);
  useEffect(() => {
    if (busy || !advanceFrom.current || advanceFrom.current.matches === preview.matches) return;
    const from = advanceFrom.current;
    advanceFrom.current = null;
    revealRelativeMatch(1, from);
  }, [preview.matches, busy]);
  async function replaceCurrent() {
    const match = preview.matches[currentMatchIndex], edit = preview.edits[currentMatchIndex], doc = match && documents.find(item => item.id === match.documentId);
    if (busy || !preview.matches.length) return;
    if (!match || !doc) { revealRelativeMatch(1); return; }
    const newBody = applyFlowEdit(doc.body, edit);
    if (newBody === doc.body) { revealRelativeMatch(1); return; }
    if (scope === "text") expectSelectionSearchReplacement(doc.id, doc.body, newBody, [{ from: match.anchor, to: match.head, insert: edit.insert }]);
    advanceFrom.current = { matches: preview.matches, documentId: doc.id, anchor: match.anchor + edit.insert.replace(/\r\n?/g, "\n").length };
    let done: void | boolean = false;
    try { done = await onReplaceAll([{ documentId: doc.id, expectedBody: doc.body, newBody, matchCount: 1 }], 1); } catch { /* The panel shows why. */ }
    if (done === false) { advanceFrom.current = null; clearExpectedSearchReplacement(doc.id); }
  }

  async function requestReplaceAll() {
    if (preview.replacements.length === 0 || busy) return;
    const replacementCount = preview.replacements.reduce((total, item) => total + item.matchCount, 0);
    if (!await ask({ title: `替换 ${preview.affectedDocumentCount} 篇中的 ${replacementCount} 处？`, detail: "原文会先存入历史。", confirm: "全部替换" })) return;
    if (scope === "text") for (const item of preview.replacements) {
      expectSelectionSearchReplacement(item.documentId, item.expectedBody, item.newBody,
        preview.matches.flatMap((match, index) => match.documentId === item.documentId
          ? [{ from: match.anchor, to: match.head, insert: preview.edits[index].insert }] : []));
    }
    try {
      const result = await onReplaceAll(preview.replacements, replacementCount);
      if (result === false) preview.replacements.forEach(item => clearExpectedSearchReplacement(item.documentId));
    } catch {
      preview.replacements.forEach(item => clearExpectedSearchReplacement(item.documentId));
    }
  }

  return (
    <FloatingSearchPanel open={open} title="一图流搜索替换" replaceExpanded={replaceExpanded}
      onReplaceExpandedChange={onReplaceExpandedChange} onClose={onClose}
      onReady={() => {
        const field = focusRequest?.action === "replace" && searchInputRef.current?.value ? replaceInputRef.current : searchInputRef.current;
        field?.focus(); field?.select();
      }}>
    <section
      className="flow-search-panel"
      aria-label="一图流搜索替换"
    >
      <div className="flow-search-panel__query">
        <input
          ref={searchInputRef}
          type="search"
          autoComplete="off"
          value={query}
          aria-label="搜索当前一图流"
          placeholder="查找"
          onChange={(event) => {
            setQuery(event.target.value);
            resetSearchHit();
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              revealRelativeMatch(event.shiftKey ? -1 : 1);
            }
          }}
        />
        {([["caseSensitive", "Aa", "区分大小写"], ["regexp", ".*", "正则表达式"], ["wholeWord", "词", "全词匹配"]] as const).map(([key, sign, label]) =>
          <label className="search-toggle" key={key} title={label}><input type="checkbox" checked={!!options[key]}
            onChange={event => { const checked = event.target.checked; setOptions(current => ({ ...current, [key]: checked })); resetSearchHit(); }} />
            <b aria-hidden="true" className={key === "wholeWord" ? "is-word" : undefined}>{sign}</b><span>{label}</span></label>)}
        <select aria-label="查找范围" value={scope} onChange={event => chooseScope(event.target.value as typeof scope)}>
          <option value="all">全部 {documents.length} 篇</option>
          <option value="selected" disabled={selectedIdsInFlow.length === 0}>选中 {selectedIdsInFlow.length} 篇</option>
          <option value="text">仅选区</option>
        </select>
        <span className="flow-search-panel__count" role="status">
          {scope === "text" && !selectionScope?.range ? "在正文里选中一段"
            : scope === "selected" && selectedIdsInFlow.length === 0 ? "没有选中文档" : !query ? ""
            : preview.invalid ? "正则有误"
            : preview.matches.length === 0 ? "没有匹配"
            : `${currentMatchIndex < 0 ? `${preview.matchCount} 处` : `${currentMatchIndex + 1} / ${preview.matchCount}`} · ${hitDocumentIds.length} 篇`}
        </span>
        <button type="button" className="icon-button" aria-label="上一个" title="上一个（Shift+Enter）" disabled={preview.matches.length === 0} onClick={() => revealRelativeMatch(-1)}><Icon name="arrowUp" /></button>
        <button type="button" className="icon-button" aria-label="下一个" title="下一个（Enter）" disabled={preview.matches.length === 0} onClick={() => revealRelativeMatch(1)}><Icon name="arrowDown" /></button>
      </div>

      {replaceExpanded && (
        <div className="flow-search-panel__replace">
          <input
            ref={replaceInputRef}
            autoComplete="off"
            value={replacement}
            aria-label="替换为"
            placeholder="替换为"
            onChange={(event) => setReplacement(event.target.value)}
          />
          {/* Stays enabled while it works: losing the focus would send the next match to the text instead of here. */}
          <button type="button" disabled={preview.replacements.length === 0} onClick={() => void replaceCurrent()}>替换</button>
          <button
            type="button"
            disabled={preview.replacements.length === 0 || busy}
            onClick={requestReplaceAll}
          >
            {busy ? "正在替换…" : "全部替换"}
          </button>
        </div>
      )}
      {error ? <div className="flow-search-panel__message is-error" role="alert">{error}</div>
        : <OperationNotice notice={notice} className="flow-search-panel__message" />}
    </section>
    </FloatingSearchPanel>
  );
}
