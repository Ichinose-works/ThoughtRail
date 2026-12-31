import { createContext, type CSSProperties, type ReactNode } from "react";

/** Changes each time a row is looked up from the settings search. */
export const SettingLookup = createContext<object | null>(null);

/** Lets the stylesheet colour the part of the track up to the thumb. */
export const rangeFill = (value: number, min: number, max: number) =>
  ({ "--range-fill": `${(value - min) / (max - min) * 100}%` }) as CSSProperties;

/** A titled block of settings; its rows share one surface and hairline dividers. */
export function SettingsGroup({ title, children }: { title?: string; children: ReactNode }) {
  return <div className="settings-group" role="group" aria-label={title}>
    {title && <h4>{title}</h4>}
    <div className="settings-rows">{children}</div>
  </div>;
}

/** One on/off preference: the name on the left, a switch on the right.
    `hint` stays in view and is for what cannot be undone or leaves this computer; `tip` waits for the pointer. */
export function ToggleRow({ label, hint, tip, titleId, checked, disabled, onToggle }: {
  label: string; hint?: ReactNode; tip?: string; titleId?: string; checked: boolean; disabled?: boolean; onToggle?: () => void;
}) {
  return <section className="settings-inline-section" aria-labelledby={titleId} title={tip}>
    <div><strong id={titleId}>{label}</strong>{hint && <small>{hint}</small>}</div>
    <button type="button" className="switch" aria-label={label} aria-description={tip} aria-pressed={checked} disabled={disabled} onClick={onToggle} />
  </section>;
}
