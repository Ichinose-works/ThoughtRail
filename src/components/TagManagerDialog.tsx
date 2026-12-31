import { useEffect, useMemo, useState } from "react";
import type { StoredTag, TagMergeRevisionEntry } from "../types";
import { ask } from "./AskDialog";
import { Icon } from "./Icon";
import { dateLocale } from "../i18n/language";

interface TagManagerDialogProps {
  tags: StoredTag[];
  revisions: TagMergeRevisionEntry[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  onRename: (tagId: string, name: string) => void;
  onAddAlias: (tagId: string, alias: string) => void;
  onRemoveAlias: (tagId: string, alias: string) => void;
  onMerge: (sourceTagId: string, targetTagId: string) => void;
  onUndo: (revisionId: string) => void;
  onClose: () => void;
}

function timeLabel(timestamp: number): string {
  return new Intl.DateTimeFormat(dateLocale, {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).format(timestamp);
}

export function TagManagerDialog({
  tags,
  revisions,
  loading,
  busy,
  error,
  onRename,
  onAddAlias,
  onRemoveAlias,
  onMerge,
  onUndo,
  onClose
}: TagManagerDialogProps) {
  const [sourceId, setSourceId] = useState("");
  const [targetId, setTargetId] = useState("");
  const [managedTagId, setManagedTagId] = useState("");
  const [managedName, setManagedName] = useState("");
  const [newAlias, setNewAlias] = useState("");
  const source = useMemo(() => tags.find((tag) => tag.id === sourceId) ?? null, [sourceId, tags]);
  const target = useMemo(() => tags.find((tag) => tag.id === targetId) ?? null, [targetId, tags]);
  const managedTag = useMemo(
    () => tags.find((tag) => tag.id === managedTagId) ?? null,
    [managedTagId, tags]
  );

  useEffect(() => {
    if (sourceId && !tags.some((tag) => tag.id === sourceId)) setSourceId("");
    if (targetId && !tags.some((tag) => tag.id === targetId)) setTargetId("");
    if (managedTagId && !tags.some((tag) => tag.id === managedTagId)) setManagedTagId("");
  }, [managedTagId, sourceId, tags, targetId]);

  useEffect(() => {
    setManagedName(managedTag?.name ?? "");
    setNewAlias("");
  }, [managedTag]);

  const confirmMerge = async () => {
    if (!source || !target || source.id === target.id) return;
    if (await ask({ title: `把 #${source.name} 并入 #${target.name}？`, detail: `${source.documentCount} 篇文档会改用 #${target.name}。`, confirm: "合并" }))
      onMerge(source.id, target.id);
  };

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog tag-manager-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tag-manager-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">规范标签与近义写法</span>
            <h2 id="tag-manager-title">标签融合</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭标签管理" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body">
          <section className="tag-maintenance" aria-labelledby="tag-maintenance-title">
            <div className="tag-manager-section-title">
              <h3 id="tag-maintenance-title">维护规范标签</h3>
              <span>重命名会把旧名称保留为别名，不会影响已经归类的文档。</span>
            </div>
            <label className="tag-maintenance__selector">
              <span>选择标签</span>
              <select
                value={managedTagId}
                disabled={loading || busy}
                onChange={(event) => setManagedTagId(event.target.value)}
              >
                <option value="">选择要维护的规范标签</option>
                {tags.map((tag) => (
                  <option key={tag.id} value={tag.id}>#{tag.name} · {tag.documentCount} 篇</option>
                ))}
              </select>
            </label>
            {managedTag && (
              <div className="tag-maintenance__panel">
                <form
                  className="tag-maintenance__rename"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const name = managedName.trim();
                    if (name && name !== managedTag.name) onRename(managedTag.id, name);
                  }}
                >
                  <label>
                    <span>规范名称</span>
                    <input
                      value={managedName}
                      disabled={busy}
                      maxLength={64}
                      onChange={(event) => setManagedName(event.target.value)}
                    />
                  </label>
                  <button
                    type="submit"
                    disabled={busy || !managedName.trim() || managedName.trim() === managedTag.name}
                  >
                    保存名称
                  </button>
                </form>
                <div className="tag-maintenance__aliases">
                  <span>可识别的别名</span>
                  <div className="tag-alias-chips">
                    {managedTag.aliases.length === 0 && <small>尚无别名</small>}
                    {managedTag.aliases.map((alias) => (
                      <span key={alias}>
                        {alias}
                        <button
                          type="button"
                          aria-label={`移除别名 ${alias}`}
                          title={`移除别名「${alias}」`}
                          disabled={busy}
                          onClick={() => onRemoveAlias(managedTag.id, alias)}
                        >
                          <Icon name="close" size={16} />
                        </button>
                      </span>
                    ))}
                  </div>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const alias = newAlias.trim();
                      if (!alias) return;
                      onAddAlias(managedTag.id, alias);
                      setNewAlias("");
                    }}
                  >
                    <input
                      value={newAlias}
                      disabled={busy}
                      maxLength={64}
                      placeholder="添加近义写法或旧称"
                      aria-label="新标签别名"
                      onChange={(event) => setNewAlias(event.target.value)}
                    />
                    <button type="submit" disabled={busy || !newAlias.trim()}>添加别名</button>
                  </form>
                </div>
              </div>
            )}
          </section>
          <section className="tag-merge-section" aria-labelledby="tag-merge-title">
            <div className="tag-manager-section-title">
              <h3 id="tag-merge-title">融合重复标签</h3>
              <span>只在两个标签确实代表同一概念时使用。</span>
            </div>
          <div className="tag-merge-picker">
            <label>
              <span>待融合标签</span>
              <select value={sourceId} disabled={loading || busy} onChange={(event) => setSourceId(event.target.value)}>
                <option value="">选择近义或重复标签</option>
                {tags.map((tag) => <option key={tag.id} value={tag.id}>#{tag.name} · {tag.documentCount} 篇</option>)}
              </select>
            </label>
            <span aria-hidden="true">→</span>
            <label>
              <span>保留的规范标签</span>
              <select value={targetId} disabled={loading || busy} onChange={(event) => setTargetId(event.target.value)}>
                <option value="">选择最终规范名称</option>
                {tags.filter((tag) => tag.id !== sourceId).map((tag) => (
                  <option key={tag.id} value={tag.id}>#{tag.name} · {tag.documentCount} 篇</option>
                ))}
              </select>
            </label>
            <button type="button" className="primary-button" disabled={!source || !target || busy} onClick={confirmMerge}>
              {busy ? "处理中…" : "确认融合"}
            </button>
          </div>
          {source && source.aliases.length > 0 && (
            <div className="tag-alias-note">#{source.name} 已有别名：{source.aliases.join("、")}</div>
          )}
          {target && target.aliases.length > 0 && (
            <div className="tag-alias-note">#{target.name} 已有别名：{target.aliases.join("、")}</div>
          )}
          </section>
          {error && <div className="dialog-message is-error" role="alert">{error}</div>}
          <div className="tag-merge-history">
            <h3>最近融合历史</h3>
            {!loading && revisions.length === 0 && <div className="dialog-message">尚未融合过标签。</div>}
            {revisions.map((revision) => (
              <article key={revision.id}>
                <div>
                  <strong>#{revision.sourceName} → #{revision.targetName}</strong>
                  <span>{timeLabel(revision.createdAt)} · {revision.affectedDocumentCount} 篇文档</span>
                </div>
                {revision.status === "active" ? (
                  <button type="button" disabled={busy} onClick={() => onUndo(revision.id)}>撤回融合</button>
                ) : (
                  <span className="tag-merge-undone">已撤回</span>
                )}
              </article>
            ))}
          </div>
        </div>
        <footer className="vault-dialog__footer">
          融合会保留旧名称作为别名，今后输入旧名称也会归到规范标签；操作和撤回都会保留整理历史。
        </footer>
      </section>
    </div>
  );
}
