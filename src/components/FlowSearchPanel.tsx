import { useEffect, useMemo, useRef, useState } from "react";
import { FloatingSearchPanel } from "./FloatingSearchPanel";
import { OperationNotice, type OperationNoticeValue } from "./OperationNotice";
import type { ThoughtDocument } from "../types";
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
  const [currentMatchIndex, setCurrentMatchIndex] = useState(-1);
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

  useEffect(() => {
    if (!open) return;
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

  useEffect(() => {
    setCurrentMatchIndex((current) => {
      if (preview.matches.length === 0) return -1;
      return Math.min(Math.max(current, 0), preview.matches.length - 1);
    });
  }, [preview.matches]);

  function revealRelativeMatch(direction: -1 | 1) {
    if (preview.matches.length === 0) return;
    const nextIndex = currentMatchIndex < 0
      ? direction > 0 ? 0 : preview.matches.length - 1
      : (currentMatchIndex + direction + preview.matches.length) % preview.matches.length;
    setCurrentMatchIndex(nextIndex);
    onReveal(preview.matches[nextIndex]);
  }

  async function requestReplaceAll() {
    if (preview.replacements.length === 0 || busy) return;
    const replacementCount = preview.replacements.reduce((total, item) => total + item.matchCount, 0);
    const accepted = window.confirm(
      `将在当前一图流范围内替换 ${replacementCount} 处，影响 ${preview.affectedDocumentCount} 篇文档。每篇原文都会写入正文历史，是否继续？`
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
            setCurrentMatchIndex(-1);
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
        <span className="flow-search-panel__count" aria-live="polite">
          {!query ? "请输入查找内容" : scope === "text" && !selectionScope?.range ? "选区已失效" : preview.matches.length === 0
            ? "没有匹配"
            : `${Math.max(0, currentMatchIndex) + 1} / ${preview.matchCount} 处 · ${new Set(preview.matches.map(match => match.documentId)).size} 篇`}
        </span>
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
          <span className="flow-search-panel__safety">执行前确认；整批失败时不会保留部分修改</span>
        </div>
      )}
      <div className="flow-search-panel__options">
        <label><input type="radio" name="flow-search-scope" checked={scope === "text"}
          disabled={scope !== "text" && !selectionScope?.range} onChange={() => setScope("text")} />仅选区（当前卡片）</label>
        <label>
          <input
            type="radio"
            name="flow-search-scope"
            checked={scope === "selected"}
            disabled={selectedIdsInFlow.length === 0}
            onChange={() => setScope("selected")}
          />
          仅选中文档（{selectedIdsInFlow.length}）
        </label>
        <label>
          <input
            type="radio"
            name="flow-search-scope"
            checked={scope === "all"}
            onChange={() => setScope("all")}
          />
          当前一图流全部（{documents.length}）
        </label>
        <label>
          <input
            type="checkbox"
            checked={caseSensitive}
            onChange={(event) => setCaseSensitive(event.target.checked)}
          />
          区分大小写
        </label>
        {scope === "text" && !selectionScope?.range && <span role="status">选区已失效，请重新选择后打开查找</span>}
      </div>

      {error ? <div className="flow-search-panel__message is-error" role="alert">{error}</div>
        : <OperationNotice notice={notice} className="flow-search-panel__message" />}
    </section>
    </FloatingSearchPanel>
  );
}
