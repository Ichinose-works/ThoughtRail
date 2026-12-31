import { useMemo, useState } from "react";
import {
  applySettingsPlan, chooseSettingsFile, notifyImportedLibrarySettings, previewLocalSettings, saveSettingsFile
} from "../services/librarySettingsTransfer";
import {
  buildSettingsPlan, DEFAULT_SECTIONS, exportSettingsFile, matchFolders, readSettingsFile, SECTION_IDS, SECTION_NAMES,
  type PortableSections, type SectionId, type SettingsPlan
} from "../utils/librarySettingsTransfer";
import type { FolderMoveShortcutTarget } from "../utils/shortcutPreferences";
import "./librarySettingsTransfer.css";
import { shownFolderPath } from "../utils/documentCreation";

interface Props { libraryId: string; targets: FolderMoveShortcutTarget[]; onLibraryChange: () => Promise<void> }
type Preview = Awaited<ReturnType<typeof previewLocalSettings>> & { sections: PortableSections };

export function LibrarySettingsTransfer({ libraryId, targets, onLibraryChange }: Props) {
  const [mode, setMode] = useState<"closed" | "export" | "import">("closed");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<SectionId[]>(DEFAULT_SECTIONS);
  const [mapped, setMapped] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const folderOptions = useMemo(() => {
    function options(operation: "library" | "aggregate") {
      const choices = targets.filter(target => target.operation === operation && target.path);
      const counts = new Map<string, number>();
      for (const target of choices) counts.set(target.label, (counts.get(target.label) ?? 0) + 1);
      return choices.map(target => <option key={target.folderId} value={target.folderId}>
        {target.label}{counts.get(target.label)! > 1 ? " · " + target.folderId.slice(-8) : ""}
      </option>);
    }
    return { library: options("library"), aggregate: options("aggregate") };
  }, [targets]);
  const ids = mode === "import" && preview ? SECTION_IDS.filter(id => preview.sections[id] !== undefined) : SECTION_IDS;
  let plan: SettingsPlan | null = null;
  let previewError = "";
  if (mode === "import" && preview) {
    try { plan = buildSettingsPlan(preview.library, preview.sections, selected, libraryId, targets, mapped, preview.reader); }
    catch (reason) { previewError = String(reason); }
  }
  function reset() {
    setMode("closed");
    setPreview(null);
    setError("");
    setNotice("");
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try { await action(); } catch (reason) { setError(String(reason).replace(/^Error: /, "")); }
    finally { setBusy(false); }
  }
  async function openImport() {
    const text = await chooseSettingsFile();
    if (text === null) return;
    const sections = readSettingsFile(text);
    const values = await previewLocalSettings(libraryId);
    setPreview({ ...values, sections });
    setSelected(DEFAULT_SECTIONS.filter(id => sections[id] !== undefined));
    setMapped(matchFolders(sections.folderMoves ?? [], targets));
    setMode("import");
  }
  async function refresh() {
    if (!preview) return;
    const values = await previewLocalSettings(libraryId);
    setPreview({ ...values, sections: preview.sections });
    setMapped(previous => previous.map((id, i) => targets.some(t => t.folderId === id && t.operation === preview.sections.folderMoves?.[i]?.operation) ? id : ""));
    setNotice("已按当前库更新预览。");
  }
  async function save() {
    const values = await previewLocalSettings(libraryId);
    const text = exportSettingsFile(values.library, libraryId, targets, selected, values.reader);
    if (await saveSettingsFile(libraryId, text)) { reset(); setNotice("已导出所选库设置。"); }
  }
  async function apply() {
    if (!plan || plan.errors.length || !plan.differences.length) return;
    const count = plan.differences.length;
    await applySettingsPlan(libraryId, plan);
    reset();
    setNotice("已应用 " + count + " 项设置。");
    if (plan.change) {
      const results = await Promise.allSettled([notifyImportedLibrarySettings(libraryId), onLibraryChange()]);
      if (results.some(result => result.status === "rejected")) setNotice("已应用设置，部分窗口将在下次读取时更新。");
    }
  }
  return <section className="settings-inline-section library-settings-transfer" aria-labelledby="library-settings-transfer-title">
    <div><strong id="library-settings-transfer-title" title="在想法库之间复制排序、快照上限和文件夹快捷键">搬移库设置</strong></div>
    {mode === "closed" ? <div className="library-settings-transfer__actions">
      <button type="button" disabled={busy} onClick={() => { reset(); setSelected(DEFAULT_SECTIONS); setMode("export"); }}>导出…</button>
      <button type="button" disabled={busy} onClick={() => void run(openImport)}>导入…</button>
    </div> : <>
      <fieldset disabled={busy}>
        <legend>{mode === "import" ? "选择要导入的设置" : "选择要导出的设置"}</legend>
        {ids.map(id => <label key={id}><input type="checkbox" checked={selected.includes(id)} onChange={event => {
          const checked = event.currentTarget.checked;
          setSelected(previous => checked ? [...previous, id] : previous.filter(item => item !== id));
          setError(""); setNotice("");
        }} />{SECTION_NAMES[id]}</label>)}
      </fieldset>
      {selected.some(id => ["theme", "shortcuts", "models"].includes(id)) && <small>通用偏好由本机各库共享。</small>}
      {mode === "import" && preview && <>
        {selected.includes("folderMoves") && !!preview.sections.folderMoves?.length && <fieldset disabled={busy}>
          <legend>匹配到当前库的文件夹</legend>
          {preview.sections.folderMoves.map((move, index) => {
            const source = (move.operation === "library" ? "想法库" : "总集归属") + " / " + (move.path ? shownFolderPath(move.path) : "源文件夹已不可用");
            return <label className="library-settings-transfer__folder" key={index}>
              <span>{move.shortcut} · {source}</span>
              <select value={mapped[index] ?? ""} aria-label={"目标文件夹 " + move.shortcut} onChange={event => {
                const value = event.currentTarget.value;
                setMapped(previous => previous.map((old, i) => i === index ? value : old));
                setError("");
              }}>
                <option value="">跳过此项</option>
                {folderOptions[move.operation]}
              </select>
            </label>;
          })}
        </fieldset>}
        {plan && <div className="library-settings-transfer__preview" aria-live="polite">
          <strong>{!selected.length ? "勾选要导入的类别" : plan.differences.length ? "将更改 " + plan.differences.length + " 项设置" : "所选设置没有变化"}</strong>
          {!!plan.differences.length && <ul>{plan.differences.map((item, index) => <li key={index}>
            <span>{item.label}</span><span>{item.before} → {item.after}</span>
          </li>)}</ul>}
          {!!plan.errors.length && <ul role="alert">{plan.errors.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
        </div>}
      </>}
      <div className="library-settings-transfer__actions">
        {mode === "export" ? <button type="button" disabled={busy || !selected.length} onClick={() => void run(save)}>选择位置并导出</button> : <>
          <button type="button" disabled={busy || !plan?.differences.length || !!plan.errors.length || !!previewError} onClick={() => void run(apply)}>应用所选设置</button>
          <button type="button" disabled={busy} onClick={() => void run(refresh)}>重新预览</button>
        </>}
        <button type="button" disabled={busy} onClick={reset}>取消</button>
      </div>
    </>}
    {(error || previewError) && <small role="alert" className="is-error">{error || previewError}</small>}
    {busy ? <small role="status">正在处理库设置…</small> : notice && <small role="status">{notice}</small>}
  </section>;
}
