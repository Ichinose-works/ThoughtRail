import { useId, useState } from "react";
import { tell } from "./AskDialog";
import { FileReferenceMenu } from "./FileReferenceMenu";
import { Icon } from "./Icon";

interface MenuAction {
  label: string;
  id?: string;
  run?: () => unknown;
  children?: MenuEntries;
  search?: string;
  disabled?: boolean;
  checked?: boolean;
  radio?: boolean;
  danger?: boolean;
  title?: string;
  shortcut?: string;
  /** Starts a new group. */
  divider?: boolean;
}
export type MenuEntries = readonly (MenuAction | false | null | undefined | "")[];

export function command(label: string, run: () => unknown, options: Omit<MenuAction, "label" | "run" | "children"> = {}): MenuAction {
  return { label, run, ...options };
}

export function branch(label: string, children: MenuEntries, search?: string): MenuAction | null {
  return children.some(Boolean) ? { label, children, search } : null;
}

interface ContextActionMenuProps {
  position: { x: number; y: number };
  label: string;
  search?: string;
  heading?: string;
  actions: MenuEntries;
  onClose: () => void;
  onError?: (message: string) => void;
  className?: string;
}

export function ContextActionMenu(props: ContextActionMenuProps) {
  return <MenuLevel {...props} />;
}

function MenuLevel({ position, label, heading, actions, onClose, onError, className = "", search, anchor, onCollapse, id }:
  ContextActionMenuProps & { search?: string; anchor?: HTMLButtonElement; onCollapse?: () => void; id?: string }) {
  const [open, setOpen] = useState<{ key: string; button: HTMLButtonElement } | null>(null);
  const [query, setQuery] = useState("");
  const submenuId = useId();
  const needle = query.trim().toLocaleLowerCase();
  const items = actions.filter((item): item is MenuAction => !!item &&
    (!needle || (item.title ?? item.label).toLocaleLowerCase().includes(needle)));
  const active = open && items.find(item => (item.id ?? item.label) === open.key && !item.disabled);

  function activate(item: MenuAction, button: HTMLButtonElement) {
    if (item.children) {
      const key = item.id ?? item.label;
      setOpen(open?.key === key ? null : { key, button });
      return;
    }
    onClose();
    const report = (error: unknown) => { if (onError) onError(String(error)); else void tell("没有完成", String(error)); };
    try { void Promise.resolve(item.run?.()).catch(report); }
    catch (error) { report(error); }
  }

  return <FileReferenceMenu id={id} anchor={anchor} onCollapse={onCollapse} label={label} position={position}
    busy={false} className={`context-action-menu ${className}`} onClose={onClose} closeOnBlur>
    {heading && <div className="sidebar-context-menu__title" title={heading}>{heading}</div>}
    {search && <input type="search" className="context-action-menu__search" aria-label={search} placeholder={search}
      value={query} onChange={event => { setQuery(event.target.value); setOpen(null); }} />}
    {items.map(item => {
      const key = item.id ?? item.label;
      const expanded = active === item;
      return <button key={key} type="button" data-menu-key={key}
        role={item.checked === undefined ? "menuitem" : item.radio ? "menuitemradio" : "menuitemcheckbox"}
        aria-checked={item.checked} aria-haspopup={item.children ? "menu" : undefined}
        aria-expanded={item.children ? expanded : undefined} aria-controls={expanded ? submenuId : undefined}
        disabled={item.disabled} className={[item.danger && "is-danger", item.divider && "has-divider"].filter(Boolean).join(" ") || undefined}
        title={item.title ?? item.label} onClick={event => activate(item, event.currentTarget)}>
        <span>{item.label}</span>{item.shortcut && <kbd>{item.shortcut}</kbd>}{item.children ? <Icon name={expanded ? "chevronLeft" : "chevronRight"} size={14} /> : item.checked && <Icon name="check" size={14} />}
      </button>;
    })}
    {search && !items.length && <div className="sidebar-context-menu__group-label" role="status">没有匹配的目标</div>}
    {open && active?.children && <MenuLevel key={open.key} id={submenuId} position={position} label={active.label} search={active.search}
      actions={active.children} anchor={open.button} onClose={onClose} onError={onError} onCollapse={() => setOpen(null)} />}
  </FileReferenceMenu>;
}
