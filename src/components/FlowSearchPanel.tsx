import { useEffect, useMemo, useRef, useState } from "react";
import { FloatingSearchPanel } from "./FloatingSearchPanel";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import type { ThoughtDocument } from "../types";
import { clearSearchHit, listenSearchHitDropped } from "../searchHit";
import { captureDocumentSearchSelection, clearExpectedSearchReplacement, expectSelectionSearchReplacement,
  listenSelectionSearch, type SearchSelectionRange } from "../selectionSearch";
import {
  buildFlowSearchPreview,
  type FlowReplacePlanItem,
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
  onReplaceAll
}: FlowSearchPanelProps) {
  const searchInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [scope, setScope] = useState<"selected" | "all" | "text">("all");
  const [selectionScope, setSelectionScope] = useState<{ documentId: string; range: SearchSelectionRange | null } | null>(null);
  const activeIdRef = useRef(activeDocumentId);
  activeIdRef.current = activeDocumentId;
  // The match last gone to, from which stepping goes on. It is numbered only while the text
  // still marks it; the number is looked up in the results, which change with the range.
  const [position, setPosition] = useState<{ match: FlowSearchMatch; marked: boolean } | null>(null);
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
      caseSensitive,
      scope === "text" && selectionScope?.range ? { documentId: selectionScope.documentId, ...selectionScope.range } : undefined
    ),
    [caseSensitive, documents, includedDocumentIds, query, replacement, scope, selectionScope]
  );

  const positionIndex = useMemo(() => position === null ? -1 : preview.matches.findIndex(match =>
    match.documentId === position.match.documentId && match.anchor === position.match.anchor && match.head === position.match.head
  ), [position, preview.matches]);
  const currentMatchIndex = position?.marked ? positionIndex : -1;
  const unmark = () => setPosition(current => current?.marked ? { ...current, marked: false } : current);
  useEffect(() => listenSearchHitDropped(unmark), []);
  useEffect(() => {
    if (positionIndex >= 0) return;
    clearSearchHit();
    unmark();
  }, [positionIndex]);

  useEffect(() => {
    if (!open) return;
    setPosition(null);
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
    setPosition(null);
  }

  function revealRelativeMatch(direction: -1 | 1) {
    const { matches } = preview;
    if (matches.length === 0) return;
    let nextIndex = positionIndex + direction;
    if (positionIndex < 0) {
      // The match is gone from the results, or none was visited yet: go on from where it was.
      const rank = new Map(documents.map((document, index) => [document.id, index]));
      const found = position === null ? 0 : matches.findIndex(match =>
        (rank.get(match.documentId)! - (rank.get(position.match.documentId) ?? -1) || match.anchor - position.match.anchor) >= 0);
      const after = found < 0 ? matches.length : found;
      nextIndex = direction > 0 ? after : after - 1;
    }
    const next = matches[(nextIndex + matches.length) % matches.length];
    setPosition({ match: next, marked: true });
    onReveal(next);
  }

  async function requestReplaceAll() {
    if (preview.replacements.length === 0 || busy) return;
    const replacementCount = preview.replacements.reduce((total, item) => total + item.matchCount, 0);
    const accepted = window.confirm(
      `将在当前一图流范围内替换 ${replacementCount} 处，影响 ${preview.affectedDocumentCount} 篇文档。\n\n每篇原文都会先写入正文历史；整批失败时不会保留部分修改。是否继续？`
    );
    if (!accepted) return;
    if (scope === "text") for (const item of preview.replacements) {
      expectSelectionSearchReplacement(item.documentId, item.expectedBody, item.newBody,
        preview.matches.filter(match => match.documentId === item.documentId)
          .map(match => ({ from: match.anchor, to: match.head, insert: replacement })));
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
        <span className="search-field-label" aria-hidden="true">查找</span>
        <input
          ref={searchInputRef}
          type="search"
          autoComplete="off"
          value={query}
          aria-label="搜索当前一图流"
          placeholder="搜索当前一图流"
          onChange={(event) => {
            setQuery(event.target.value);
            setPosition(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              revealRelativeMatch(event.shiftKey ? -1 : 1);
            }
          }}
        />
        <button type="button" disabled={preview.matches.length === 0} onClick={() => revealRelativeMatch(-1)}>
          上一个
        </button>
        <button type="button" disabled={preview.matches.length === 0} onClick={() => revealRelativeMatch(1)}>
          下一个
        </button>
      </div>

      {replaceExpanded && (
        <div className="flow-search-panel__replace">
          <span className="search-field-label" aria-hidden="true">替换</span>
          <input
            ref={replaceInputRef}
            autoComplete="off"
            value={replacement}
            aria-label="替换为"
            placeholder="替换为"
            onChange={(event) => setReplacement(event.target.value)}
          />
          <button
            type="button"
            disabled={preview.replacements.length === 0 || busy}
            onClick={requestReplaceAll}
          >
            {busy ? "正在安全替换…" : "全部替换"}
          </button>
        </div>
      )}
      <div className="flow-search-panel__scope" role="radiogroup" aria-label="查找范围">
        <span className="search-field-label" aria-hidden="true">范围</span>
        <label><input type="radio" name="flow-search-scope" checked={scope === "text"}
          disabled={scope !== "text" && !selectionScope?.range} onChange={() => chooseScope("text")} />仅选区{selectionScope?.range || scope === "text" ? "（当前卡片）" : "（选好再打开）"}</label>
        <label>
          <input
            type="radio"
            name="flow-search-scope"
            checked={scope === "selected"}
            disabled={selectedIdsInFlow.length === 0}
            onChange={() => chooseScope("selected")}
          />
          仅选中文档（{selectedIdsInFlow.length}）
        </label>
        <label>
          <input
            type="radio"
            name="flow-search-scope"
            checked={scope === "all"}
            onChange={() => chooseScope("all")}
          />
          当前一图流全部（{documents.length}）
        </label>
      </div>
      <div className="flow-search-panel__options">
        <label>
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(event) => { setCaseSensitive(event.target.checked); setPosition(null); }}
          />
          区分大小写
        </label>
        <span className="flow-search-panel__count" role="status">
          {scope === "text" && !selectionScope?.range ? "选区已失效，请重新选择后打开查找"
            : scope === "selected" && selectedIdsInFlow.length === 0 ? "没有选中文档" : !query ? "请输入查找内容"
            : preview.matches.length === 0 ? "没有匹配"
            : `${currentMatchIndex < 0 ? "共" : `${currentMatchIndex + 1} /`} ${preview.matchCount} 处 · ${new Set(preview.matches.map(match => match.documentId)).size} 篇`}
        </span>
      </div>

      {error ? <div className="flow-search-panel__message is-error" role="alert">{error}</div>
        : <OperationNotice notice={notice} className="flow-search-panel__message" />}
    </section>
    </FloatingSearchPanel>
  );
}
