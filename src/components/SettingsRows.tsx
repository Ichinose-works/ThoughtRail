import type { ReactNode } from "react";

/** A titled block of settings; its rows share one surface and hairline dividers. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return <div className="settings-group" role="group" aria-label={title}>
    {title && <h4>{title}</h4>}
    <div className="settings-rows">{children}</div>
  </div>;
}

/** One on/off preference: the name on the left, a switch on the right. */
export function ToggleRow({ label, hint, titleId, checked, disabled, onToggle }: {
  label: string; hint?: ReactNode; titleId?: string; checked: boolean; disabled?: boolean; onToggle?: () => void;
}) {
  return <section className="settings-inline-section" aria-labelledby={titleId}>
    <div><strong id={titleId}>{label}</strong>{hint && <small>{hint}</small>}</div>
    <button type="button" className="switch" aria-label={label} aria-pressed={checked} disabled={disabled} onClick={onToggle} />
  </section>;
}
