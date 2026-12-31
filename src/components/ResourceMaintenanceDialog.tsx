import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { broadcastVaultChange } from "../services/windowing";
import { listVaultImageAssets, loadVaultImagePresentation } from "../services/vault";
import { onDocumentHidden } from "../services/privatePanel";
import { cleanResources, openFileSnapshot, scanResources, type ResourceCleanupInput, type ResourceCleanupReport, type ResourceInventory, type ResourceItem } from "../services/fileSnapshots";
import { Icon } from "./Icon";
import { shownTitle } from "../utils/documentDisplayTitle";

const size = (bytes: number) => bytes >= 1073741824 ? `${(bytes / 1073741824).toFixed(2)} GiB` : `${(bytes / 1048576).toFixed(2)} MiB`;
const categories = { current: "当前正文", history: "历史", trash: "回收站", candidates: "候选" };
const referenceSources = { ...categories, sideDraft: "侧稿", trashSideDraft: "回收站侧稿" };
const referenced = (item: ResourceItem) => Object.values(item.references).some(count => count > 0);
function References({ item, collapsible = true }: { item: ResourceItem; collapsible?: boolean }) {
  if (!referenced(item) && !item.documents?.length) return null;
  const list = <ul className="resource-references">{(item.documents ?? []).map(ref => <li key={`${ref.documentId}:${ref.source}`}>
    {shownTitle(ref.title)} · {referenceSources[ref.source]}{ref.count > 1 ? ` ${ref.count} 条` : ""}
  </li>)}{referenced(item) && !item.documents?.length && <li>引用明细尚未取得，请重新扫描。</li>}</ul>;
  if (!collapsible) return list;
  const documentCount = new Set(item.documents?.map(ref => ref.documentId)).size;
  const sources = (Object.keys(categories) as (keyof typeof categories)[])
    .filter(source => item.references[source] > 0).map(source => categories[source]);
  return <details className="resource-reference-details">
    <summary>引用来源{documentCount > 0 ? ` · ${documentCount} 篇文档` : " · 明细待扫描"}{sources.length > 0 ? `（${sources.join("、")}）` : ""}</summary>
    {list}
  </details>;
}

export function ResourceMaintenanceDialog({ onClose }: { onClose: () => void }) {
  const [inventory, setInventory] = useState<ResourceInventory | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [report, setReport] = useState<ResourceCleanupReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [includeBackups, setIncludeBackups] = useState(false);
  const [largeOnly, setLargeOnly] = useState(false);
  const [ascending, setAscending] = useState(false);
  const [intent, setIntent] = useState<{ input: ResourceCleanupInput; items: ResourceItem[] } | null>(null);
  const [preview, setPreview] = useState<{ url: string; name: string } | null>(null);
  const panel = useRef<HTMLElement>(null), busyRef = useRef(false), origin = useRef(document.activeElement);
  useEffect(() => onDocumentHidden(onClose), [onClose]);
  const run = async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true); setError(null);
    try { await action(); } catch (reason) { setError(String(reason)); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const scan = async (restoreReport = false) => {
    const result = await scanResources(); setInventory(result); setSelected(new Set()); setIntent(null);
    if (restoreReport) setReport(result.lastCleanup ?? null);
  };
  useEffect(() => { void run(() => scan(true)); panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => { if (origin.current instanceof HTMLElement && origin.current.isConnected) origin.current.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    if (busy) return;
    // Disabling the initiating button during a scan can return focus to body.
    // Keep Escape and the focus trap available after the async transition.
    const target = intent ? ".resource-release-confirm button" : preview ? ".resource-preview button" : null;
    if (target || !panel.current?.contains(document.activeElement))
      panel.current?.querySelector<HTMLButtonElement>(target ?? "button:not(:disabled)")?.focus({ preventScroll: true });
  }, [busy, intent, preview]);
  const close = () => { if (!busyRef.current) onClose(); };
  const clean = (input: ResourceCleanupInput) => run(async () => {
    setReport(null); setPreview(null);
    setReport(await cleanResources(input)); setIntent(null); await scan();
    window.dispatchEvent(new Event("thoughtrail-resource-state-changed"));
    await broadcastVaultChange(null, "library");
  });
  const chosen = inventory?.items.filter(item => selected.has(item.id)) ?? [];
  const releaseReason = busy ? "正在处理资源，请稍候" : intent ? "请先确认或取消当前处理" : !chosen.length ? "请勾选文件快照" :
    chosen.some(item => item.kind !== "file") ? "只能释放文件快照内容；图片不能强制释放" :
    chosen.some(item => item.contentState !== "snapshot") ? "所选项目已没有快照内容" :
    !advanced && chosen.some(referenced) ? "有引用快照须从高级入口核对影响后释放" : "";
  const prepare = () => run(async () => {
    const current = await scanResources();
    const frozen = current.items.filter(item => selected.has(item.id));
    if (frozen.length !== selected.size || frozen.some(item => item.kind !== "file" || item.contentState !== "snapshot")) throw new Error("所选资源已变化，请重新扫描选择。");
    if (!advanced && frozen.some(referenced)) throw new Error("所选资源已有引用，请使用高级入口。");
    setIntent({ items: frozen, input: { ids: frozen.map(item => item.id), releaseSnapshots: true, includeBackups,
      referenceTokens: Object.fromEntries(frozen.filter(item => item.referenceToken).map(item => [item.id, item.referenceToken!])) } });
  });
  const items = (inventory?.items ?? []).filter(item => !largeOnly || item.storedBytes >= 64 * 1048576);
  if (ascending) items.reverse(); // Backend already orders stored bytes descending.
  return createPortal(<div className="dialog-backdrop resource-dialog-backdrop" onMouseDown={close}>
    <section ref={panel} className="vault-dialog resource-dialog" role="dialog" aria-modal="true" aria-labelledby="resource-title"
      onMouseDown={event => event.stopPropagation()} onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); if (preview) setPreview(null); else if (intent) setIntent(null); else close(); }
        if (event.key === "Tab") {
          const controls = [...(panel.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary') ?? [])];
          const index = controls.indexOf(document.activeElement as HTMLElement);
          if (event.shiftKey && index <= 0 || !event.shiftKey && index === controls.length - 1) { event.preventDefault(); controls[event.shiftKey ? controls.length - 1 : 0]?.focus(); }
        }
      }}>
      <header className="vault-dialog__header"><h2 id="resource-title">资源占用与清理</h2><button className="dialog-close" disabled={busy} onClick={close} aria-label="关闭资源清理"><Icon name="close" size={18} /></button></header>
      <p>无引用清理只处理没有正文、历史、回收站、候选和编辑保护的资源。导入及编辑/撤销使用过的资源在本次运行内保守保护，重启后重新核对。</p>
      <div className="backup-dialog__actions"><button disabled={busy || Boolean(intent)} onClick={() => void run(() => scan())}>重新扫描</button>
        <button disabled={busy || Boolean(intent)} title={busy ? "正在处理资源" : intent ? "请先完成当前确认" : "无需勾选；只清理当前库无引用且无保护的资源"}
          onClick={() => void clean({ ids: [], releaseSnapshots: false, includeBackups: false })}>立即清理无引用资源</button>
        <label><input type="checkbox" checked={largeOnly} onChange={event => setLargeOnly(event.target.checked)} />仅大文件（≥64 MiB）</label>
        <label>大小排序 <select value={ascending ? "asc" : "desc"} onChange={event => setAscending(event.target.value === "asc")}><option value="desc">占用从大到小</option><option value="asc">占用从小到大</option></select></label>
      </div>
      {inventory && <p>数据库 {size(inventory.databaseBytes)} · 图片 {size(inventory.imageBytes)} · 文件内容 {size(inventory.fileBytes)} · 备份逻辑大小 {size(inventory.backupLogicalBytes)}</p>}
      <div className="resource-dialog__list">
        {items.map(item => <article className="resource-inventory__row" key={item.id}>
          <input aria-label={`选择 ${item.name}`} type="checkbox" disabled={busy || Boolean(intent)} checked={selected.has(item.id)} onChange={() => setSelected(previous => { const next = new Set(previous); if (next.has(item.id)) next.delete(item.id); else next.add(item.id); return next; })} />
          <div><strong title={item.sourcePath ?? item.relativePath}>{item.name}</strong><small>{size(item.storedBytes)} · {item.contentState === "released" ? "已释放快照" : item.contentState === "pathOnly" ? "仅链接原文件" : "库内内容"}{item.pendingImport ? " · 导入/编辑/撤销保护" : ""}</small>
            <References item={item} />{item.issue && <small className="dialog-error">{item.issue}</small>}
            {item.kind === "image" && <button disabled={busy} onClick={() => void run(async () => { const asset = (await listVaultImageAssets()).find(asset => asset.id === item.id); if (!asset) throw new Error("图片资源已不存在"); const image = await loadVaultImagePresentation(asset); setPreview({ url: image.url, name: item.name }); })}>预览图片</button>}
            {item.kind === "file" && <><small>{item.originalStatus} · {item.sourcePath}</small><button disabled={busy} onClick={() => void run(() => openFileSnapshot(item.id, false))}>打开原件</button>{item.contentState === "snapshot" && <button disabled={busy} title="打开独立临时副本，编辑不会回写库内快照" onClick={() => void run(() => openFileSnapshot(item.id, true))}>打开快照副本</button>}</>}
          </div>
        </article>)}{inventory && !items.length && <p>当前筛选没有资源。</p>}
      </div>
      {preview && <div className="resource-preview"><img src={preview.url} alt={preview.name} /><button onClick={() => setPreview(null)}>关闭预览</button></div>}
      <div className="resource-dialog__actions">
        <button aria-pressed={advanced} disabled={busy || Boolean(intent)} onClick={() => { setAdvanced(!advanced); setIncludeBackups(false); }}>{advanced ? "退出高级释放" : "高级：释放有引用文件快照…"}</button>
        <label><input type="checkbox" disabled={busy || Boolean(intent)} checked={includeBackups} onChange={event => setIncludeBackups(event.target.checked)} />同时释放旧备份中的对应文件内容</label>
        <button disabled={Boolean(releaseReason)} title={releaseReason || "先核对影响，再确认释放"} onClick={() => void prepare()}>释放文件快照内容…</button>
        {releaseReason && <small>{releaseReason}</small>}
      </div>
      {intent && <div className="resource-release-confirm" role="alert"><strong>再次确认释放 {intent.items.length} 个文件快照？</strong>
        <div className="resource-release-confirm__items">{intent.items.map(item => <div key={item.id}><b>{item.name}</b><p>{item.originalStatus} · {item.sourcePath}</p><References item={item} collapsible={false} /></div>)}</div>
        <p>正文、历史和原路径保留，但库内文件内容将永久失去，不能通过文档撤销或历史恢复。{intent.input.includeBackups ? "已选择同时释放旧备份对应副本，这些副本也不能恢复文件内容。" : "未选择处理旧备份，原有独立副本保留。"}</p>
        <button disabled={busy} onClick={() => void clean(intent.input)}>确认释放文件内容</button><button disabled={busy} onClick={() => setIntent(null)}>取消</button></div>}
      {error && <p role="alert" className="dialog-error">{error}</p>}
      {report && <div className="resource-dialog__result" role="status"><p>成功 {report.processed.length} 项 · 失败 {report.failures.length} 项 · 删除逻辑大小 {size(report.removedLogicalBytes)} · 实际释放 {size(report.freedBytes)}</p>
        {report.failures.length > 0 && <details><summary>查看未完成项目</summary><ul>{report.failures.map((failure,index) => <li key={index}>{failure}</li>)}</ul></details>}
        <button onClick={() => setReport(null)}>清除结果</button></div>}
    </section>
  </div>, document.querySelector(".app-shell") ?? document.body);
}
