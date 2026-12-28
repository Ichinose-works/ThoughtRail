import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import metadata from "../../package.json";
import changelog from "../../CHANGELOG.md?raw";
import { SHORTCUT_DEFINITIONS, type ShortcutPreferences } from "../utils/shortcutPreferences";
import { BrandMark } from "./BrandMark";
import { DiagnosticMarkDialog } from "./DiagnosticMarkDialog";
import { DiagnosticsDialog } from "./DiagnosticsDialog";
import { SettingsGroup } from "./SettingsRows";
import { Icon } from "./Icon";

export function AboutSettings({ shortcuts, onBack }: { shortcuts: ShortcutPreferences; onBack: () => void }) {
  const [version, setVersion] = useState(metadata.version);
  const [error, setError] = useState<string | null>(null);
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [marking, setMarking] = useState(false);
  useEffect(() => { let active = true; if ("__TAURI_INTERNALS__" in window) void getVersion().then(value => { if (active) setVersion(value); }).catch(error => { if (active) setError(String(error)); }); return () => { active = false; }; }, []);
  return <section className="settings-other-pane" aria-labelledby="about-title">
    <header className="settings-detail-header"><div><h3 id="about-title">关于 ThoughtRail</h3><span>本地优先的想法库</span></div><button type="button" className="dialog-close" aria-label="返回设置首页" onClick={onBack}><Icon name="chevronLeft" size={16} /></button></header>
    <div className="settings-other-body about-settings">
      <div className="about-identity"><BrandMark /><strong>ThoughtRail</strong><span>版本 {version}</span></div>
      {error && <p role="alert">{error}</p>}
      <p>文档、历史和资源快照保存在当前想法库。AI 请求由当前提供器设置决定。</p>
      <SettingsGroup title="遇到问题">
      <div className="about-diagnostics">
        <p>遇到卡顿或出错时，先按 {shortcuts.markDiagnosticMoment || "“记下刚才的问题”快捷键"} 或点下面的按钮记下时间，再从诊断记录导出给开发者。记录只存在本机，不含正文、输入法内容、密钥或文件路径，导出前可预览全部内容。</p>
        <div><button className="diagnostics-open-button" type="button" onClick={() => setMarking(true)}>记下刚才的问题…</button>
          <button className="diagnostics-open-button" type="button" onClick={() => setDiagnosticsOpen(true)}>查看诊断记录</button></div>
      </div>
      </SettingsGroup>
      {diagnosticsOpen && <DiagnosticsDialog onClose={() => setDiagnosticsOpen(false)} />}
      {marking && <DiagnosticMarkDialog onClose={() => setMarking(false)} />}
      <SettingsGroup title="帮助手册"><ul className="about-help">
        <li>新建空稿可在关闭时自动清理。{shortcuts.retainDocument || "保留当前文档"} 可明确保留。</li>
        <li>按住 {shortcuts.previewGuide || "预览引导键"} 悬停侧栏可临时看一篇，松开返回。多标签窗口双击条目即可固定。</li>
        <li>正文焦点下撤销文字，侧栏焦点下撤销移动、命名或移入回收站。</li>
        <li>右键正文可在侧栏定位此篇。右键普通文件夹可列出可回收空稿，也可批量命名或拟定标题。</li>
        <li>{shortcuts.insertFold || "插入折叠块"} 包住选中行。</li>
        <li>段首写 <code>U**重点** 和 ~~旧稿~~</code>，阅读时隐藏整段的格式记号。段首先写普通文字时用 <code>U: 今天有 **重点**</code>。编辑时只显示光标或选区所在行的记号。遇到空行或标题时，隐藏范围结束。</li>
        <li>拖入文件可引用原件。{shortcuts.pasteTxt || "粘贴为 TXT"} 或 {shortcuts.pasteMarkdown || "粘贴为 Markdown"} 将剪贴板文字存为库内附件。</li>
        <li>Ctrl+F 查找，Ctrl+H 替换。“仅选区”只处理选中的文字。</li>
        <li>启动参数 <code>--folder-path</code> 指定库内路径，配合 <code>--new-document</code> 在其中新建。</li>
      </ul></SettingsGroup>
      <details><summary>当前特殊快捷键</summary><dl className="about-shortcuts">{SHORTCUT_DEFINITIONS.map(item => <div key={item.id}><dt>{item.label}</dt><dd>{shortcuts[item.id] || "未绑定"}</dd></div>)}{shortcuts.linePrefixes?.map(item => <div key={item.id}><dt>行前缀 · {item.name}</dt><dd>{item.shortcut || "未绑定"}</dd></div>)}</dl></details>
      <details><summary>版本迭代</summary><pre className="about-changelog">{changelog}</pre></details>
    </div>
  </section>;
}
