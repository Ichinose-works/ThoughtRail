import { useEffect, useMemo, useRef, useState } from "react";
import {
  DEFAULT_SHORTCUT_PREFERENCES,
  DEFAULT_LINE_PREFIX_PRESETS,
  SHORTCUT_DEFINITIONS,
  getFolderMoveShortcutId,
  shortcutFromKeyboardEvent,
  validateFolderMoveShortcutBindings,
  validateShortcutPreferences,
  type FolderMoveShortcutBinding,
  type FolderMoveShortcutTarget,
  type ShortcutActionId,
  type ShortcutPreferences
} from "../utils/shortcutPreferences";
import { DialogPresentation } from "./DialogPresentation";
import { SettingsGroup } from "./SettingsRows";
import { Icon } from "./Icon";

interface ShortcutSettingsDialogProps {
  preferences: ShortcutPreferences;
  onClose: () => void;
  onSave: (preferences: ShortcutPreferences) => void;
  embedded?: boolean;
  libraryId?: string;
  folderMoveTargets?: readonly FolderMoveShortcutTarget[];
  folderMoveBindings?: readonly FolderMoveShortcutBinding[];
  onSaveFolderMoveBindings?: (bindings: FolderMoveShortcutBinding[]) => void;
  onDirtyChange?: (dirty: boolean) => void;
}

const shortcutLabel = (shortcut: string) => shortcut.replace(/Arrow(Left|Right|Up|Down)/u,
  (_key, direction: string) => ({ Left: "←", Right: "→", Up: "↑", Down: "↓" })[direction]!);

type CapturedShortcut = { kind: "action"; id: ShortcutActionId } | { kind: "folder" | "prefix"; id: string };

export function ShortcutSettingsDialog({
  preferences, onClose, onSave, embedded = false,
  libraryId, folderMoveTargets = [], folderMoveBindings = [], onSaveFolderMoveBindings, onDirtyChange
}: ShortcutSettingsDialogProps) {
  const [draft, setDraft] = useState<ShortcutPreferences>(() => ({ ...preferences }));
  const [folderDraft, setFolderDraft] = useState<FolderMoveShortcutBinding[]>(() =>
    folderMoveBindings.filter(binding => binding.libraryId === libraryId).map(binding => ({ ...binding })));
  const previousPreferences = useRef(preferences);
  const previousFolders = useRef(folderDraft);
  useEffect(() => {
    const old = previousPreferences.current;
    if (old === preferences) return;
    previousPreferences.current = preferences;
    setDraft(current => {
      const next = { ...preferences };
      for (const { id } of SHORTCUT_DEFINITIONS) if (current[id] !== old[id]) next[id] = current[id];
      if (JSON.stringify(current.linePrefixes) !== JSON.stringify(old.linePrefixes)) next.linePrefixes = current.linePrefixes;
      return next;
    });
  }, [preferences]);
  useEffect(() => {
    const updated = folderMoveBindings.filter(item => item.libraryId === libraryId);
    const previous = previousFolders.current;
    if (JSON.stringify(updated) === JSON.stringify(previous)) return;
    previousFolders.current = updated;
    setFolderDraft(current => {
      const merged = new Map(updated.map(item => [getFolderMoveShortcutId(item), item]));
      const old = new Map(previous.map(item => [getFolderMoveShortcutId(item), item.shortcut]));
      for (const item of current) {
        const id = getFolderMoveShortcutId(item);
        if (item.shortcut !== old.get(id)) merged.set(id, item);
        old.delete(id);
      }
      for (const removed of old.keys()) merged.delete(removed);
      return [...merged.values()];
    });
  }, [folderMoveBindings, libraryId]);
  const savedFolders = useMemo(() => folderMoveBindings.filter(item => item.libraryId === libraryId), [folderMoveBindings, libraryId]);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(preferences) ||
    JSON.stringify(folderDraft) !== JSON.stringify(savedFolders), [draft, preferences, folderDraft, savedFolders]);
  const reportDirty = useRef(onDirtyChange);
  reportDirty.current = onDirtyChange;
  useEffect(() => { reportDirty.current?.(dirty); }, [dirty]);
  useEffect(() => () => reportDirty.current?.(false), []);
  const [folderSearch, setFolderSearch] = useState("");
  const [capturing, setCapturing] = useState<CapturedShortcut | null>(null);
  const errors = useMemo(() => validateShortcutPreferences(draft), [draft]);
  const prefixes=draft.linePrefixes??DEFAULT_LINE_PREFIX_PRESETS;
  const folderErrors = useMemo(() => validateFolderMoveShortcutBindings(folderDraft,draft), [folderDraft, draft]);
  const valid = Object.keys(errors).length === 0 && Object.keys(folderErrors).length === 0;
  const folderRows = useMemo(() => {
    const targets = new Map(folderMoveTargets.map(target => [getFolderMoveShortcutId(target), target]));
    const bindings = new Map(folderDraft.map(binding => [getFolderMoveShortcutId(binding), binding]));
    const ids = [...new Set([...bindings.keys(), ...targets.keys()])];
    const query = folderSearch.trim().toLocaleLowerCase();
    return ids.map(id => {
      const target = targets.get(id);
      const binding = bindings.get(id);
      return { id, target, binding, label: target?.label ?? `已失效的文件夹（${binding?.folderId}）` };
    }).filter(row => !query || row.label.toLocaleLowerCase().includes(query) || row.binding?.folderId.includes(query));
  }, [folderMoveTargets, folderDraft, folderSearch]);

  useEffect(() => {
    if (!capturing) return;
    const definition = capturing.kind === "action"
      ? SHORTCUT_DEFINITIONS.find((item) => item.id === capturing.id) : undefined;
    const capture = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") {
        setCapturing(null);
        return;
      }
      const shortcut = shortcutFromKeyboardEvent(event);
      if (!shortcut) return;
      if (!definition?.allowModifierOnly && shortcut === "Alt") return;
      if (capturing.kind === "action") {
        setDraft((current) => ({ ...current, [capturing.id]: shortcut }));
      } else if (capturing.kind === "prefix") {
        setDraft(current=>({...current,linePrefixes:(current.linePrefixes??DEFAULT_LINE_PREFIX_PRESETS)
          .map(prefix=>prefix.id===capturing.id?{...prefix,shortcut}:prefix)}));
      } else if (libraryId) {
        const target = folderMoveTargets.find(item => getFolderMoveShortcutId(item) === capturing.id);
        if (target) setFolderDraft(current => [
          ...current.filter(binding => getFolderMoveShortcutId(binding) !== capturing.id),
          { libraryId, folderId: target.folderId, operation: target.operation, shortcut }
        ]);
      }
      setCapturing(null);
    };
    window.addEventListener("keydown", capture, true);
    return () => window.removeEventListener("keydown", capture, true);
  }, [capturing, libraryId, folderMoveTargets]);

  return (
    <DialogPresentation embedded={embedded} onClose={onClose}>
      <section
        className={`vault-dialog shortcut-dialog${embedded ? " settings-embedded-dialog" : ""}`}
        role={embedded ? "region" : "dialog"}
        aria-modal={embedded ? undefined : "true"}
        aria-labelledby="shortcut-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">修改后需要保存；仅在 ThoughtRail 获得焦点时生效</span>
            <h2 id="shortcut-dialog-title">快捷键</h2>
          </div>
          <button type="button" className="dialog-close" aria-label={embedded ? "返回设置首页" : "关闭快捷键设置"} onClick={onClose}><Icon name={embedded ? "chevronLeft" : "close"} size={18} /></button>
        </header>
        <div className="vault-dialog__body shortcut-dialog__body">
          <p className="shortcut-dialog__intro">点击右侧按键后直接按下新组合。输入法正在组字时不会触发；系统、常用编辑和日文输入法保留键会被阻止。</p>
          {(["导航与窗口", "标题与 AI", "编辑器"] as const).map((group) => (
            <SettingsGroup title={group} key={group}>
              {SHORTCUT_DEFINITIONS.filter((item) => item.group === group).map((definition) => (
                <div className={`shortcut-row${errors[definition.id] ? " is-invalid" : ""}`} key={definition.id}>
                  <div>
                    <strong>{definition.label}</strong>
                    <span>{definition.description}</span>
                    {errors[definition.id] && <small role="alert">{errors[definition.id]}</small>}
                  </div>
                  <button
                    type="button"
                    className={capturing?.kind === "action" && capturing.id === definition.id ? "is-capturing" : ""}
                    aria-label={`修改${definition.label}快捷键`}
                    onClick={() => setCapturing({ kind: "action", id: definition.id })}
                  >
                    {capturing?.kind === "action" && capturing.id === definition.id ? "请按新组合…" : shortcutLabel(draft[definition.id])}
                  </button>
                </div>
              ))}
            </SettingsGroup>
          ))}
          <section className="shortcut-group">
            <h3>行前缀预设</h3>
            <p className="shortcut-dialog__intro">前缀中的 {"{n}"} 表示递增编号；无选区处理当前行，空行跳过。再次执行同一预设可移除。</p>
            {prefixes.map(prefix=><div className="line-prefix-setting" key={prefix.id}>
              <label>名称<input aria-label={`预设名称 ${prefix.name}`} value={prefix.name} maxLength={80} onChange={event=>setDraft(current=>({...current,linePrefixes:prefixes.map(item=>item.id===prefix.id?{...item,name:event.target.value}:item)}))}/></label>
              <label>前缀<input aria-label={`前缀 ${prefix.name}`} value={prefix.template} maxLength={80} onChange={event=>setDraft(current=>({...current,linePrefixes:prefixes.map(item=>item.id===prefix.id?{...item,template:event.target.value}:item)}))}/></label>
              <label>起始编号<input type="number" min={0} max={999999} aria-label={`起始编号 ${prefix.name}`} disabled={!prefix.template.includes("{n}")} value={prefix.start} onChange={event=>setDraft(current=>({...current,linePrefixes:prefixes.map(item=>item.id===prefix.id?{...item,start:Number(event.target.value)}:item)}))}/></label>
              <button type="button" aria-label={`修改${prefix.name}前缀快捷键`} onClick={()=>setCapturing({kind:"prefix",id:prefix.id})}>{capturing?.kind==="prefix"&&capturing.id===prefix.id?"请按新组合…":prefix.shortcut||"绑定快捷键"}</button>
              <button type="button" aria-label={`删除预设 ${prefix.name}`} onClick={()=>setDraft(current=>({...current,linePrefixes:prefixes.filter(item=>item.id!==prefix.id)}))}>删除</button>
              {errors[`prefix:${prefix.id}`]&&<small role="alert">{errors[`prefix:${prefix.id}`]}</small>}
            </div>)}
            {errors.linePrefixes&&<p role="alert">{errors.linePrefixes}</p>}
            <button type="button" disabled={prefixes.length>=32} onClick={()=>setDraft(current=>({...current,linePrefixes:[...prefixes,{id:crypto.randomUUID(),name:"新预设",template:"- ",start:1,shortcut:""}]}))}>新增前缀预设</button>
          </section>
          {libraryId && onSaveFolderMoveBindings && (
            <section className="shortcut-group">
              <h3>移动到文件夹 · 当前想法库</h3>
              <p className="shortcut-dialog__intro">正文焦点移动当前文档；侧栏焦点移动当前选集。普通文件夹调整文档位置，总集只调整总集归属。文件夹改名后快捷键继续有效。</p>
              <label className="shortcut-folder-search">
                <span>搜索移动目标</span>
                <input type="search" aria-label="搜索移动目标" value={folderSearch}
                  onChange={event => setFolderSearch(event.target.value)} placeholder="输入文件夹名称或路径" />
              </label>
              {folderRows.length === 0 && <p className="shortcut-dialog__intro">没有匹配的移动目标。</p>}
              {folderRows.map(({ id, target, binding, label }) => (
                <div className={`shortcut-row${folderErrors[id] ? " is-invalid" : ""}`} key={id}>
                  <div>
                    <strong>{label}</strong>
                    <span>{(target?.operation ?? binding?.operation) === "aggregate" ? "调整总集归属" : "移动普通文件夹"}</span>
                    {!target && <small role="status">目标已不存在，此快捷键不会移动文档。请解除绑定后选择现有目标。</small>}
                    {folderErrors[id] && <small role="alert">{folderErrors[id]}</small>}
                    {binding && <button type="button" className="secondary-dialog-action shortcut-folder-unbind"
                      aria-label={`解除${label}快捷键`}
                      onClick={() => {
                        setFolderDraft(current => current.filter(item => getFolderMoveShortcutId(item) !== id));
                        if (capturing?.kind === "folder" && capturing.id === id) setCapturing(null);
                      }}>解除绑定</button>}
                  </div>
                  <button type="button" disabled={!target}
                    className={capturing?.kind === "folder" && capturing.id === id ? "is-capturing" : ""}
                    aria-label={`修改${label}移动快捷键`}
                    onClick={() => setCapturing({ kind: "folder", id })}>
                    {capturing?.kind === "folder" && capturing.id === id ? "请按新组合…" : binding?.shortcut ?? "未设置"}
                  </button>
                </div>
              ))}
            </section>
          )}
        </div>
        <footer className="vault-dialog__footer shortcut-dialog__actions">
          <button type="button" className="secondary-dialog-action" onClick={() => { setDraft({ ...DEFAULT_SHORTCUT_PREFERENCES }); setFolderDraft([]); setCapturing(null); }}>恢复默认</button>
          <span role="status">{dirty && "有未保存的更改"}</span>
          <button type="button" className="secondary-dialog-action" onClick={onClose}>取消</button>
          <button type="button" className="primary-dialog-action" disabled={!valid || !dirty || capturing !== null} onClick={() => {
            onSaveFolderMoveBindings?.(folderDraft);
            onSave(draft);
          }}>保存</button>
        </footer>
      </section>
    </DialogPresentation>
  );
}
