import type { AppWarning } from "../hooks/useWarningDismissals";

/** True for the one-sentence form below, where nothing is broken and only a choice is missing. */
export const onlyModelsUnset = (problems: string | null) => /^请先为[^：\n]+选择模型。$/u.test(problems ?? "");

/** Tasks missing the same thing read as one sentence instead of one line each. */
export function summarizeAiProblems(problems: { label: string; reason: string }[]): string {
  const unset = problems.map(({ reason }) => /^请先为(.+)任务选择模型。?$/u.exec(reason)?.[1]);
  if (problems.length > 1 && unset.every(Boolean)) return `请先为${unset.join("、")}选择模型。`;
  return [...new Set(problems.map(({ label, reason }) => `${label}：${reason}`))].join("\n");
}

interface Props {
  warnings: AppWarning[];
  action?: { label: string; run: () => void };
  isDismissed: (warning: AppWarning) => boolean;
  onDismiss: (warning: AppWarning) => void;
  onRestore: (warning: AppWarning) => void;
}
export function WarningNotices({ warnings, action, isDismissed, onDismiss, onRestore }: Props) {
  if (!warnings.length) return null;
  const active = warnings.filter(warning => !isDismissed(warning));
  const ignored = warnings.filter(isDismissed);
  const card = (warning: AppWarning, dismissed: boolean) => (
    <section className={`warning-notice${dismissed ? " is-dismissed" : ""}${onlyModelsUnset(warning.message) ? " is-choice" : ""}`} key={warning.id} aria-label={warning.title}>
      <strong>{warning.title}</strong>
      {!onlyModelsUnset(warning.message) && <p>{warning.message}</p>}
      <div className="warning-notice__actions">
      {action && !dismissed && <button type="button" className="is-primary" onClick={action.run}>{action.label}</button>}
      {!onlyModelsUnset(warning.message) && <button type="button" className="is-quiet" aria-label={`${warning.title}：${dismissed ? "恢复提醒" : "不再提醒"}`}
        title={dismissed ? "重新显示此项提示" : "原因不变就不再提醒"}
        onClick={() => dismissed ? onRestore(warning) : onDismiss(warning)}>{dismissed ? "恢复提醒" : "忽略"}</button>}
      </div>
    </section>
  );
  return <div className="warning-notices">
    {active.map(warning => card(warning, false))}
    {ignored.length > 0 && <details className="warning-notices__ignored">
      <summary>已忽略的提示（{ignored.length}）</summary>
      {ignored.map(warning => card(warning, true))}
    </details>}
  </div>;
}
