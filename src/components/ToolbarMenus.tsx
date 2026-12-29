import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { TaskModelButton, type TaskModelMenu } from "./AiModelPicker";
import type { AiJobKind } from "../types";
import { Icon, type IconName } from "./Icon";
import type { QuickToolbarItem } from "../utils/editorDisplayPreferences";

export interface ToolbarCommand {
  label: string;
  /** What the command does to the draft, when the name alone does not say. */
  hint?: string;
  run: () => void;
  disabled?: boolean;
  icon?: IconName;
}

/** ↑ and ↓ walk through the enabled items of an open menu, wrapping at the ends. */
export function moveMenuFocus(event: KeyboardEvent<HTMLElement>, menu: HTMLElement | null | undefined) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp" || event.defaultPrevented) return;
  const items = [...menu?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not(:disabled)') ?? []];
  if (!items.length) return;
  event.preventDefault();
  const index = items.indexOf(document.activeElement as HTMLElement);
  items[index < 0 ? (event.key === "ArrowDown" ? 0 : items.length - 1)
    : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
}

export function useDismissibleToolbarMenu(initiallyOpen = false) {
  const [open, setOpen] = useState(initiallyOpen);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.("[data-ai-model-picker]")) return;
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    };
    const dismissOnEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("[data-ai-model-picker]")) setOpen(false);
    };
    window.addEventListener("pointerdown", dismiss);
    window.addEventListener("keydown", dismissOnEscape);
    return () => {
      window.removeEventListener("pointerdown", dismiss);
      window.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);
  return { open, setOpen, ref };
}

interface AiToolbarMenuProps {
  hideTrigger?: boolean;
  overflowed?: boolean;
  /** Opens the menu from elsewhere, with the models of one task beside it when that is what the task still lacks. */
  openRequest?: { pick?: AiJobKind };
  modelMenu?: TaskModelMenu;
  warningNotices?: ReactNode;
  initiallyOpen?: boolean;
  unreadCount: number;
  pendingCount: number;
  processing: boolean;
  hasFailure: boolean;
  /** An earlier result opens without a model. */
  hasResult?: (kind: AiJobKind) => boolean;
  /** Default models, addresses and keys. */
  onOpenSettings?: () => void;
  statusText: string;
  titleLabel: string;
  titleDisabled: boolean;
  titleHint: string;
  /** Library-wide titling for untitled documents, listed under the title row. */
  libraryTitles?: { label: string; disabled: boolean; hint: string; run: () => void;
    /** Lists proposed titles for adoption. */
    review?: { label: string; disabled: boolean; hint: string; run: () => void } };
  polishLabel: string;
  polishDisabled: boolean;
  polishHint: string;
  organizationLabel: string;
  organizationDisabled: boolean;
  organizationHint: string;
  onGenerateTitle: () => void;
  onPolish: () => void;
  onOrganize: () => void;
  onOpenQueue: () => void;
}

export function AiToolbarMenu({
  hideTrigger = false,
  overflowed = false,
  openRequest,
  modelMenu,
  warningNotices,
  initiallyOpen = false,
  unreadCount,
  pendingCount,
  processing,
  hasFailure,
  hasResult,
  onOpenSettings,
  statusText,
  titleLabel,
  titleDisabled,
  titleHint,
  libraryTitles,
  polishLabel,
  polishDisabled,
  polishHint,
  organizationLabel,
  organizationDisabled,
  organizationHint,
  onGenerateTitle,
  onPolish,
  onOrganize,
  onOpenQueue
}: AiToolbarMenuProps) {
  const menu = useDismissibleToolbarMenu(initiallyOpen);
  const anchorToMore = hideTrigger || overflowed;
  const focusOnOpen = useRef(false);
  const [pick, setPick] = useState<AiJobKind>();
  useEffect(() => {
    if (!openRequest) return;
    focusOnOpen.current = !openRequest.pick; setPick(openRequest.pick); menu.setOpen(true);
  }, [openRequest, menu.setOpen]);
  const [overflowPosition, setOverflowPosition] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!menu.open) return;
    const trigger = anchorToMore
      ? menu.ref.current?.closest(".workspace-toolbar")?.querySelector(".quick-tools-trigger")
      : menu.ref.current?.querySelector(".toolbar-menu__trigger");
    const popover = menu.ref.current?.querySelector<HTMLElement>('[role="menu"]');
    if (!trigger || !popover) return;
    const update = () => {
      const rect = trigger.getBoundingClientRect();
      const below = innerHeight - 6 - rect.bottom - 4;
      const above = rect.top - 10;
      const up = below < popover.scrollHeight && above > below;
      setOverflowPosition({ position: "fixed", top: up ? "auto" : rect.bottom + 4,
        bottom: up ? innerHeight - rect.top + 4 : "auto",
        right: Math.max(6, Math.min(innerWidth - popover.offsetWidth - 6, innerWidth - rect.right)),
        maxHeight: Math.max(1, up ? above : below), overflowY: "auto" });
    };
    update();
    if (focusOnOpen.current) {
      focusOnOpen.current = false;
      popover.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    }
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(trigger);
    observer?.observe(popover);
    window.addEventListener("resize", update);
    return () => { observer?.disconnect(); window.removeEventListener("resize", update); };
  }, [anchorToMore, menu.open, menu.ref]);
  useLayoutEffect(() => {
    const row = menu.open && pick && menu.ref.current?.querySelector<HTMLElement>(`[data-model-kind="${pick}"]`);
    if (!row) return;
    setPick(undefined); modelMenu?.open(pick, row);
  }, [menu.open, pick]);
  const run = (action: () => void) => {
    menu.setOpen(false);
    action();
  };
  return (
    <div data-toolbar-tool="ai" className={`toolbar-menu toolbar-menu--ai${hideTrigger ? " quick-ai-menu-anchor" : ""}`} ref={menu.ref}>
      <button
        type="button"
        hidden={hideTrigger}
        className={`icon-button toolbar-menu__trigger${hasFailure ? " has-warning" : ""}${processing ? " is-running" : ""}`}
        aria-label="AI"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        title={statusText ? `AI · ${statusText}` : "AI"}
        onClick={() => menu.setOpen((current) => !current)}
        onKeyDown={event => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (menu.open) menu.ref.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
            else { focusOnOpen.current = true; menu.setOpen(true); }
          }
        }}
      >
        <Icon name="sparkle" size={18} />
        {hasFailure && <span className="warning-dot warning-indicator" role="img" aria-label="有提示" />}
        {unreadCount > 0 && (
          <span className="toolbar-count-badge" aria-label={`${unreadCount} 条 AI 新通知`}>
            {unreadCount}
          </span>
        )}
      </button>
      {menu.open && (
        <div className="toolbar-menu__popover ai-task-menu" role="menu" aria-label="AI 功能" style={overflowPosition}
          onKeyDown={event => {
            if (event.defaultPrevented || event.nativeEvent.isComposing) return;
            if (event.key === "Escape") {
              event.preventDefault(); event.stopPropagation(); menu.setOpen(false);
              const trigger = anchorToMore ? menu.ref.current?.closest(".workspace-toolbar")?.querySelector<HTMLElement>(".quick-tools-trigger")
                : menu.ref.current?.querySelector<HTMLElement>(".toolbar-menu__trigger");
              trigger?.focus({ preventScroll:true }); return;
            }
            moveMenuFocus(event, event.currentTarget);
          }}>
          {warningNotices}
          {([
            ["title", titleLabel, titleDisabled, titleHint, onGenerateTitle],
            ["polish", polishLabel, polishDisabled, polishHint, onPolish],
            ["organization", organizationLabel, organizationDisabled, organizationHint, onOrganize]
          ] satisfies [AiJobKind, string, boolean, string, () => void][]).map(([kind, label, disabled, hint, action]) => {
            // Without a model the task cannot run yet: the choice opens beside it, and the menu stays for the run itself.
            const unset = !!modelMenu && !modelMenu.getSelection(kind).model.trim() && !hasResult?.(kind);
            return <div className="ai-task-menu-row" key={kind}>
              <button type="button" role="menuitem" disabled={disabled} title={unset ? "先选一个模型" : hint} onClick={event => {
                if (unset) modelMenu!.open(kind, event.currentTarget.nextElementSibling as HTMLElement);
                else run(action);
              }}>{label}</button>
              {modelMenu && <TaskModelButton kind={kind} menu={modelMenu} menuItem />}
            </div>;
          })}
          <span className="toolbar-menu__separator" />
          {libraryTitles && <button type="button" role="menuitem"
            disabled={libraryTitles.disabled} title={libraryTitles.hint} onClick={() => run(libraryTitles.run)}>{libraryTitles.label}</button>}
          {libraryTitles?.review && !libraryTitles.review.disabled && <button type="button" role="menuitem"
            title={libraryTitles.review.hint} onClick={() => run(libraryTitles.review!.run)}>{libraryTitles.review.label}</button>}
          <button type="button" role="menuitem" className="ai-task-menu__queue" onClick={() => run(onOpenQueue)}>
            <span>处理队列</span>
            {(pendingCount > 0 || unreadCount > 0) && <small>{[
              pendingCount > 0 && `${pendingCount} 项待处理`, unreadCount > 0 && `${unreadCount} 条新通知`
            ].filter(Boolean).join(" · ")}</small>}
          </button>
          {onOpenSettings && <button type="button" role="menuitem" onClick={() => run(onOpenSettings)}>默认模型与密钥…</button>}
          {processing && <span className="toolbar-menu__status">{statusText}</span>}
        </div>
      )}
    </div>
  );
}

export interface WorkspaceMenuItem extends ToolbarCommand {
  /** Set for tools the user may also keep on the toolbar. */
  tool?: QuickToolbarItem;
  shortcut?: string;
  checked?: boolean;
}

/** Everything that acts on the open draft or window but does not earn a permanent button. */
export function WorkspaceMenu({ initiallyOpen = false, groups, hidden, attention = false, onTogglePin }: {
  initiallyOpen?: boolean;
  groups: readonly (readonly (WorkspaceMenuItem | false | null | undefined)[])[];
  /** Tools currently off the toolbar. */
  hidden: readonly QuickToolbarItem[];
  attention?: boolean;
  onTogglePin: (id: QuickToolbarItem) => void;
}) {
  const menu = useDismissibleToolbarMenu(initiallyOpen);
  const trigger = useRef<HTMLButtonElement>(null);
  const [position, setPosition] = useState<CSSProperties>();
  useLayoutEffect(() => {
    if (!menu.open) return;
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect();
      const width = menu.ref.current?.querySelector<HTMLElement>('[role="menu"]')?.offsetWidth ?? 0;
      if (rect) setPosition({ position: "fixed", top: rect.bottom + 6, maxHeight: `calc(100dvh - ${rect.bottom + 14}px)`,
        right: Math.max(8, Math.min(window.innerWidth - rect.right, window.innerWidth - width - 8)) });
    };
    update();
    window.addEventListener("resize", update);
    const toolbar = trigger.current?.closest(".workspace-toolbar");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (toolbar) observer?.observe(toolbar);
    return () => { window.removeEventListener("resize", update); observer?.disconnect(); };
  }, [menu.open, hidden]);
  const visible = groups.map(group => group.filter((item): item is WorkspaceMenuItem => !!item)).filter(group => group.length);
  return (
    <div className="toolbar-menu workspace-menu" ref={menu.ref} onKeyDown={event => {
      if (!menu.open) return;
      if (event.key === "Escape") trigger.current?.focus();
      moveMenuFocus(event, menu.ref.current?.querySelector<HTMLElement>('[role="menu"]'));
    }}>
      <button type="button" ref={trigger} className="icon-button quick-tools-trigger" aria-label="更多操作" title="更多操作"
        aria-haspopup="menu" aria-expanded={menu.open} onClick={() => menu.setOpen(!menu.open)}>
        <Icon name="more" size={18} />
        {attention && <span className="warning-dot warning-indicator" aria-hidden="true" />}
      </button>
      {menu.open && <div className="toolbar-menu__popover" role="menu" aria-label="更多操作" style={position}>
        {visible.map((group, index) => <Fragment key={group[0].label}>
          {index > 0 && <span className="toolbar-menu__separator" />}
          {group.map(item => {
            const pinned = item.tool && !hidden.includes(item.tool);
            return <div className="workspace-menu__row" role="none" key={item.label}>
              <button type="button" role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={item.checked}
                disabled={item.disabled} title={item.hint} onClick={() => { menu.setOpen(false); item.run(); }}>
                {item.icon && <Icon name={item.icon} />}<span>{item.label}</span>
                {item.checked && <Icon name="check" size={14} />}
                {item.shortcut && <kbd>{item.shortcut}</kbd>}
              </button>
              {item.tool && <button type="button" className="workspace-menu__pin" aria-pressed={pinned}
                aria-label={`${pinned ? "从工具栏移除" : "放到工具栏"}：${item.label}`} title={pinned ? "从工具栏移除" : "放到工具栏"}
                onClick={() => onTogglePin(item.tool!)}><Icon name="pin" size={14} /></button>}
            </div>;
          })}
        </Fragment>)}
      </div>}
    </div>
  );
}
