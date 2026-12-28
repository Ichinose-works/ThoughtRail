import type { LibraryTitleRunResult, LibraryTitleRunView } from "../hooks/useLibraryTitleRun";
import "./libraryTitleRun.css";

/**
 * Progress of a library-wide title run, shown only in the window that started it.
 * After a run that wrote titles, a result card offers to display and adopt them.
 */
export function LibraryTitleRunPanel({ run, result, showDraftTitles, onPause, onResume, onStop, onShowDraftTitles, onReview, onDismiss }: {
  run: LibraryTitleRunView | null;
  result?: LibraryTitleRunResult | null;
  showDraftTitles?: boolean;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onShowDraftTitles?: () => void;
  onReview?: () => void;
  onDismiss?: () => void;
}) {
  if (!run && result) {
    return <div className="library-title-run library-title-run--done" role="group" aria-label="全库拟题结果">
      <div className="library-title-run__summary">
        <span role="status">{result.summary}</span>
        <small>{showDraftTitles ? "侧栏和标题已显示拟定标题；采纳后才成为正式标题。"
          : "拟定标题只在开启显示后出现在侧栏和标题处，也可以逐条或全部采纳为正式标题。"}</small>
      </div>
      <div className="library-title-run__actions">
        {!showDraftTitles && <button type="button" onClick={onShowDraftTitles}>用拟定标题显示文档名</button>}
        <button type="button" onClick={onReview}>查看并采纳</button>
        <button type="button" aria-label="关闭全库拟题结果" onClick={onDismiss}>关闭</button>
      </div>
    </div>;
  }
  if (!run) return null;
  const paused = run.status === "paused";
  const state = paused ? "已暂停" : run.waiting ? "等待其他 AI 任务" : null;
  return <div className="library-title-run" role="group" aria-label={run.simulated ? "模拟全库拟题" : "全库拟题"}>
    <div className="library-title-run__summary">
      <span role="status">
        {run.simulated ? "模拟拟题" : "全库拟题"} · 已拟 {run.titled} / {run.total}
        {run.skipped > 0 && ` · 跳过 ${run.skipped}`}{state && ` · ${state}`}
      </span>
      <progress max={run.total} value={Math.min(run.total, run.titled + run.skipped)} aria-hidden="true" />
    </div>
    {run.message && <small role="alert">{run.message}</small>}
    <div className="library-title-run__actions">
      {paused
        ? <button type="button" onClick={onResume}>继续</button>
        : <button type="button" onClick={onPause}>暂停</button>}
      <button type="button" onClick={onStop}>停止</button>
    </div>
  </div>;
}
