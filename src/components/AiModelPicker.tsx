import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type {
  AiConnectionState, AiJobKind, AiModelSelection, AiProvider, AiProviderModel,
  CloudAiProvider, OllamaModel
} from "../types";
import { AI_PROVIDER_LABELS } from "../hooks/useLocalAi";
import { AI_JOB_KIND_LABELS, AI_TASKS } from "../utils/aiQueue";
import { curatedTextModels, modelDisplayName, writesText } from "../utils/aiModelCatalog";
import { maxSubmenuWidth, placeViewportAwareSubmenu } from "../utils/floatingMenu";
import "./AiModelPicker.css";
import { Icon } from "./Icon";

const PROVIDERS: readonly AiProvider[] = ["ollama", "openai", "gemini", "claude"];
/** What a choice changes: only the next run here, this task's default, or the default of every task. */
export type ModelScope = "once" | "task" | "all";

export interface TaskModelMenu {
  getSelection: (kind: AiJobKind) => AiModelSelection;
  hasChoice: (kind: AiJobKind) => boolean;
  /** From the settings, `everyTask` chooses the default for all tasks at once. */
  open: (kind: AiJobKind, anchor: HTMLElement, everyTask?: boolean, provider?: AiProvider) => void;
}

export function TaskModelButton({ kind, menu, menuItem = false, disabled = false }: {
  kind: AiJobKind; menu: TaskModelMenu; menuItem?: boolean; disabled?: boolean;
}) {
  const { provider, model } = menu.getSelection(kind), once = menu.hasChoice(kind);
  const label = model ? `${once ? "本次" : "默认"} · ${AI_PROVIDER_LABELS[provider]} / ${model}` : "尚未选择";
  return <button type="button" className={`task-model-button${model ? "" : " is-unset"}`} role={menuItem ? "menuitem" : undefined} data-model-kind={kind}
    disabled={disabled} aria-haspopup="dialog" aria-expanded="false" aria-label={`选择${AI_JOB_KIND_LABELS[kind]}模型，${label}`}
    title={label} onClick={event => menu.open(kind, event.currentTarget)}
    onKeyDown={event => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown" && !menuItem) {
        event.preventDefault(); event.stopPropagation(); menu.open(kind, event.currentTarget);
      }
    }}>
    <span>{model ? modelDisplayName(model) : "选择模型"}</span>{once && <small>本次</small>}<Icon name="chevronDown" size={12} />
  </button>;
}

interface AiModelPickerProps {
  anchor: HTMLElement;
  kind: AiJobKind;
  /** Set in the settings, where the row already says what is being changed. */
  fixedScope?: "task" | "all";
  /** What one run covers here: one document, or the batch about to be queued. */
  batch?: boolean;
  /** With no document in front there is no next run to choose for. */
  canOnce?: boolean;
  selection: AiModelSelection;
  /** `selection` was chosen for the next run and is not the default. */
  chosenOnce?: boolean;
  defaults: Record<AiJobKind, AiModelSelection>;
  initialProvider?: AiProvider;
  models: OllamaModel[];
  cloudModels: Record<CloudAiProvider, AiProviderModel[]>;
  credentials: Record<CloudAiProvider, boolean>;
  credentialsLoading: boolean;
  connectionState: AiConnectionState;
  connectionError: string | null;
  cloudErrors: Partial<Record<CloudAiProvider, string>>;
  refresh: (provider: AiProvider) => Promise<unknown>;
  onChoose: (selection: AiModelSelection, scope: ModelScope) => void;
  onFollowDefault: () => void;
  onManage: (provider: AiProvider) => void;
  onClose: () => void;
}

function placePicker(element: HTMLElement, anchor: HTMLElement) {
  const rect = anchor.getBoundingClientRect();
  const parentMenu = anchor.closest('[role="menu"]');
  const padding = 8, gap = 4;
  if (parentMenu) {
    const parent = parentMenu.getBoundingClientRect();
    element.style.maxHeight = `calc(100dvh - ${padding * 2}px)`;
    element.style.maxWidth = "";
    const row = { left: parent.left, right: parent.right, top: rect.top, bottom: rect.bottom };
    const viewport = { width: innerWidth, height: innerHeight };
    const side = placeViewportAwareSubmenu(row, element.getBoundingClientRect(), viewport, gap, padding).horizontal;
    element.style.maxWidth = `${maxSubmenuWidth(parent, side, innerWidth, padding)}px`;
    const point = placeViewportAwareSubmenu(row, element.getBoundingClientRect(), viewport, gap, padding, side);
    element.style.left = `${point.left}px`;
    element.style.top = `${point.top}px`;
  } else {
    const below = innerHeight - rect.bottom - gap - padding;
    const above = rect.top - gap - padding;
    const upwards = below < element.scrollHeight + 2 && above > below;
    element.style.maxHeight = `${Math.max(1, upwards ? above : below)}px`;
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(padding, Math.min(rect.left, innerWidth - padding - width))}px`;
    element.style.top = `${Math.max(padding, upwards ? rect.top - gap - height : rect.bottom + gap)}px`;
  }
}

function validModelId(id: string) {
  return Boolean(id) && Array.from(id).length <= 160 && !/\p{Cc}/u.test(id);
}

/** Choosing here only records which model to use; nothing is sent to it until a task is run. */
export function AiModelPicker({
  anchor, kind, fixedScope, batch = false, canOnce = true, selection, chosenOnce = false, defaults, initialProvider, models, cloudModels, credentials, credentialsLoading,
  connectionState, connectionError, cloudErrors, refresh, onChoose, onFollowDefault, onManage, onClose
}: AiModelPickerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const ownDefault = defaults[kind], everyTask = fixedScope === "all";
  const mixed = AI_TASKS.some(task => defaults[task].model !== ownDefault.model || defaults[task].provider !== ownDefault.provider);
  // With a model of its own for each task, none is the one in use for all.
  const inUse = everyTask && mixed ? null : selection;
  const [provider, setProvider] = useState(initialProvider ?? selection.provider);
  // Reaching the other tasks is always asked for, never where a choice starts.
  const [scope, setScope] = useState<ModelScope>(fixedScope ?? (canOnce && (chosenOnce || ownDefault.model) ? "once" : "task"));
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, string>>>({
    ...(inUse && { [ownDefault.provider]: ownDefault.model, [inUse.provider]: inUse.model })
  });
  const [search, setSearch] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [reading, setReading] = useState<Partial<Record<AiProvider, boolean>>>({});
  const attempted = useRef(new Set<AiProvider>());
  const fetching = useRef(new Set<AiProvider>());
  const [readErrors, setReadErrors] = useState<Partial<Record<AiProvider, string>>>({});

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    element.showPopover?.();
    anchor.setAttribute("aria-expanded", "true");
    anchor.setAttribute("aria-controls", element.id);
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      if (!anchor.isConnected || anchor.closest("[hidden]") || rect.bottom < 0 || rect.top > innerHeight) {
        close.current(); return;
      }
      placePicker(element, anchor);
    };
    place();
    (searchRef.current ?? element.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'))?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    observer?.observe(element);
    observer?.observe(anchor);
    const scroll = (event: Event) => {
      if (event.target === document || event.target instanceof Element && event.target.contains(anchor)) place();
    };
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !element.contains(event.target) && !anchor.contains(event.target)) close.current();
    };
    // A button that goes away with the state it belonged to leaves the focus nowhere; Escape still closes.
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      event.preventDefault(); close.current(); anchor.focus({ preventScroll: true });
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    window.addEventListener("keydown", escape);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
      window.removeEventListener("keydown", escape);
      anchor.setAttribute("aria-expanded", "false");
      anchor.removeAttribute("aria-controls");
      if (element.isConnected) element.hidePopover?.();
    };
  }, [anchor]);

  const read = useCallback(async (target: AiProvider) => {
    if (fetching.current.has(target)) return;
    attempted.current.add(target);
    fetching.current.add(target);
    setReadErrors(old => ({ ...old, [target]: undefined }));
    setReading(old => ({ ...old, [target]: true }));
    try { await refresh(target); }
    catch (error) { setReadErrors(old => ({ ...old, [target]: String(error) })); }
    finally {
      fetching.current.delete(target);
      setReading(old => ({ ...old, [target]: false }));
    }
  }, [refresh]);
  const local = useMemo<AiProviderModel[]>(() => models.map(({ name }) => ({ name, displayName: null })), [models]);
  const listed = (id: AiProvider) => id === "ollama" ? local : cloudModels[id];
  const isConfigured = (id: AiProvider) => id === "ollama" || credentials[id];
  const isBusy = (id: AiProvider) => !!reading[id] || id === "ollama" && connectionState === "checking";
  const problem = (id: AiProvider) => isBusy(id) ? undefined : readErrors[id] || (id === "ollama" ? connectionError : cloudErrors[id]) || undefined;
  const configured = isConfigured(provider), available = listed(provider), busy = isBusy(provider), error = problem(provider);
  // Only the service being looked at is asked for its list.
  useEffect(() => {
    if (provider !== "ollama" && configured && !available.length && !attempted.current.has(provider)) void read(provider);
  }, [provider, configured, available.length, read]);
  useEffect(() => {
    if (document.activeElement === document.body) panel.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
  }, [busy, configured]);
  // The model in use is in view when its list opens, however long the list is.
  useLayoutEffect(() => {
    const list = panel.current?.querySelector<HTMLElement>(".ai-model-picker__list"), current = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (list && current) list.scrollTop = current.offsetTop - list.offsetTop - (list.clientHeight - current.offsetHeight) / 2;
  }, [provider, available]);
  const state = (id: AiProvider) => {
    const text = !isConfigured(id) ? credentialsLoading ? "…" : "未配置" : isBusy(id) ? "读取中" : problem(id) ? "不可用"
      : listed(id).length ? `${listed(id).length} 个` : id === "ollama" ? "" : "已配置";
    return id === "ollama" ? ["本机", text].filter(Boolean).join(" · ") : text;
  };

  const needle = search.trim().toLowerCase();
  const curated = useMemo(() => provider === "ollama"
    ? curatedTextModels(models.filter(writesText).map(({ name }) => ({ name, displayName: null })), provider)
    : curatedTextModels(available, provider), [available, models, provider]);
  const all = useMemo(() => curatedTextModels(available, provider, true), [available, provider]);
  // A search looks through everything the service lists, not only the usual ones.
  const visible = (showAll || needle ? all : curated).filter(({ name, displayName }) =>
    `${name} ${displayName ?? ""} ${modelDisplayName(name)}`.toLowerCase().includes(needle));
  const manual = (drafts[provider] ?? "").trim();
  const canApplyManual = validModelId(manual);
  const choose = (name: string) => {
    if (!validModelId(name)) return;
    onChoose({ provider, model: name }, scope);
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const look = (id: AiProvider) => { setProvider(id); setSearch(""); setShowAll(false); };
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === "Process") return;
    const target = event.target as HTMLElement;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); onClose(); anchor.focus({ preventScroll: true }); return;
    }
    if (target.getAttribute("role") === "tab" && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault(); event.stopPropagation();
      const next = PROVIDERS[(PROVIDERS.indexOf(provider) + (event.key === "ArrowRight" ? 1 : -1) + PROVIDERS.length) % PROVIDERS.length];
      look(next); panel.current?.querySelector<HTMLElement>(`[data-provider="${next}"]`)?.focus(); return;
    }
    const choice = target.closest<HTMLButtonElement>("[data-model-choice]");
    if (target !== searchRef.current && !choice) { if (event.key.startsWith("Arrow")) event.stopPropagation(); return; }
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-model-choice]:not(:disabled)")];
    if (target === searchRef.current && event.key === "Enter") {
      // An empty box has not asked for anything yet.
      event.preventDefault(); if (needle) options[0]?.click(); return;
    }
    if (!options.length || !["ArrowDown", "ArrowUp"].includes(event.key) && !(choice && ["Home", "End"].includes(event.key))) return;
    event.preventDefault(); event.stopPropagation();
    const index = choice ? options.indexOf(choice) : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : event.key === "ArrowUp"
      ? (index <= 0 ? options.length - 1 : index - 1) : (index + 1) % options.length;
    options[next].focus();
  };

  const purpose = AI_JOB_KIND_LABELS[kind], unit = batch ? "这一批" : "这一次", nameOf = (task: AiJobKind) => modelDisplayName(defaults[task].model);
  // Every task that has a model loses it, so each is named with the one it has.
  const replaced = new Map<string, string[]>();
  for (const task of AI_TASKS) if (defaults[task].model) replaced.set(nameOf(task), [...replaced.get(nameOf(task)) ?? [], AI_JOB_KIND_LABELS[task]]);
  const effect = scope === "once" ? ownDefault.model ? `用完${unit}，仍回到默认的 ${nameOf(kind)}。` : `只用${unit}，不设默认。`
    : scope === "task" ? `以后${purpose}都用它，其他任务不变。`
    : `${AI_TASKS.map(task => AI_JOB_KIND_LABELS[task]).join("、")}以后都用它${replaced.size ? `，换掉现在的 ${mixed
      ? [...replaced].map(([name, tasks]) => `${name}（${tasks.join("、")}）`).join("、") : nameOf(kind)}` : ""}。`;
  return <div popover="manual" ref={panel} id="ai-task-model-menu" className="ai-model-picker" data-ai-model-picker
    role="dialog" aria-label={everyTask ? "全部任务的默认模型" : fixedScope ? `${purpose}的默认模型` : `${purpose}用的模型`} onKeyDown={keydown}>
    <div className="ai-model-picker__current">
      <strong>{everyTask ? "全部任务" : purpose}</strong>
      {!inUse ? <span>现在各用各的</span> : inUse.model
        ? <span title={inUse.model}>{chosenOnce ? "本次用" : "现在用"} {modelDisplayName(inUse.model)}</span> : <span>还没选模型</span>}
      {chosenOnce && <button type="button" onClick={() => { onFollowDefault(); anchor.focus({ preventScroll: true }); }}>改回默认</button>}
    </div>
    {!fixedScope && <div className="ai-model-picker__scope" role="radiogroup" aria-label="选了以后用在哪里">
      {([["once", `只${unit}`], ["task", `${purpose}默认`], ["all", "全部任务默认"]] as const).map(([id, label]) =>
        <label key={id}><input type="radio" name="ai-model-scope" checked={scope === id} disabled={id === "once" && !canOnce} onChange={() => setScope(id)} />{label}</label>)}
    </div>}
    <p className="ai-model-picker__effect" role="status">{effect}</p>
    <div className="ai-model-picker__providers" role="tablist" aria-label="服务">
      {PROVIDERS.map(id => <button type="button" role="tab" key={id} data-provider={id} aria-selected={id === provider} title={problem(id)} tabIndex={id === provider ? 0 : -1}
        className={isConfigured(id) && !problem(id) ? undefined : "is-unready"} onClick={() => look(id)}>
        <span>{AI_PROVIDER_LABELS[id]}</span><small>{state(id)}</small></button>)}
    </div>
    {configured && <div className="ai-model-picker__search">
      <input type="search" ref={searchRef} aria-label="搜索模型名称或 ID" placeholder={`搜索 ${AI_PROVIDER_LABELS[provider]} 的模型`} value={search}
        onChange={event => setSearch(event.target.value)} />
      <button type="button" disabled={busy} onClick={() => void read(provider)}>刷新</button>
    </div>}
    <div className="ai-model-picker__list" role={visible.length ? "listbox" : undefined} aria-label={visible.length ? "可用模型" : undefined}>
      {!configured ? <div className="ai-model-picker__empty">
        <p>{credentialsLoading ? "正在读取密钥状态…" : `还没有 ${AI_PROVIDER_LABELS[provider]} 的密钥，保存后这里会列出它的模型。`}</p>
        {!credentialsLoading && <button type="button" className="is-primary" onClick={() => onManage(provider)}>填写密钥…</button>}
      </div> : error && !visible.length ? <div className="ai-model-picker__empty">
        <p role="alert">{error}</p>
        <div><button type="button" onClick={() => void read(provider)}>重试</button>
          <button type="button" onClick={() => onManage(provider)}>{provider === "ollama" ? "检查地址…" : "检查密钥…"}</button></div>
      </div> : visible.map(({ name, displayName }) => {
        const display = displayName || modelDisplayName(name);
        const same = (other: AiModelSelection | null) => other?.provider === provider && other.model === name;
        return <button data-model-choice type="button" role="option" key={name} aria-selected={same(inUse)} disabled={!validModelId(name)} title={name} onClick={() => choose(name)}>
          <span>{display}{display !== name && <small>{name}</small>}</span>
          {!fixedScope && same(ownDefault) && <em>默认</em>}{same(inUse) && <Icon name="check" size={14} />}
        </button>;
      })}
      {configured && !visible.length && !error && <div className="ai-model-picker__empty"><p>{busy ? "正在读取模型列表…" : needle ? "没有匹配的模型" : "这里没有可选的模型"}</p></div>}
    </div>
    {configured && error && visible.length > 0 && <p className="ai-inline-error" role="alert">{error}</p>}
    {configured && !needle && all.length > curated.length && <div className="ai-model-picker__tools">
      <button type="button" aria-pressed={showAll} onClick={() => setShowAll(!showAll)}>{showAll ? `只看常用的 ${curated.length} 个` : `显示全部 ${all.length} 个`}</button>
    </div>}
    {configured && <p>{fixedScope || batch ? "选好后不会马上运行" : "选好后，再点任务名才会运行"}{provider !== "ollama" && `；那时才把正文发给 ${AI_PROVIDER_LABELS[provider]}`}。</p>}
    {configured && <details className="ai-model-picker__manual">
      <summary>手动填写 {AI_PROVIDER_LABELS[provider]} 的模型 ID</summary>
      <form onSubmit={event => { event.preventDefault(); if (canApplyManual) choose(manual); }}>
        <input spellCheck={false} autoComplete="off" aria-label="模型 ID" value={drafts[provider] ?? ""}
          onChange={event => setDrafts(old => ({ ...old, [provider]: event.target.value }))} />
        <button type="submit" disabled={!canApplyManual}>用这个 ID</button>
      </form>
      {manual && !canApplyManual && <p role="alert">模型 ID 最多 160 个字符，且不能含控制字符。</p>}
    </details>}
  </div>;
}
