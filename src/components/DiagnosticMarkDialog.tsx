import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { annotateDiagnosticMoment, markDiagnosticMoment } from "../services/diagnostics";
import { localTime } from "../utils/diagnosticReport";
import { Icon } from "./Icon";

/** "Something just went wrong": the moment is recorded on opening, the sentence is optional. */
export function DiagnosticMarkDialog({ onClose, onMarked }: { onClose: () => void; onMarked?: () => void }) {
  const [marked, setMarked] = useState<{ id: string; at: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const started = useRef(false);
  const notified = useRef(onMarked);
  notified.current = onMarked;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    input.current?.focus();
    // Strict Mode runs this twice on one instance; the moment is taken once.
    if (!started.current) {
      started.current = true;
      const at = Date.now();
      void markDiagnosticMoment()
        .then(id => { setMarked({ id, at }); notified.current?.(); })
        .catch(reason => setError(String(reason)));
    }
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, []);
  async function save() {
    if (!marked || saving) return;
    if (!note.trim()) { onClose(); return; }
    setSaving(true); setError(null);
    try { await annotateDiagnosticMoment(marked.id, note); notified.current?.(); onClose(); }
    catch (reason) { setError(String(reason)); setSaving(false); }
  }
  return createPortal(<div className="dialog-backdrop" onMouseDown={event => { if (event.target === event.currentTarget && !saving) onClose(); }}>
    <section className="vault-dialog diagnostic-mark-dialog" role="dialog" aria-modal="true" aria-labelledby="diagnostic-mark-title"
      onKeyDown={event => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape" && !saving) { event.preventDefault(); onClose(); }
      }}>
      <header className="vault-dialog__header"><h2 id="diagnostic-mark-title">记下刚才的问题</h2>
        <button type="button" className="dialog-close" aria-label="关闭" disabled={saving} onClick={onClose}><Icon name="close" size={18} /></button></header>
      <div className="diagnostic-mark-dialog__body">
        {error
          ? <p role="alert">{marked ? `说明没有保存：${error}` : `没能记下：${error}`}</p>
          : <p role="status">{marked ? `已记下 ${localTime(marked.at).slice(11)}，前后 2 分钟的记录会一并保存。` : "正在记下…"}</p>}
        <label>补一句发生了什么（可不填，会原样出现在导出里）
          <input ref={input} maxLength={300} value={note} placeholder="例如：切换到大库时窗口卡住了"
            onChange={event => setNote(event.target.value)}
            onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); void save(); } }} />
        </label>
        <p><small>导出入口在「设置 › 关于 › 查看诊断记录」。</small></p>
      </div>
      <div className="backup-dialog__actions diagnostic-mark-dialog__actions">
        <button type="button" disabled={saving} onClick={onClose}>关闭</button>
        <button type="button" disabled={!marked || saving} onClick={() => void save()}>{saving ? "正在保存…" : note.trim() ? "保存说明" : "完成"}</button>
      </div>
    </section>
  </div>, document.body);
}
