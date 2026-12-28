import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  localDate, openDiagnosticsDirectory, prepareDiagnosticReport, readDiagnosticEvent, readDiagnostics, saveDiagnosticReport,
  setDiagnosticDetailMode, type DiagnosticEvent, type DiagnosticIncident, type DiagnosticIndex
} from "../services/diagnostics";
import { distributionText, formatDuration, incidentHeadline, localTime, reportDetails, reportFileName, reportSummary } from "../utils/diagnosticReport";
import { DiagnosticMarkDialog } from "./DiagnosticMarkDialog";
import { Icon } from "./Icon";

const kinds: Record<string, string> = { failure: "失败", crash: "崩溃", slow: "请求耗时", responsiveness: "界面停顿", unsampled: "未采样／恢复间隔", marker: "记下的时刻" };
// Same local-time form as the export, whatever locale the WebView reports.
const time = localTime;
interface Preview { count: number; summary: string; details: string }

function IncidentRows({ incidents, checked, busy, onCheck, onDetail }: {
  incidents: DiagnosticIncident[]; checked: Set<string>; busy: boolean;
  onCheck: (id: string, on: boolean) => void; onDetail: (incident: DiagnosticIncident) => void;
}) {
  return <tbody>{incidents.map(incident => {
    const span = incident.lastMs - incident.firstMs;
    return <tr key={incident.id}>
      <td><input type="checkbox" aria-label={`选择 ${time(incident.firstMs)} 的记录`} checked={checked.has(incident.id)} disabled={busy}
        onChange={event => onCheck(incident.id, event.target.checked)} /></td>
      <td>{time(incident.firstMs)}{span >= 1000 && <small>持续 {formatDuration(span)}</small>}</td>
      <td>{incidentHeadline(incident)}{incident.notes.map((note, i) => <small key={i}>“{note}”</small>)}{incident.operations.length > 0 && <small>{incident.operations.join(" · ")}</small>}</td>
      <td>{incident.appVersion}{incident.build === "development" && <small>开发版</small>}</td>
      <td><button type="button" disabled={busy} onClick={() => onDetail(incident)}>详情</button></td>
    </tr>;
  })}</tbody>;
}

export function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const [index, setIndex] = useState<DiagnosticIndex | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [events, setEvents] = useState<DiagnosticEvent[]>([]);
  const [selected, setSelected] = useState<DiagnosticEvent | null>(null);
  const [detail, setDetail] = useState<unknown>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [showLight, setShowLight] = useState(false);
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [marking, setMarking] = useState(false);
  const [busy, setBusy] = useState(false); const [result, setResult] = useState<string | null>(null);
  const panel = useRef<HTMLElement>(null); const active = useRef(true); const detailSequence = useRef(0); const busyRef = useRef(false);
  const detailHeading = useRef<HTMLHeadingElement>(null); const previewHeading = useRef<HTMLHeadingElement>(null); const opener = useRef<HTMLElement | null>(null);
  async function refresh() { try { const value = await readDiagnostics(); if (active.current) { setIndex(value); setError(null); } } catch (e) { if (active.current) setError(String(e)); } }
  useEffect(() => { active.current = true; const previous = document.activeElement as HTMLElement | null; panel.current?.focus(); void refresh(); return () => { active.current = false; detailSequence.current++; previous?.focus(); }; }, []);
  useEffect(() => { if (!busy && !marking && !panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true }); }, [busy, marking]);
  useEffect(() => {
    if (selected) detailHeading.current?.focus({ preventScroll: true });
    else if (preview) previewHeading.current?.focus({ preventScroll: true });
    else if (opener.current?.isConnected && panel.current?.contains(opener.current) && !opener.current.matches(":disabled")) opener.current.focus({ preventScroll: true });
    else panel.current?.focus({ preventScroll: true });
  }, [selected, preview]);
  const problems = index?.incidents ?? [];
  const light = index?.lightIncidents ?? [];
  const shown = showLight ? [...problems, ...light] : problems;
  const chosen = shown.filter(incident => checked.has(incident.id));
  const byId = new Map(index?.events.map(event => [event.id, event]) ?? []);
  const leaving = !!selected || !!preview;

  async function showDetail(event: DiagnosticEvent) {
    const sequence = ++detailSequence.current;
    if (!selected) opener.current = document.activeElement as HTMLElement | null;
    setSelected(event); setDetail(null); setDetailError(null); setDetailLoading(true);
    try { const value = await readDiagnosticEvent(event.id); if (active.current && sequence === detailSequence.current) setDetail(value); }
    catch (e) { if (active.current && sequence === detailSequence.current) setDetailError(String(e)); }
    finally { if (active.current && sequence === detailSequence.current) setDetailLoading(false); }
  }
  function showIncident(incident: DiagnosticIncident) {
    const list = incident.eventIds.map(id => byId.get(id)).filter((event): event is DiagnosticEvent => !!event);
    if (!list.length) { setError("这次记录的详情已淘汰，请刷新列表"); return; }
    setEvents(list); void showDetail(list[0]);
  }
  function closeDetail() { detailSequence.current++; setSelected(null); setDetail(null); setDetailLoading(false); setDetailError(null); }
  function closePreview() { setPreview(null); setResult(null); }
  async function run(action: () => Promise<unknown>) { if (busyRef.current) return; busyRef.current = true; setBusy(true); setError(null); setResult(null); try { await action(); } catch (e) { if (active.current) setError(String(e)); } finally { busyRef.current = false; if (active.current) setBusy(false); } }
  function exportReport(input: { incidentIds?: string[]; fromMs?: number; toMs?: number; includeLight?: boolean }) {
    // Taken before the button is disabled while the report is prepared, so leaving the preview returns to it.
    const origin = document.activeElement as HTMLElement | null;
    void run(async () => {
      const report = await prepareDiagnosticReport(input);
      if (!active.current) return;
      opener.current = origin;
      setPreview({ count: report.incidents.length, summary: reportSummary(report, reportFileName(localDate())), details: reportDetails(report) });
    });
  }
  const selectedIndex = events.findIndex(event => event.id === selected?.id);
  const detailedUntil = index?.detailedUntilMs ?? null;
  const rangeInvalid = !from || !to || from > to;

  const dialog = createPortal(<div className="dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget && !busy) { if (selected) closeDetail(); else if (preview) closePreview(); else onClose(); } }}><section className="vault-dialog diagnostics-dialog" role="dialog" aria-modal="true" aria-labelledby="diagnostics-title" tabIndex={-1} ref={panel} onKeyDown={e => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); if (selected) closeDetail(); else if (preview) closePreview(); else if (!busy) onClose(); }
    if (e.key === "Tab") { const controls = [...panel.current!.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select, summary, [tabindex="0"]')].filter(control => !control.closest('[hidden], details:not([open]) > :not(summary)')); const i = controls.indexOf(document.activeElement as HTMLElement); if (e.shiftKey && i <= 0 || !e.shiftKey && i === controls.length - 1) { e.preventDefault(); controls[e.shiftKey ? controls.length - 1 : 0]?.focus(); } }
  }}>
    <header className="vault-dialog__header"><h2 id="diagnostics-title">本地诊断记录</h2><button aria-label="关闭诊断记录" className="dialog-close" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button></header>
    <p hidden={leaving}>列出失败、崩溃、1 秒以上的界面停顿和 2 秒以上的请求，10 秒内相邻的合成一次。只存在本机，不自动上传；导出前可预览全部内容。</p>
    <div className="backup-dialog__actions diagnostics-actions" hidden={leaving}>
      <button type="button" disabled={busy} onClick={() => { opener.current = document.activeElement as HTMLElement | null; setMarking(true); }}>记下刚才的问题…</button>
      <button type="button" disabled={busy} onClick={() => void run(refresh)}>刷新</button>
      <button type="button" disabled={busy} onClick={() => void run(openDiagnosticsDirectory)}>打开日志文件夹</button>
      <label className="diagnostics-toggle"><input type="checkbox" checked={!!detailedUntil} disabled={busy || !index}
        onChange={event => { const on = event.target.checked; void run(async () => { const until = await setDiagnosticDetailMode(on); if (active.current) setIndex(current => current && { ...current, detailedUntilMs: until }); }); }} />
        详细记录模式</label>
      {detailedUntil && <small>开启中，{time(detailedUntil)} 自动关闭</small>}
    </div>
    {error && !leaving && <p role="alert">{error}</p>}{result && !leaving && <p role="status">{result}</p>}
    <div className="diagnostics-scroll" hidden={leaving}>
      {index && <p className="diagnostics-distribution">{distributionText(index.distribution)}</p>}
      {detailedUntil && <p><small>详细记录模式会逐条保存较轻的停顿和请求，用于复现问题；24 小时后自动关闭。</small></p>}
      <table><thead><tr><th aria-label="选择"></th><th>发生时间</th><th>问题</th><th>版本</th><th>技术详情</th></tr></thead>
        <IncidentRows incidents={problems} checked={checked} busy={busy} onDetail={showIncident}
          onCheck={(id, on) => setChecked(current => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; })} />
        {showLight && light.length > 0 && <IncidentRows incidents={light} checked={checked} busy={busy} onDetail={showIncident}
          onCheck={(id, on) => setChecked(current => { const next = new Set(current); if (on) next.add(id); else next.delete(id); return next; })} />}
      </table>
      {index && problems.length === 0 && <p>当前没有仍保留的问题记录。这不代表没有发生未采样的问题。</p>}
      {light.length > 0 && <label className="diagnostics-toggle"><input type="checkbox" checked={showLight} disabled={busy}
        onChange={event => { setShowLight(event.target.checked); if (!event.target.checked) setChecked(current => new Set([...current].filter(id => problems.some(item => item.id === id)))); }} />
        同时列出较轻的记录（{light.length}）</label>}
      <div className="diagnostics-export">
        <button type="button" disabled={busy || chosen.length === 0} onClick={() => exportReport({ incidentIds: chosen.map(incident => incident.id) })}>导出所选（{chosen.length}）</button>
        <span>或按时间段：</span>
        <input aria-label="开始时间" type="datetime-local" value={from} disabled={busy} onChange={e => setFrom(e.target.value)} />
        <input aria-label="结束时间" type="datetime-local" value={to} disabled={busy} onChange={e => setTo(e.target.value)} />
        <button type="button" disabled={busy || rangeInvalid} onClick={() => exportReport({ fromMs: new Date(from).getTime(), toMs: new Date(to).getTime(), includeLight: showLight })}>导出这段时间</button>
      </div>
      {index && <details><summary>采样与日志健康</summary><pre>{JSON.stringify({ health: index.health, measurement: index.measurement, thresholds: index.thresholds }, null, 2)}</pre></details>}
    </div>
    {preview && !selected && <section className="diagnostics-detail diagnostics-preview" aria-labelledby="diagnostics-preview-title">
      <div className="diagnostics-detail__navigation"><button type="button" disabled={busy} onClick={closePreview}>返回列表</button></div>
      <h3 id="diagnostics-preview-title" tabIndex={-1} ref={previewHeading}>导出预览 · {preview.count} 次</h3>
      <p>下面就是将要分享的全部内容。摘要贴进 Issue 正文，详情文件作为附件上传；库、窗口、文档已换成只在本次导出内有效的编号。</p>
      <pre className="diagnostics-detail__content diagnostics-preview__summary" tabIndex={0} aria-label="摘要">{preview.summary}</pre>
      <div className="diagnostics-detail__navigation">
        <button type="button" disabled={busy} onClick={() => void run(async () => { await navigator.clipboard.writeText(preview.summary); if (active.current) setResult("已复制摘要，可直接粘贴到 Issue 正文。"); })}>复制摘要</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => { const path = await saveDiagnosticReport(preview.details); if (path && active.current) setResult(`已保存详情文件：${path}`); })}>保存详情文件</button>
      </div>
      {error && <p role="alert">{error}</p>}{result && <p role="status">{result}</p>}
      <details><summary>详情文件内容（约 {Math.max(1, Math.round(new Blob([preview.details]).size / 1024))} KB）</summary><pre className="diagnostics-detail__content" tabIndex={0}>{preview.details}</pre></details>
    </section>}
    {selected && <section className="diagnostics-detail" aria-labelledby="diagnostics-detail-title">
      <div className="diagnostics-detail__navigation"><button onClick={closeDetail}>返回列表</button><button disabled={selectedIndex <= 0} onClick={() => void showDetail(events[selectedIndex - 1])}>上一事件</button><button disabled={selectedIndex < 0 || selectedIndex >= events.length - 1} onClick={() => void showDetail(events[selectedIndex + 1])}>下一事件</button></div>
      <h3 id="diagnostics-detail-title" tabIndex={-1} ref={detailHeading}>事件技术详情 · {kinds[selected.kind] ?? selected.kind}{events.length > 1 && ` · 第 ${selectedIndex + 1}/${events.length} 条`}</h3>
      <p>{selected.operation} · {time(selected.lastMs)}{selected.peakMs ? ` · 最长 ${formatDuration(selected.peakMs)}` : ""}<br /><small>{selected.appVersion} · {selected.build} · 会话 {selected.sessionId}<br />事件 {selected.id} · 本机记录，未换编号</small></p>
      {detailLoading && <p role="status">正在读取事件详情…</p>}
      {detailError && <div role="alert"><p>无法读取事件详情：{detailError}</p><button onClick={() => void showDetail(selected)}>重新读取</button></div>}
      {detail !== null && <pre className="diagnostics-detail__content" tabIndex={0}>{JSON.stringify(detail, null, 2)}</pre>}
    </section>}
  </section></div>, document.body);
  return <>{dialog}{marking && <DiagnosticMarkDialog onClose={() => setMarking(false)} onMarked={() => void refresh()} />}</>;
}
