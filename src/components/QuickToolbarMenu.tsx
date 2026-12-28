import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { QUICK_TOOLBAR_ITEMS, type QuickToolbarItem } from "../utils/editorDisplayPreferences";
import { useDismissibleToolbarMenu, type ToolbarCommand } from "./ToolbarMenus";
import "./quickDocumentTools.css";

export type QuickToolbarCommands = Record<QuickToolbarItem, ToolbarCommand[]>;

export function QuickToolbarMenu({ commands, hidden, overflow, extra, onTogglePin }: {
  commands: QuickToolbarCommands; hidden: readonly QuickToolbarItem[]; onTogglePin: (id: QuickToolbarItem) => void;
  overflow: readonly string[]; extra: ToolbarCommand[];
}) {
  const menu = useDismissibleToolbarMenu();
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState<QuickToolbarItem | null>(null);
  const [showPinned, setShowPinned] = useState(false);
  const [position, setPosition] = useState({ right: 8, top: 40 });
  useEffect(() => {
    if (!menu.open) { setExpanded(null); setShowPinned(false); }
  }, [menu.open]);
  useLayoutEffect(() => {
    if (!menu.open) return;
    const update = () => {
      const rect = trigger.current?.getBoundingClientRect();
      if (rect) setPosition({ right: Math.min(Math.max(6, window.innerWidth - rect.right),
        Math.max(6, window.innerWidth - 258)), top: rect.bottom + 4 });
    };
    update();
    window.addEventListener("resize", update);
    const toolbar = trigger.current?.closest(".workspace-toolbar");
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
    if (toolbar) observer?.observe(toolbar);
    return () => { window.removeEventListener("resize", update); observer?.disconnect(); };
  }, [menu.open, hidden, overflow]);

  const run = (command: ToolbarCommand) => { menu.setOpen(false); command.run(); };
  const row = ({ id, label }: typeof QUICK_TOOLBAR_ITEMS[number]) => {
    const options = commands[id];
    const single = options.length === 1 ? options[0] : null;
    const pinned = !hidden.includes(id);
    const open = expanded === id;
    return <div className="quick-tool-row" key={id}>
      <button type="button" role="menuitem" disabled={!options.length || single?.disabled}
        aria-expanded={single ? undefined : open} onClick={() => single ? run(single) : setExpanded(open ? null : id)}>
        {single ? single.label : label}{!single && <span aria-hidden="true">{open ? "▾" : "▸"}</span>}
      </button>
      <button type="button" className="quick-tool-pin" aria-label={`${pinned ? "取消固定" : "固定"}${label}`}
        title={pinned ? "从工具栏收起" : "固定到工具栏"} aria-pressed={pinned} onClick={() => onTogglePin(id)}>
        <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
          <path d="m12 2 6 6-2 1-2-1-4 4 1 2-1 1-6-6 1-1 2 1 4-4-1-2zM7 12l-4 5" />
        </svg>
      </button>
      {!single && open && <div className="quick-tool-row__commands">
        {options.map(command => <button type="button" key={command.label} disabled={command.disabled}
          role="menuitem" onClick={() => run(command)}>{command.label}</button>)}
      </div>}
    </div>;
  };
  const pair = QUICK_TOOLBAR_ITEMS.find(item => item.id === "pair")!;
  const closeWindows = QUICK_TOOLBAR_ITEMS.find(item => item.id === "more")!;
  const folded = (id: QuickToolbarItem) => hidden.includes(id) || overflow.includes(id);
  const hiddenTools = QUICK_TOOLBAR_ITEMS.filter(item => item.id !== "pair" && item.id !== "more" && folded(item.id));
  const pinned = QUICK_TOOLBAR_ITEMS.filter(item => item.id !== "pair" && !folded(item.id));
  return <div ref={menu.ref} className="toolbar-menu quick-toolbar-menu"
    onKeyDown={event => { if (event.key === "Escape") trigger.current?.focus(); }}>
    <button type="button" ref={trigger} className="text-action quick-tools-trigger" aria-label="更多工具选项"
      aria-haspopup="menu" aria-expanded={menu.open} title="更多" onClick={() => menu.setOpen(!menu.open)}>•••</button>
    {menu.open && <div className="toolbar-menu__popover quick-tools-popover" role="menu" aria-label="快速记录更多工具"
      style={{ right: position.right, top: position.top, maxHeight: `calc(100dvh - ${position.top + 6}px)` }}>
      {row(pair)}
      {hiddenTools.map(row)}
      {extra.map(command => <button role="menuitem" type="button" key={command.label}
        disabled={command.disabled} onClick={() => run(command)}>{command.label}</button>)}
      {pinned.length > 0 && <>
        <span className="toolbar-menu__separator" />
        <button type="button" role="menuitem" aria-expanded={showPinned} onClick={() => setShowPinned(value => !value)}>
          已固定工具<span aria-hidden="true">{showPinned ? "▾" : "▸"}</span>
        </button>
        {showPinned && pinned.map(row)}
      </>}
      {folded("more") && <><span className="toolbar-menu__separator" />{row(closeWindows)}</>}
    </div>}
  </div>;
}
