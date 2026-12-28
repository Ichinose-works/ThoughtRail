import { useEffect, useState } from "react";
import { useAppIcon } from "../hooks/useAppIcon";
import { decodeAppIcon, previewShortcutIcons, saveAppIcon, syncShortcutIcons, type ShortcutIconPreview } from "../services/appIcon";
import { BrandMark } from "./BrandMark";

export function AppIconSettings() {
  const current = useAppIcon();
  const [draft, setDraft] = useState<Awaited<ReturnType<typeof decodeAppIcon>> | null>(null);
  useEffect(() => () => { if (draft) URL.revokeObjectURL(draft.preview); }, [draft]);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [notice, setNotice] = useState<string | null>(null);
  const [shortcuts, setShortcuts] = useState<ShortcutIconPreview | null>(null);
  const action = async (operation: () => Promise<void>) => { if (busy) return; setBusy(true); setError(null); setNotice(null); try { await operation(); } catch (error) { setError(String(error)); } finally { setBusy(false); } };
  return <section className="app-icon-settings" aria-labelledby="app-icon-title">
    <strong id="app-icon-title">应用图标</strong>
    <div className="app-icon-settings__row">
      <div className="app-icon-preview">{draft ? <img src={draft.preview} alt="新图标预览" /> : current.preview ? <img src={current.preview} alt="当前应用图标" /> : <BrandMark />}</div>
      <label>选择本机 PNG / JPG<input aria-label="选择应用图标" type="file" accept="image/png,image/jpeg" disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = ""; if (file) void action(async () => { setDraft(await decodeAppIcon(file)); setShortcuts(null); });
      }} /></label>
      <button type="button" disabled={busy || !draft} onClick={() => void action(async () => { await saveAppIcon(draft!.rgba); setDraft(null); setShortcuts(null); setNotice("应用图标已保存"); })}>应用图标</button>
      <button type="button" disabled={busy} onClick={() => void action(async () => { await saveAppIcon(null); setDraft(null); setShortcuts(null); setNotice("已恢复默认图标"); })}>恢复默认图标</button>
    </div>
    <small>等比适配并保留透明背景。保存在应用配置目录，升级后保留，不依赖原图片。</small>
    <button type="button" disabled={busy} onClick={() => void action(async () => { const result = await previewShortcutIcons(); setShortcuts(result); if (!result.paths.length) setNotice("未找到属于当前安装的桌面或开始菜单快捷方式"); })}>检查桌面／开始菜单快捷方式…</button>
    {shortcuts && <div className="app-icon-shortcuts">
      {shortcuts.warnings.map((message, i) => <p key={i} role="alert">{message}</p>)}
      {shortcuts.paths.length > 0 && <><p>将仅更新以下 {shortcuts.paths.length} 个快捷方式的图标，保留目标路径和启动参数。</p><ul>{shortcuts.paths.map(path => <li key={path}>{path}</li>)}</ul>
        <button type="button" disabled={busy} onClick={() => void action(async () => { const result = await syncShortcutIcons(shortcuts.token); setShortcuts(null); setNotice(`已更新 ${result.updated} 个快捷方式`); if (result.failures.length) setError(result.failures.join("；")); })}>确认同步图标</button>
        <button type="button" disabled={busy} onClick={() => setShortcuts(null)}>取消</button></>}
    </div>}
    <small>Windows 可能缓存快捷方式图标；已固定的任务栏图标不保证立即更新。共享快捷方式可能需要写入权限。</small>
    {(error || current.error) && <p role="alert">{error ?? current.error}</p>}{notice && <p role="status">{notice}</p>}
  </section>;
}
