import type { AppWarning } from "../hooks/useWarningDismissals";

interface Props {
  warnings: AppWarning[];
  isDismissed: (warning: AppWarning) => boolean;
  onDismiss: (warning: AppWarning) => void;
  onRestore: (warning: AppWarning) => void;
}
export function WarningNotices({ warnings, isDismissed, onDismiss, onRestore }: Props) {
  if (!warnings.length) return null;
  const active = warnings.filter(warning => !isDismissed(warning));
  const ignored = warnings.filter(isDismissed);
  const card = (warning: AppWarning, dismissed: boolean) => (
    <section className={`warning-notice${dismissed ? " is-dismissed" : ""}`} key={warning.id} aria-label={warning.title}>
      <strong>{warning.title}</strong>
      <p>{warning.message}</p>
      <button type="button" aria-label={`${warning.title}：${dismissed ? "恢复提醒" : "不再提醒此项"}`}
        title={dismissed ? "重新显示此项提示" : "记住此选择；同一原因不再提醒，原因变化时重新提示"}
        onClick={() => dismissed ? onRestore(warning) : onDismiss(warning)}>{dismissed ? "恢复提醒" : "不再提醒此项"}</button>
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
