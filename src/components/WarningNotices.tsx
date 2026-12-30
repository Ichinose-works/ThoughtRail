import type { AppWarning } from "../hooks/useWarningDismissals";

/** Tasks held up by the same thing share a line. */
export function summarizeAiProblems(problems: { label: string; reason: string }[]): string {
  const labels = new Map<string, string[]>();
  for (const { label, reason } of problems) labels.set(reason, [...labels.get(reason) ?? [], label]);
  return [...labels].map(([reason, tasks]) => `${tasks.join("、")}：${reason}`).join("\n");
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
    <section className={`warning-notice${dismissed ? " is-dismissed" : ""}`} key={warning.id} aria-label={warning.title}>
      <strong>{warning.title}</strong>
      <p>{warning.message}</p>
      <div className="warning-notice__actions">
      {action && !dismissed && <button type="button" className="is-primary" onClick={action.run}>{action.label}</button>}
      <button type="button" className="is-quiet" aria-label={`${warning.title}：${dismissed ? "恢复提醒" : "不再提醒"}`}
        title={dismissed ? "重新显示此项提示" : "原因不变就不再提醒"}
        onClick={() => dismissed ? onRestore(warning) : onDismiss(warning)}>{dismissed ? "恢复提醒" : "忽略"}</button>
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
