import { Icon } from "./Icon";

/** Opens and closes the column on one side. It keeps its place in the window's corner whichever way the column is, so a second click where the pointer already rests undoes the first. */
export function PanelToggle({ side, labels, open, shortcut, disabled, hidden, onToggle }: {
  side: "left" | "right"; labels: { open: string; close: string }; open: boolean; shortcut?: string; disabled?: boolean; hidden?: boolean; onToggle: () => void;
}) {
  const label = open ? labels.close : labels.open;
  return <button type="button" className={`icon-button panel-toggle panel-toggle--${side}`} data-open={open || undefined}
    aria-label={label} title={shortcut ? `${label}（${shortcut}）` : label} disabled={disabled} hidden={hidden}
    // The caret and the selection stay where they are.
    onMouseDown={event => { if (event.button === 0) event.preventDefault(); }} onClick={onToggle}>
    <Icon name={side === "left" ? "sidebar" : "panelRight"} size={18} />
  </button>;
}
