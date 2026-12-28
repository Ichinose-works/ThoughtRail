import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { documentDisplayTitle } from "../utils/documentDisplayTitle";
import { branch, command, ContextActionMenu, type MenuEntries } from "./ContextActionMenu";
import type { WorkspaceAction, WorkspaceDocument, WorkspaceOverview, WorkspaceWindow } from "../services/workspaceOrganizer";
import "./WorkspaceWindows.css";
import { Icon } from "./Icon";

type Page = "groups" | "recent";
type Act = (input: WorkspaceAction) => Promise<boolean>;
interface Props {
  overview: WorkspaceOverview | null;
  currentDocumentId: string | null;
  showDraftTitles?: boolean;
  busy: boolean;
  error: string | null;
  onAction: Act;
  onClose: () => void;
}

const stateNames = { open: "已打开", parked: "已暂存", closed: "已关闭" };

function matches(text: string | null | undefined, needle: string) {
  return Boolean(text?.toLocaleLowerCase().includes(needle));
}
function matchesDocument(doc: WorkspaceDocument, needle: string) {
  return matches(doc.title, needle) || matches(doc.proposedTitle, needle);
}
function matchesWindow(item: WorkspaceWindow, needle: string) {
  return !needle || matches(item.libraryName, needle) || matches(item.scope, needle) || item.docs.some(doc => matchesDocument(doc, needle));
}

function MenuButton({ label, children, actions, search, disabled, className }: {
  label: string; children: ReactNode; actions: MenuEntries; search?: string; disabled?: boolean; className?: string;
}) {
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  return <>
    <button type="button" aria-label={label} title={label} aria-haspopup="menu" aria-expanded={Boolean(position)}
      disabled={disabled} className={className} onPointerDown={event => { if (position) event.stopPropagation(); }}
      onClick={event => {
        const rect = event.currentTarget.getBoundingClientRect();
        setPosition(position ? null : { x: rect.left, y: rect.bottom + 2 });
      }}>{children}</button>
    {position && <ContextActionMenu label={label} position={position} actions={actions} search={search}
      onClose={() => setPosition(null)} />}
  </>;
}

interface Prompt {
  title: string;
  submitLabel: string;
  initial?: string;
  action: (value: string) => WorkspaceAction;
}

function PromptForm({ prompt, busy, act, close }: { prompt: Prompt; busy: boolean; act: Act; close: () => void }) {
  const [value, setValue] = useState(prompt.initial ?? "");
  const composing = useRef(false);
  const needsName = prompt.initial !== undefined;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (composing.current || busy || (needsName && !value.trim())) return;
    if (await act(prompt.action(value.trim()))) close();
  }
  return <form className="workspace-name-form" onSubmit={event => void submit(event)}>
    {needsName ? <input autoFocus aria-label={prompt.title} placeholder={prompt.title} value={value} disabled={busy}
      onFocus={event => event.target.select()} onChange={event => setValue(event.target.value)}
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} />
      : <span>{prompt.title}</span>}
    <button type="submit" disabled={busy || needsName && !value.trim()}>{prompt.submitLabel}</button>
    <button type="button" autoFocus={!needsName} onClick={close}>取消</button>
  </form>;
}

interface RowProps {
  item: WorkspaceWindow;
  overview: WorkspaceOverview;
  showLibrary: boolean;
  needle: string;
  showDraftTitles: boolean;
  busy: boolean;
  act: Act;
  jump: Act;
}

function WindowRow({ item, overview, showLibrary, needle, showDraftTitles, busy, act, jump }: RowProps) {
  const [expanded, setExpanded] = useState(false);
  const active = item.docs.find(doc => doc.id === item.activeId);
  const title = item.scope || (active && documentDisplayTitle(active, showDraftTitles)) || item.libraryName;
  const primary: WorkspaceAction = { action: item.state === "open" ? "activate" : "restore", windowId: item.id };
  const current = item.id === overview.currentWindowId;
  const visibleDocs = needle ? item.docs.filter(doc => matchesDocument(doc, needle)) : expanded ? item.docs : [];
  const assignment = (groupId: string | null) => act({ action: "assignGroup", windowId: item.id, groupId });
  return <article className="workspace-window-row" data-window-id={item.id} aria-label={`${title} · ${stateNames[item.state]}`}>
    <div className="workspace-window-line">
      <button type="button" className="workspace-item-title" title={`${item.libraryName} · ${title}`}
        disabled={busy} onClick={() => void jump(primary)}>{title}</button>
      {showLibrary && title !== item.libraryName && <small className="workspace-library-label" title={item.libraryName}>{item.libraryName}</small>}
      {current && <small className="workspace-current">本窗口</small>}
      {item.state === "parked" && <small className="workspace-parked">暂存</small>}
      {item.docs.length > 0 && !needle && <button type="button" className="workspace-tab-count"
        aria-label={`${expanded ? "收起" : "查看"}${title}的 ${item.docs.length} 个标签`}
        title={expanded ? "收起标签" : "查看标签"} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {item.docs.length} 个标签<Icon name={expanded ? "chevronDown" : "chevronRight"} size={12} />
      </button>}
      {item.state !== "closed" && <MenuButton label={`${title}的窗口操作`} className="workspace-actions"
        disabled={busy} actions={[
          item.state === "open" && command("暂时关闭", () => act({ action: "park", windowId: item.id })),
          branch("移到工作组", [
            command("未分组", () => assignment(null), { id: "ungrouped", radio: true, checked: !item.groupId }),
            ...overview.groups.map(group => command(group.name, () => assignment(group.id),
              { id: group.id, radio: true, checked: group.id === item.groupId }))
          ], overview.groups.length > 8 ? "查找工作组" : undefined)
        ]}>⋯</MenuButton>}
    </div>
    {visibleDocs.length > 0 && <ul className="workspace-window-tabs">
      {visibleDocs.map(doc => <li key={doc.id}><button type="button" disabled={busy}
        onClick={() => void jump({ action: "activate", windowId: item.id, documentId: doc.id })}>
        <span>{documentDisplayTitle(doc, showDraftTitles)}</span>
        <small>{doc.id === item.activeId ? "活动标签" : "后台标签"}</small>
      </button></li>)}
    </ul>}
  </article>;
}

interface WindowGroup { id: string | null; name: string; windows: WorkspaceWindow[]; parked: number }
function windowGroups(overview: WorkspaceOverview): WindowGroup[] {
  const groups = new Map<string | null, WindowGroup>(overview.groups.map(group =>
    [group.id, { id: group.id, name: group.name, windows: [], parked: 0 }]));
  const ungrouped: WindowGroup = { id: null, name: "未分组", windows: [], parked: 0 };
  groups.set(null, ungrouped);
  let currentGroup: WindowGroup | undefined;
  for (const window of overview.windows) {
    if (window.state === "closed") continue;
    const group = groups.get(window.groupId) ?? ungrouped;
    if (window.state === "parked") group.parked++;
    if (window.id === overview.currentWindowId) {
      group.windows.unshift(window);
      currentGroup = group;
    } else group.windows.push(window);
  }
  if (!ungrouped.windows.length) groups.delete(null);
  const sorted = [...groups.values()].filter(group => group !== currentGroup);
  return currentGroup ? [currentGroup, ...sorted] : sorted;
}

export function WorkspaceWindows({ overview, currentDocumentId, showDraftTitles = false, busy, error, onAction, onClose }: Props) {
  const [page, setPage] = useState<Page>("groups");
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string | null>>(new Set());
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const dialog = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!origin.current && document.activeElement instanceof HTMLElement) origin.current = document.activeElement;
    search.current?.focus();
  }, []);
  const dismiss = () => {
    onClose();
    if (origin.current?.isConnected) origin.current.focus({ preventScroll: true });
  };
  const jump: Act = async input => {
    const success = await onAction(input);
    if (success) onClose();
    return success;
  };
  const closePrompt = () => { setPrompt(null); search.current?.focus({ preventScroll: true }); };
  const request = (next: Prompt) => setPrompt(next);
  const createGroup = () => request({ title: "工作组名称", submitLabel: "新建工作组", initial: "",
    action: name => ({ action: "createGroup", name }) });
  const createLayout = () => request({ title: "布局名称", submitLabel: "保存布局", initial: "",
    action: name => ({ action: "createLayout", name }) });
  const confirm = (title: string, submitLabel: string, action: WorkspaceAction) =>
    request({ title, submitLabel, action: () => action });
  const needle = query.trim().toLocaleLowerCase();
  const pins = overview?.pins ?? [];
  const currentPinned = pins.some(doc => doc.id === currentDocumentId);
  const pinActions: MenuEntries = [
    currentDocumentId && command(currentPinned ? "取消置顶当前文档" : "置顶当前文档",
      () => onAction({ action: "setPin", documentId: currentDocumentId, pinned: !currentPinned })),
    ...pins.map(doc => command(documentDisplayTitle(doc, showDraftTitles),
      () => jump({ action: "openDocument", documentId: doc.id }),
      { id: doc.id, title: [doc.title, doc.proposedTitle].filter(Boolean).join(" · ") })),
    !pins.length && command("本库暂无置顶文档", () => {}, { disabled: true }),
    branch("管理置顶", pins.map((doc, index) => ({ id: doc.id, label: documentDisplayTitle(doc, showDraftTitles),
      children: [
        command("上移", () => onAction({ action: "movePin", documentId: doc.id, direction: "up" }), { disabled: index === 0 }),
        command("下移", () => onAction({ action: "movePin", documentId: doc.id, direction: "down" }), { disabled: index === pins.length - 1 }),
        command("取消置顶", () => onAction({ action: "setPin", documentId: doc.id, pinned: false }))
      ] })), pins.length > 8 ? "查找置顶文档" : undefined)
  ];
  const layouts = overview?.layouts ?? [];
  const moreActions: MenuEntries = [
    command("新建工作组…", createGroup),
    branch("布局", [
      command("保存当前布局…", createLayout),
      ...layouts.map(layout => ({ id: layout.id, label: layout.name, title: `${layout.name} · ${layout.windowCount} 扇窗口`,
        children: [
          command("恢复布局", () => onAction({ action: "restoreLayout", layoutId: layout.id })),
          command("更新布局…", () => confirm(`用当前打开的窗口更新《${layout.name}》？`, "确认更新布局",
            { action: "updateLayout", layoutId: layout.id })),
          command("删除布局…", () => confirm(`删除布局《${layout.name}》？`, "确认删除布局",
            { action: "removeLayout", layoutId: layout.id }), { danger: true })
        ] }))
    ], layouts.length > 8 ? "查找布局" : undefined)
  ];
  const groups = overview ? windowGroups(overview).map(group => ({
    ...group, windows: matches(group.name, needle) ? group.windows : group.windows.filter(item => matchesWindow(item, needle))
  })).filter(group => !needle || group.windows.length || matches(group.name, needle)) : [];
  const tabs = overview?.tabs.filter(doc => matchesDocument(doc, needle)) ?? [];
  const closed = overview?.windows.filter(item => item.state === "closed" && matchesWindow(item, needle)) ?? [];
  const showLibrary = new Set(overview?.windows.map(item => item.libraryId)).size > 1;
  const row = (item: WorkspaceWindow) => overview && <WindowRow key={item.id} item={item} overview={overview}
    needle={needle} showLibrary={showLibrary} showDraftTitles={showDraftTitles} busy={busy} act={onAction} jump={jump} />;
  const toggleGroup = (id: string | null) => setCollapsed(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  function selectPage(next: Page) { setPage(next); setPrompt(null); }

  return <div className="dialog-backdrop workspace-windows-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) dismiss(); }}>
    <section ref={dialog} className="vault-dialog workspace-windows" role="dialog" aria-modal="true" aria-label="窗口"
      onKeyDown={event => {
        if (event.defaultPrevented || event.nativeEvent.isComposing || event.keyCode === 229 || event.key === "Process") return;
        if (event.key === "Escape") { event.preventDefault(); if (prompt) closePrompt(); else dismiss(); }
        if (event.key === "Tab") {
          const targets = [...(dialog.current?.querySelectorAll<HTMLElement>("button:enabled, input:enabled") ?? [])];
          const edge = event.shiftKey ? targets[0] : targets.at(-1);
          if (document.activeElement === edge) {
            event.preventDefault();
            (event.shiftKey ? targets.at(-1) : targets[0])?.focus();
          }
        }
      }}>
      <header className="vault-dialog__header"><h2>窗口</h2>
        <div className="workspace-board-tools">
          <MenuButton label="置顶文档" disabled={!overview || busy} actions={pinActions}
            search={pins.length > 8 ? "查找置顶文档" : undefined}>置顶文档<Icon name="chevronDown" size={12} /></MenuButton>
          <MenuButton label="更多窗口操作" disabled={!overview || busy} actions={moreActions}><Icon name="more" size={18} /></MenuButton>
          <button className="dialog-close" type="button" aria-label="关闭窗口面板" onClick={dismiss}><Icon name="close" size={18} /></button>
        </div>
      </header>
      <div className="workspace-window-nav">
        <nav aria-label="窗口视图"><button type="button" aria-pressed={page === "groups"} onClick={() => selectPage("groups")}>工作组</button>
          <button type="button" aria-pressed={page === "recent"} onClick={() => selectPage("recent")}>最近关闭</button></nav>
        <input ref={search} type="search" aria-label="搜索窗口、文档或名称" placeholder={page === "groups" ? "搜索工作组、窗口或标签" : "搜索关闭的窗口或标签"}
          value={query} onChange={event => { setQuery(event.target.value); setCollapsed(new Set()); }} />
      </div>
      {prompt && <PromptForm key={prompt.title} prompt={prompt} busy={busy} act={onAction} close={closePrompt} />}
      {error && <p className="workspace-error" role="alert">{error}</p>}
      <div className="vault-dialog__body workspace-window-content" aria-busy={busy}>
        {!overview ? <p className="workspace-empty" role="status">{error ? "等待重新读取窗口。" : "正在读取窗口…"}</p>
          : page === "recent" ? <>
            <h3>最近关闭的窗口</h3>
            {closed.length ? closed.map(row) : <p className="workspace-empty">没有匹配的已关闭窗口。</p>}
            <h3>最近关闭的标签</h3>
            {tabs.length ? tabs.map(doc => <button key={doc.id} className="workspace-recent-tab" type="button" disabled={busy}
              onClick={() => void jump({ action: "openDocument", documentId: doc.id, recent: true })}>
              {documentDisplayTitle(doc, showDraftTitles)}</button>) : <p className="workspace-empty">本库没有匹配的已关闭标签。</p>}
          </> : <>
            {groups.map(group => {
              const groupId = group.id;
              const expanded = !collapsed.has(groupId);
              return <section className="workspace-group" key={groupId ?? "ungrouped"} aria-label={group.name}>
                <div className="workspace-group-heading">
                  <h3><button type="button" className="workspace-group-toggle" aria-expanded={expanded}
                    onClick={() => toggleGroup(groupId)}>
                    <Icon name={expanded ? "chevronDown" : "chevronRight"} size={14} /><span>{group.name}</span>
                    <small>{group.windows.length}</small>
                  </button></h3>
                  {groupId && <><button type="button" className="workspace-restore-group" disabled={busy || !group.parked}
                    title={`恢复组内 ${group.parked} 扇暂存的窗口`} onClick={() => void onAction({ action: "restoreGroup", groupId })}>恢复整组</button>
                    <MenuButton label={`${group.name}的工作组操作`} className="workspace-actions" disabled={busy} actions={[
                      command("改名…", () => request({ title: "新工作组名称", submitLabel: "保存名称", initial: group.name,
                        action: name => ({ action: "renameGroup", groupId, name }) })),
                      command("解散工作组…", () => confirm(`解散《${group.name}》并将成员移到未分组？`, "确认解散",
                        { action: "removeGroup", groupId }), { danger: true })
                    ]}>⋯</MenuButton></>}
                </div>
                {expanded && (group.windows.length ? group.windows.map(row) : <p className="workspace-empty">暂无窗口</p>)}
              </section>;
            })}
            {!groups.length && <p className="workspace-empty">{needle ? "没有匹配的工作组、窗口或标签。" : "暂无打开或暂存的窗口。"}</p>}
          </>}
      </div>
    </section>
  </div>;
}
