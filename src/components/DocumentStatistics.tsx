import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useFloatingPanelPosition } from "../hooks/useFloatingPanelPosition";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { STATISTICS_PANEL_POSITION_KEY } from "../utils/searchPanelPosition";
import { createPortal } from "react-dom";
import type { ThoughtDocument } from "../types";
import {
  calculateSelectionStatistics,
  calculateTextStatistics,
  formatByteSize,
  type TextStatistics
} from "../utils/textStatistics";
import { Icon } from "./Icon";

type StatisticsDocument = Pick<ThoughtDocument, "title" | "proposedTitle" | "titleLocked" | "titleOrigin" |
  "body" | "viewState" | "createdAt" | "updatedAt">;

interface DocumentStatisticsProps {
  document: StatisticsDocument;
  className?: string;
}

interface DocumentStatisticsPanelProps {
  document: StatisticsDocument;
  panelId: string;
  onClose: () => void;
}

function formatTimestamp(value: number | undefined): string {
  if (!value) return "尚无记录";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(value);
}

function StatisticsGrid({ statistics }: { statistics: TextStatistics }) {
  return (
    <dl className="document-statistics-grid">
      <div>
        <dt>字数</dt>
        <dd>{statistics.nonWhitespaceGraphemes.toLocaleString()}</dd>
        <small>不含空白，包含标点</small>
      </div>
      <div>
        <dt>含空白</dt>
        <dd>{statistics.graphemes.toLocaleString()}</dd>
        <small>空格、制表符和换行均计入</small>
      </div>
      <div>
        <dt>行数</dt>
        <dd>{statistics.lineCount.toLocaleString()}</dd>
        <small>Windows 换行按一次计算</small>
      </div>
      <div>
        <dt>段落</dt>
        <dd>{statistics.paragraphCount.toLocaleString()}</dd>
        <small>连续非空行视为同一段</small>
      </div>
      <div>
        <dt>UTF-8 大小</dt>
        <dd>{formatByteSize(statistics.utf8Bytes)}</dd>
        <small>{statistics.utf8Bytes.toLocaleString()} 字节</small>
      </div>
    </dl>
  );
}

export function documentStatisticsTriggerText(
  fullCount: number,
  selectionCount: number | null
): string {
  return selectionCount === null
    ? `${fullCount.toLocaleString()} 字`
    : `已选 ${selectionCount.toLocaleString()} / ${fullCount.toLocaleString()} 字`;
}

export function DocumentStatisticsPanel({
  document,
  panelId,
  onClose
}: DocumentStatisticsPanelProps) {
  const displayTitle = useDocumentTitleDisplay();
  const floating = useFloatingPanelPosition(STATISTICS_PANEL_POSITION_KEY);
  const fullStatistics = useMemo(
    () => calculateTextStatistics(document.body),
    [document.body]
  );
  const selection = useMemo(
    () => calculateSelectionStatistics(
      document.body,
      document.viewState.anchor,
      document.viewState.head
    ),
    [document.body, document.viewState.anchor, document.viewState.head]
  );

  return (
    <section
      ref={floating.panelRef}
      style={floating.style}
      className="document-statistics-popover"
      id={panelId}
      role="dialog"
      aria-modal="false"
      aria-labelledby={`${panelId}-title`}
    >
      <header className="document-statistics-popover__header">
        <div className="document-statistics-drag" {...floating.dragProps} aria-label="移动详细统计面板" title="拖动移动；方向键微调位置">
          <span>只读 · 不改变正文或选区</span>
          <h2 id={`${panelId}-title`}>文档详细统计</h2>
        </div>
        <button
          type="button"
          className="dialog-close"
          aria-label="关闭详细统计"
          onClick={onClose}
        >
          <Icon name="close" size={16} />
        </button>
      </header>
      <div className="document-statistics-body">
        <section>
          <div className="document-statistics-heading">
            <strong>全文</strong>
            <span>{displayTitle(document)}</span>
          </div>
          <StatisticsGrid statistics={fullStatistics} />
        </section>
        <section>
          <div className="document-statistics-heading">
            <strong>当前选区</strong>
            <span>
              {selection.hasSelection
                ? "已选择文字，统计见下方"
                : "当前没有选中文字"}
            </span>
          </div>
          {selection.hasSelection
            ? <StatisticsGrid statistics={selection.statistics} />
            : <p className="document-statistics-empty">在正文中选择文字后，这里会显示选区统计。</p>}
        </section>
        <section className="document-statistics-times">
          <div><span>创建时间</span><strong>{formatTimestamp(document.createdAt)}</strong></div>
          <div><span>修改时间</span><strong>{formatTimestamp(document.updatedAt)}</strong></div>
        </section>
        <p className="document-statistics-note">
          字数按 Unicode 字素簇计算：组合字符、日文假名组合和 emoji 尽量按一个可见字计数；默认字数排除空白但保留标点。
        </p>
      </div>
    </section>
  );
}

export function DocumentStatistics({ document, className = "" }: DocumentStatisticsProps) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const fullStatistics = useMemo(
    () => calculateTextStatistics(document.body),
    [document.body]
  );
  const selection = useMemo(
    () => calculateSelectionStatistics(
      document.body,
      document.viewState.anchor,
      document.viewState.head
    ),
    [document.body, document.viewState.anchor, document.viewState.head]
  );
  const triggerText = documentStatisticsTriggerText(
    fullStatistics.nonWhitespaceGraphemes,
    selection.hasSelection ? selection.statistics.nonWhitespaceGraphemes : null
  );

  useEffect(() => {
    if (!open) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || triggerRef.current?.closest("[inert]") ||
        globalThis.document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      event.preventDefault();
      setOpen(false);
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [open]);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className={`document-statistics-trigger${className ? ` ${className}` : ""}`}
        aria-label={`${triggerText}，查看详细统计`}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        title="查看字数、行段、大小和时间"
        onClick={() => setOpen((current) => !current)}
      >
        {triggerText}
      </button>
      {open && typeof globalThis.document !== "undefined" && createPortal(
        <DocumentStatisticsPanel
          document={document}
          panelId={panelId}
          onClose={() => setOpen(false)}
        />,
        triggerRef.current?.closest(".app-shell") ?? globalThis.document.body
      )}
    </>
  );
}
