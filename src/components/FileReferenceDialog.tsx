import { FILE_IMPORT_ERROR } from "../resourceDrop";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { OPEN_FILE_REFERENCE, type FileReferenceRequest } from "../fileReferenceExtensions";
import { compareFileSnapshot, type SnapshotComparison, getFileSnapshot, importFileSnapshot, openFileSnapshot, copyFileSnapshot, revealFileSnapshot, runFileReferenceOperation, updateFileSnapshot, type FileSnapshot } from "../services/fileSnapshots";
import { FileReferenceMenu } from "./FileReferenceMenu";
import { hasSnapshotContent } from "../services/fileSnapshots";
import { listenForVaultChanges } from "../services/windowing";
import { onDocumentHidden, resourceEditorOwner } from "../services/privatePanel";
import { Icon } from "./Icon";

/** One modal in the owning webview; all opens/updates require a distinct user action. */
export function FileReferenceDialog() {
  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    void listenForVaultChanges(payload => {
      if (payload.kind === "library") window.dispatchEvent(new Event("thoughtrail-resource-state-changed"));
    }).then(unlisten => { if (disposed) unlisten(); else release = unlisten; }).catch(() => {});
    return () => { disposed = true; release?.(); };
  }, []);
  const [importError, setImportError] = useState<string | null>(null);
  const [operationNotice, setOperationNotice] = useState<string | null>(null);
  useEffect(() => {
    const receive = (event: Event) => setImportError(String((event as CustomEvent).detail));
    window.addEventListener(FILE_IMPORT_ERROR, receive);
    return () => window.removeEventListener(FILE_IMPORT_ERROR, receive);
  }, []);
  const [request, setRequest] = useState<FileReferenceRequest | null>(null);
  const [more, setMore] = useState(false);
  const moreTrigger = useRef<HTMLButtonElement>(null);
  const moreId = useId();
  const [snapshot, setSnapshot] = useState<FileSnapshot | null>(null);
  const [host, setHost] = useState<Element | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [comparison, setComparison] = useState<SnapshotComparison | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const dialog = useRef<HTMLElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const active = useRef<FileReferenceRequest | null>(null);
  const pending = useRef(false);
  const close = () => {
    if (pending.current) return;
    active.current?.cancel(); active.current = null; setRequest(null);
    origin.current?.isConnected && origin.current.focus({ preventScroll: true });
  };
  useEffect(() => {
    let owner: string | undefined;
    const stop = onDocumentHidden(id => {
      if (owner && owner !== id) return;
      active.current?.cancel(); active.current = null;
      setRequest(null); setSnapshot(null); setComparison(null);
      setImportError(null); setOperationNotice(null); setError(null); setNotice(null);
    });
    const open = (event: Event) => {
      const next = (event as CustomEvent<FileReferenceRequest>).detail;
      if (!next || typeof next.apply !== "function" || typeof next.cancel !== "function" || active.current || pending.current) return;
      owner = resourceEditorOwner(event.target);
      origin.current = (event.target instanceof Element ? event.target.closest(".cm-editor")?.querySelector<HTMLElement>(".cm-content") : null)
        ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
      active.current = next; setRequest(next); setMore(false); setSnapshot(null); setError(next.initialError ?? null); setNotice(null); setComparison(null);
      setHost(event.target instanceof Element ? event.target.closest(".app-shell") ?? document.body : document.body);
      if (next.snapshotId) {
        setBusy(true);
        void getFileSnapshot(next.snapshotId).then(value => { if (active.current === next) {
          setSnapshot(value);
          if (value.sourcePath && hasSnapshotContent(value)) void compareFileSnapshot(value.id).then(comparison => { if (active.current === next) setComparison(comparison); },
            error => { if (active.current === next) setComparison({ status: "unavailable", reason: String(error) }); });
        } },
          error => { if (active.current === next) setError(String(error)); }).finally(() => { if (active.current === next) setBusy(false); });
      } else {
        setBusy(false);
      }
    };
    window.addEventListener(OPEN_FILE_REFERENCE, open);
    return () => { stop(); window.removeEventListener(OPEN_FILE_REFERENCE, open); active.current?.cancel(); };
  }, []);
  useEffect(() => {
    if (!request || request.menuPosition) return;
    dialog.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus({ preventScroll: true });
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      if (event.key === "Tab") {
        const controls = [...(dialog.current?.querySelectorAll<HTMLButtonElement>("button:not(:disabled)") ?? [])];
        if (!controls.length) return;
        event.preventDefault(); event.stopImmediatePropagation();
        const index = controls.indexOf(document.activeElement as HTMLButtonElement);
        controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      }
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [request]);
  const run = (action: () => Promise<void>) => {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError(null); setNotice(null);
    void runFileReferenceOperation(async () => {
      try { await action(); return true; } catch (error) { setError(String(error).replace(/^Error:\s*/, "")); return false; }
      finally { pending.current = false; setBusy(false); }
    });
  };
  if (!request || !host) return importError || operationNotice ? createPortal(<aside role={importError ? "alert" : "status"} className="file-import-error"><strong>{importError ? "文件拖入未能全部完成" : "文件复制"}</strong><p>{importError ?? operationNotice}</p><button onClick={() => { setImportError(null); setOperationNotice(null); }}>关闭</button></aside>, document.querySelector(".app-shell") ?? document.body) : null;
  const save = () => run(async () => {
    const value = snapshot ? await updateFileSnapshot(snapshot.id) : await importFileSnapshot();
    if (!value || active.current !== request) return;
    request.apply(value);
    // Keep viewing the committed immutable version; a new open creates a fresh mapped bookmark.
    pending.current = false; close();
  });
  const menuAction = (action: () => Promise<void>) => run(async () => { await action(); pending.current = false; close(); });
  if (request.menuPosition) return createPortal(<FileReferenceMenu position={request.menuPosition} busy={pending.current}
    onClose={close} label="文件引用操作">
    <button type="button" role="menuitem" disabled={busy || !snapshot} onClick={() => menuAction(() => openFileSnapshot(snapshot!.id, false))}>{snapshot && !snapshot.sourcePath ? "打开附件" : "打开原文件"}</button>
    <button type="button" role="menuitem" disabled={pending.current} onClick={() => menuAction(async () => request.selectObject?.())}>选择整个对象</button>
    <button type="button" role="menuitem" disabled={busy || !snapshot} onClick={() => menuAction(async () => {
      const fallback = await copyFileSnapshot(snapshot!.id);
      setOperationNotice(fallback ? "已复制快照的临时副本：原件缺失或属于受保护的库内资源。可粘贴到资源管理器。" : "已复制原文件，可粘贴到资源管理器。");
    })}>复制文件</button>
    <button type="button" role="menuitem" disabled={busy || !snapshot?.sourcePath} onClick={() => menuAction(() => revealFileSnapshot(snapshot!.id))}>在资源管理器中定位原文件</button>
    <button type="button" role="menuitem" ref={moreTrigger} aria-haspopup="menu" aria-expanded={more}
      aria-controls={more ? moreId : undefined} disabled={pending.current} onClick={() => setMore(!more)}>
      <span>更多…</span><Icon name={more ? "chevronLeft" : "chevronRight"} size={14} />
    </button>
    <div className="sidebar-context-menu__separator" />
    <button type="button" role="menuitem" disabled={!request.deleteObject || pending.current} onClick={() => menuAction(async () => request.deleteObject?.())}>删除此处文件引用</button>
    {snapshot && !hasSnapshotContent(snapshot) && <p>仅链接原文件</p>}
    {busy && <p role="status">正在处理文件…</p>}{error && <p role="alert" className="dialog-error">{error}</p>}
    {more && moreTrigger.current && <FileReferenceMenu id={moreId} anchor={moreTrigger.current} position={request.menuPosition}
      busy={pending.current} onClose={close} onCollapse={() => setMore(false)} label="更多文件操作">
      {snapshot?.sourcePath && hasSnapshotContent(snapshot) && <>
        <button type="button" role="menuitem" disabled={busy} onClick={() => menuAction(() => openFileSnapshot(snapshot.id, true))}>打开快照</button>
        <button type="button" role="menuitem" disabled={busy} onClick={save}>更新快照</button>
      </>}
      <button type="button" role="menuitem" disabled={pending.current} onClick={() => { request.editSource?.(); close(); }}>编辑引用源码</button>
    </FileReferenceMenu>}
  </FileReferenceMenu>, host);
  return createPortal(<div className="dialog-backdrop" onMouseDown={close}>
    <section ref={dialog} className="vault-dialog file-reference-dialog" role="dialog" aria-modal="true" aria-labelledby="file-reference-title" onMouseDown={event => event.stopPropagation()}>
      <header className="vault-dialog__header"><h2 id="file-reference-title">{request.snapshotId ? "文件引用与快照" : "插入文件引用"}</h2>
        <button className="dialog-close" aria-label="关闭文件引用" disabled={busy} onClick={close}><Icon name="close" size={18} /></button></header>
      {snapshot && <><strong>{snapshot.fileName}</strong><dl><dt>源文件</dt><dd>{snapshot.sourcePath || "库内文本附件"}</dd>
        <dt>记录时间</dt><dd>{new Date(snapshot.createdAt).toLocaleString()}</dd><dt>{hasSnapshotContent(snapshot) ? "快照大小" : "原件记录大小"}</dt><dd>{snapshot.sizeBytes.toLocaleString()} 字节</dd></dl>
        <div className="transfer-actions"><button className="secondary-dialog-action" disabled={busy} onClick={() => run(async () => {
          await openFileSnapshot(snapshot.id, false); setNotice("已交给 Windows 默认程序打开。");
        })}>{snapshot.sourcePath ? "打开原文件" : "打开附件"}</button>
          {snapshot.sourcePath && hasSnapshotContent(snapshot) && <button className="secondary-dialog-action" disabled={busy} onClick={() => run(async () => {
            await openFileSnapshot(snapshot.id, true); setNotice("已打开快照的临时副本；编辑不会自动回写库内快照。");
          })}>打开快照</button>}</div></>}
      {snapshot?.sourcePath && <p role="status">{!hasSnapshotContent(snapshot) ? (snapshot.contentState === "released" ? "仅链接原文件：快照内容已主动释放，历史保留引用与原路径。" : "仅链接原文件：超过快照大小上限，未复制文件内容。") : !comparison ? "正在比对原件与快照…" : comparison.status === "equal" ? "原件与快照内容一致" : comparison.status === "changed" ? "原件内容已变化，库内快照保持不变" : `无法检查：${comparison.reason}`}</p>}
      {request.editSource && <button className="secondary-dialog-action" disabled={busy} onClick={() => { request.editSource?.(); close(); }}>编辑引用源码</button>}
      <p>{snapshot && !hasSnapshotContent(snapshot) ? "原件移动或删除后需要找回原文件；备份不会复制该外部文件，也不会自动补建快照。" : "文件超过设置中的快照大小上限时只链接原文件。已有快照不会随源文件变化自动更新；编辑临时副本不会回写快照。"}</p>
      {(!snapshot || (snapshot.sourcePath && hasSnapshotContent(snapshot))) && <div className="transfer-actions"><button className="primary-dialog-action" disabled={busy || Boolean(request.snapshotId && !snapshot)} onClick={save}>
        {snapshot ? "从原文件更新快照" : "选择本地文件…"}</button></div>}
      {busy && <p role="status">正在处理文件，请稍候…</p>}
      {error && <p role="alert" className="dialog-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  </div>, host);
}
