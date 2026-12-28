import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { readSideDraftHistory, restoreSideDraftRevision, type SideDraftHistory } from "../services/sideDraftHistory";
import type { SideScope } from "../services/sideDrafts";
import { buildHistoryRestoreDiff } from "../utils/historyRestore";
import { Icon } from "./Icon";

interface Props {
  scope: SideScope;
  sideId: string;
  onClose: () => void;
  onRestored: () => void;
}

const reasons: Record<string,string> = {
  baseline: "接入历史时", periodic: "编辑快照", rename: "改名前", excerpt: "摘录前",
  restore: "恢复其他版本前", ai: "应用 AI 结果前", withdraw: "撤回剪切前"
};

export function SideDraftHistoryDialog(props: Props) {
  const { scope, sideId } = props;
  return <HistoryPanel key={JSON.stringify([scope.libraryId, scope.documentId, sideId])} {...props} />;
}

function HistoryPanel({ scope, sideId, onClose, onRestored }: Props) {
  const [revision, select] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<SideDraftHistory | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef(false);
  const restoring = useRef(false);

  useEffect(() => {
    active.current = true;
    const element = dialog.current;
    element?.showModal?.();
    return () => { active.current = false; element?.close?.(); };
  }, []);

  const { libraryId, documentId } = scope;
  useEffect(() => {
    let cancelled = false;
    setHistory(null);
    setError("");
    void readSideDraftHistory({ libraryId, documentId }, sideId, revision).then(data => {
      if (!cancelled) setHistory(data);
    }).catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [libraryId, documentId, sideId, revision, refresh]);

  const selected = history?.items.find(item => item.revision === revision);
  const diff = useMemo(() => history && history.selectedBody !== null
    ? buildHistoryRestoreDiff(history.current.body, history.selectedBody) : null, [history]);
  async function restore() {
    if (!history || !selected || restoring.current || error) return;
    restoring.current = true;
    setSaving(true);
    try {
      await restoreSideDraftRevision(scope, sideId, selected.revision, history.current.revision);
      if (active.current) { onRestored(); onClose(); }
    } catch (e) {
      if (active.current) setError(String(e));
    } finally {
      restoring.current = false;
      if (active.current) setSaving(false);
    }
  }
  return createPortal(<dialog ref={dialog} role="dialog" aria-modal="true" aria-labelledby="side-history-title"
    className="vault-dialog history-dialog side-history-dialog" onCancel={e => {
      e.preventDefault();
      if (!restoring.current) onClose();
    }}>
    <header className="vault-dialog__header"><div>
      <span className="vault-dialog__eyebrow">侧稿历史</span>
      <h2 id="side-history-title">{history?.current.name ?? "侧稿历史"}</h2>
    </div><button className="dialog-close" type="button" aria-label="关闭侧稿历史" disabled={saving} onClick={onClose}><Icon name="close" size={18} /></button></header>
    <div className="vault-dialog__body">
      {error && <div className="dialog-message is-error" role="alert">{error} <button type="button"
        onClick={() => setRefresh(n => n + 1)}>重新读取</button></div>}
      {!history && !error && <p role="status">正在读取侧稿历史…</p>}
      {history && revision === null && <>
        {!history.items.length && <p className="dialog-message">尚无历史版本，后续编辑会保存快照。</p>}
        {history.items.map(item => <article className="revision-card" key={item.revision}>
          <header><div><strong>{new Date(item.createdAt).toLocaleString()}</strong>
            <span>{reasons[item.reason] ?? item.reason} · {item.name}</span></div>
            <button type="button" onClick={() => select(item.revision)}>查看差异</button></header>
          <p>{item.excerpt || "（空白侧稿）"}</p>
        </article>)}
      </>}
      {selected && diff && history && <div className="history-restore-preview">
        <strong>恢复到 {new Date(selected.createdAt).toLocaleString()} 的版本</strong>
        {selected.name !== history.current.name && <div>稿名将恢复为《{selected.name}》</div>}
        <div className="polish-diff-legend history-diff-legend">
          <span className="is-delete">红色删除线为当前侧稿将删去的文字</span><span className="is-insert">绿色为将恢复的文字</span>
        </div>
        <div className="history-diff-preview" aria-label="侧稿恢复差异">
          {!diff.parts.length && "（空白侧稿）"}
          {diff.parts.map((part, i) => part.kind === "delete" ? <del key={i}>{part.text}</del>
            : part.kind === "insert" ? <ins key={i}>{part.text}</ins> : <span key={i}>{part.text}</span>)}
        </div>
        <div className="history-restore-preview__actions"><button type="button" disabled={saving}
          onClick={() => select(null)}>返回历史列表</button><button type="button" className="is-primary"
          disabled={saving || !!error || (!diff.changeCount && selected.name === history.current.name)}
          onClick={() => void restore()}>确认恢复</button></div>
      </div>}
    </div>
  </dialog>, document.querySelector(".app-shell") ?? document.body);
}
