import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type {
  AiConnectionState, AiJobKind, AiModelSelection, AiProvider, AiProviderModel,
  CloudAiProvider, OllamaModel
} from "../types";
import { AI_JOB_KIND_LABELS } from "../utils/aiQueue";
import { curatedTextModels, modelDisplayName, supportsTextModelFilter } from "../utils/aiModelCatalog";
import { maxSubmenuWidth, placeViewportAwareSubmenu } from "../utils/floatingMenu";
import "./AiModelPicker.css";
import { Icon } from "./Icon";

const PROVIDERS: Record<AiProvider, string> = {
  ollama: "Ollama", openai: "OpenAI", gemini: "Google Gemini", claude: "Anthropic Claude"
};

export interface TaskModelMenu {
  getSelection: (kind: AiJobKind) => AiModelSelection;
  hasChoice: (kind: AiJobKind) => boolean;
  /** `everyTask` chooses the default for all tasks at once. */
  open: (kind: AiJobKind, anchor?: HTMLElement, everyTask?: boolean) => void;
}

export function TaskModelButton({ kind, menu, menuItem = false, disabled = false }: {
  kind: AiJobKind; menu: TaskModelMenu; menuItem?: boolean; disabled?: boolean;
}) {
  const { provider, model } = menu.getSelection(kind);
  const scope = menu.hasChoice(kind) ? "本次" : "默认";
  const label = `${scope} · ${PROVIDERS[provider]} / ${model || "尚未选择"}`;
  return <button type="button" className="task-model-button" role={menuItem ? "menuitem" : undefined}
    disabled={disabled} aria-haspopup="menu" aria-expanded="false" aria-label={`选择${AI_JOB_KIND_LABELS[kind]}模型，${label}`}
    title={label} onClick={event => menu.open(kind, event.currentTarget)}
    onKeyDown={event => {
      if (event.key === "ArrowRight" || event.key === "ArrowDown" && !menuItem) {
        event.preventDefault(); event.stopPropagation(); menu.open(kind, event.currentTarget);
      }
    }}>
    <span>{model ? modelDisplayName(model) : "选择模型"}</span><Icon name="chevronDown" size={12} />
  </button>;
}

interface AiModelPickerProps {
  anchor: HTMLElement;
  editingDefault: boolean;
  kind: AiJobKind;
  selection: AiModelSelection;
  defaultSelection: AiModelSelection;
  models: OllamaModel[];
  cloudModels: Record<CloudAiProvider, AiProviderModel[]>;
  credentials: Record<CloudAiProvider, boolean>;
  credentialsLoading: boolean;
  connectionState: AiConnectionState;
  connectionError: string | null;
  cloudErrors: Partial<Record<CloudAiProvider, string>>;
  refresh: (provider: AiProvider) => Promise<unknown>;
  onUse?: (selection: AiModelSelection) => void;
  onFollowDefault?: () => void;
  onDefault: (selection: AiModelSelection) => void;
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

export function AiModelPicker({
  anchor, editingDefault, kind, selection, defaultSelection, models, cloudModels, credentials, credentialsLoading,
  connectionState, connectionError, cloudErrors, refresh, onUse, onFollowDefault, onDefault,
  onManage, onClose
}: AiModelPickerProps) {
  const panel = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [provider, setProvider] = useState(selection.provider);
  const [drafts, setDrafts] = useState<Partial<Record<AiProvider, string>>>({
    [defaultSelection.provider]: defaultSelection.model, [selection.provider]: selection.model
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
    searchRef.current?.focus({ preventScroll: true });
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(place);
    observer?.observe(element);
    observer?.observe(anchor);
    const scroll = (event: Event) => {
      if (event.target === document || event.target instanceof Element && event.target.contains(anchor)) place();
    };
    const outside = (event: PointerEvent | FocusEvent) => {
      if (event.target instanceof Node && !element.contains(event.target) && !anchor.contains(event.target)) close.current();
    };
    window.addEventListener("resize", place);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("focusin", outside, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("focusin", outside, true);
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
  const configured = provider === "ollama" || credentials[provider];
  const available = useMemo<AiProviderModel[]>(() => provider === "ollama"
    ? models.map(({ name }) => ({ name, displayName: null })) : cloudModels[provider], [provider, models, cloudModels]);
  useEffect(() => {
    if (provider !== "ollama" && configured && !available.length && !attempted.current.has(provider)) void read(provider);
  }, [provider, configured, available.length, read]);
  const busy = reading[provider] || (provider === "ollama" && connectionState === "checking");
  const error = readErrors[provider] || (provider === "ollama" ? connectionError : cloudErrors[provider]);
  const needle = search.trim().toLowerCase();
  const choices = useMemo(() => curatedTextModels(available, provider, showAll), [available, provider, showAll]);
  const visible = choices.filter(({ name, displayName }) =>
    `${name} ${displayName ?? ""} ${modelDisplayName(name)}`.toLowerCase().includes(needle));
  const manual = (drafts[provider] ?? "").trim();
  const canApplyManual = validModelId(manual);
  const applySelection = editingDefault ? onDefault : onUse;
  const choose = (name: string, makeDefault = false) => {
    const apply = makeDefault ? onDefault : applySelection;
    if (!validModelId(name) || !apply) return;
    apply({ provider, model: name });
    if (anchor.isConnected) anchor.focus({ preventScroll: true });
  };
  const keydown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229 || event.key === "Process") return;
    const target = event.target as HTMLElement;
    const choice = target.closest<HTMLButtonElement>("[data-model-choice]");
    if (event.key === "Escape" || event.key === "ArrowLeft" && choice) {
      event.preventDefault(); event.stopPropagation(); onClose(); anchor.focus({ preventScroll: true }); return;
    }
    if (target !== searchRef.current && !choice) return;
    const options = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[data-model-choice]:not(:disabled)")];
    if (!options.length) return;
    if (target === searchRef.current && event.key === "Enter") {
      event.preventDefault(); options[0].click(); return;
    }
    if (!["ArrowDown", "ArrowUp"].includes(event.key) && !(choice && ["Home", "End"].includes(event.key))) return;
    event.preventDefault(); event.stopPropagation();
    const index = choice ? options.indexOf(choice) : -1;
    const next = event.key === "Home" ? 0 : event.key === "End" ? options.length - 1 : event.key === "ArrowUp"
      ? (index <= 0 ? options.length - 1 : index - 1) : (index + 1) % options.length;
    options[next].focus();
  };
  const purpose = AI_JOB_KIND_LABELS[kind];
  return <div popover="manual" ref={panel} id="ai-task-model-menu" className="ai-model-picker" data-ai-model-picker
    role="menu" aria-label={`${purpose}模型`} onKeyDown={keydown}>
    <div className="ai-model-picker__provider">
      <label>接口 <select value={provider} onChange={event => {
        setProvider(event.target.value as AiProvider); setSearch(""); setShowAll(false);
      }}>
        {(Object.keys(PROVIDERS) as AiProvider[]).map(id =>
          <option key={id} value={id}>{PROVIDERS[id]}{id !== "ollama" && !credentialsLoading && !credentials[id] ? "（未配置）" : ""}</option>)}
      </select></label>
      <button type="button" disabled={!configured || busy} onClick={() => void read(provider)}>刷新列表</button>
    </div>
    <div className="ai-model-picker__current"><small>{onFollowDefault ? "本次" : "当前"} · {PROVIDERS[selection.provider]}</small>
      <span title={selection.model}>{selection.model || "尚未选择"}</span>
      {onFollowDefault && <button type="button" onClick={() => { onFollowDefault(); anchor.focus({preventScroll:true}); }}>本次跟随默认</button>}
    </div>
    {provider !== "ollama" && !configured && <p role="status">{credentialsLoading ? "正在读取凭据状态…" : "请在管理接口中配置 API 密钥。"}</p>}
    {busy && <p role="status">正在读取模型列表…</p>}
    {error && <p className="ai-inline-error" role="alert">{error}。可手动填写模型 ID。</p>}
    <input type="search" ref={searchRef} aria-label="搜索模型名称或 ID" placeholder="搜索模型" value={search}
      onChange={event => setSearch(event.target.value)} />
    <div className="ai-model-picker__list" role="group" aria-label="可用模型">
      {visible.map(({ name, displayName }) => {
        const display = displayName || modelDisplayName(name);
        const selected = selection.provider === provider && name === selection.model;
        return <div key={name} className="ai-model-picker__row">
          <button data-model-choice type="button" role="menuitemradio" aria-checked={selected}
            disabled={!applySelection || !validModelId(name)} title={name} onClick={() => choose(name)}>
            <span>{display}{display !== name && <small>{name}</small>}</span>{selected && <Icon name="check" size={14} />}
          </button>
          {!editingDefault && <button className="ai-model-picker__set-default" type="button" disabled={!validModelId(name)}
            aria-label={`设 ${name} 为${purpose}默认`} onClick={() => choose(name, true)}>设默认</button>}
        </div>;
      })}
      {!visible.length && !busy && <p>{needle ? "没有匹配的模型" : "暂无候选，可手动填写模型 ID"}</p>}
    </div>
    <div className="ai-model-picker__tools">
      {supportsTextModelFilter(provider) && <button type="button" aria-pressed={showAll}
        onClick={() => setShowAll(!showAll)}>{showAll ? "仅显示主流" : "显示全部"}</button>}
      <button type="button" onClick={() => onManage(provider)}>管理接口</button>
    </div>
    <details className="ai-model-picker__manual">
      <summary>手动填写模型 ID</summary>
      <form onSubmit={event => { event.preventDefault(); if (canApplyManual) choose(manual); }}>
        <input spellCheck={false} autoComplete="off" aria-label="模型 ID" value={drafts[provider] ?? ""}
          onChange={event => setDrafts(old => ({ ...old, [provider]: event.target.value }))} />
        {manual && !canApplyManual && <p role="alert">模型 ID 最多 160 个字符，且不能含控制字符。</p>}
        <div className="ai-model-picker__tools">
          {!editingDefault && <button type="button" disabled={!canApplyManual} onClick={() => choose(manual, true)}>设为{purpose}默认</button>}
          {applySelection && <button type="submit" disabled={!canApplyManual}>{editingDefault ? `设为${purpose}默认` : "仅用于本次任务"}</button>}
        </div>
      </form>
    </details>
  </div>;
}
