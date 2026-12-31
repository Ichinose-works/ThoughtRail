import { useEffect, useMemo, useRef, useState } from "react";
import { readSideDraftHistory, restoreSideDraftRevision, type SideDraftHistory } from "../services/sideDraftHistory";
import type { SideScope } from "../services/sideDrafts";
import { buildHistoryRestoreDiff } from "../utils/historyRestore";
import { HistoryPage, HistoryView } from "./HistoryView";

interface Props {
  scope: SideScope;
  sideId: string;
  /** Saves the manuscript, whose passages this draft shows. */
  flushOwner: () => Promise<boolean>;
  onClose: () => void;
  onRestored: () => void;
}

const reasons: Record<string,string> = {
  baseline: "最早的版本", rename: "改名前", excerpt: "摘录前",
  restore: "恢复其他版本前", ai: "应用 AI 结果前", withdraw: "撤回剪切前", release: "放回正文前"
};

export function SideDraftHistoryDialog(props: Props) {
  const { scope, sideId } = props;
  return <HistoryPanel key={JSON.stringify([scope.libraryId, scope.documentId, sideId])} {...props} />;
}

function HistoryPanel({ scope, sideId, flushOwner, onClose, onRestored }: Props) {
  const [revision, select] = useState<number | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<SideDraftHistory & { shown: number | null } | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const active = useRef(false);
  const restoring = useRef(false);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);

  const { libraryId, documentId } = scope;
  useEffect(() => {
    let cancelled = false;
    setError("");
    void flushOwner().then(saved => {
      if (!saved) throw new Error("请先处理正文的保存提示");
      return readSideDraftHistory({ libraryId, documentId }, sideId, revision);
    }).then(data => {
      if (cancelled) return;
      setHistory({ ...data, shown: revision });
      // The list opens on its newest version instead of on an empty page.
      if (revision === null && data.items.length) select(data.items[0].revision);
    }).catch(e => { if (!cancelled) setError(String(e)); });
    return () => { cancelled = true; };
  }, [libraryId, documentId, sideId, revision, refresh]);

  // What is on the page, and so what can be restored: the last version chosen may still be on its way.
  const selected = history?.items.find(item => item.revision === history.shown), ready = history?.shown === revision;
  const diff = useMemo(() => history && history.selectedBody !== null
    ? buildHistoryRestoreDiff(history.current.body, history.selectedBody) : null, [history]);
  async function restore() {
    if (!history || !selected || !ready || restoring.current || error) return;
    restoring.current = true;
    setSaving(true);
    try {
      if (!(await flushOwner())) throw new Error("请先处理正文的保存提示");
      await restoreSideDraftRevision(scope, sideId, selected.revision, history.current.revision);
      if (active.current) { onRestored(); onClose(); }
    } catch (e) {
      if (active.current) setError(String(e));
    } finally {
      restoring.current = false;
      if (active.current) setSaving(false);
    }
  }
  return <HistoryView selectedId={revision === null ? null : String(revision)} onSelect={id => select(Number(id))}
    items={(history?.items ?? []).map(item => ({ id: String(item.revision), at: item.createdAt, reason: reasons[item.reason],
      label: item.name === history!.current.name ? item.excerpt || "空白" : `《${item.name}》` }))}
    onClose={onClose} onRestore={() => void restore()} loading={!history || !diff || !ready} busy={saving} diff={diff}
    unchanged={!!selected && !!diff && !diff.changeCount && selected.name === history!.current.name}
    error={error && <>{error} <button type="button" onClick={() => setRefresh(n => n + 1)}>重新读取</button></>}>
    {selected && diff && !error && <HistoryPage title={selected.name} currentTitle={history!.current.name} diff={diff} />}
  </HistoryView>;
}
