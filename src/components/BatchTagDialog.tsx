import { useMemo, useState } from "react";
import type { ThoughtDocument } from "../types";
import { Icon } from "./Icon";

export function parseBatchTagInput(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of value.split(/[,，\n]/u)) {
    const tag = part.trim().replace(/^#+/, "").trim();
    const key = tag.toLocaleLowerCase();
    if (tag && !seen.has(key)) {
      seen.add(key);
      tags.push(tag);
    }
  }
  return tags;
}

interface BatchTagDialogProps {
  documents: ThoughtDocument[];
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onConfirm: (tags: string[]) => void;
}

export function BatchTagDialog({ documents, busy, error, onClose, onConfirm }: BatchTagDialogProps) {
  const [value, setValue] = useState("");
  const tags = useMemo(() => parseBatchTagInput(value), [value]);
  const localError = tags.length > 30
    ? "一次最多添加 30 个标签"
    : tags.find((tag) => [...tag].length > 40)
      ? "单个标签不能超过 40 个字符"
      : null;
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={() => !busy && onClose()}>
      <section className="vault-dialog batch-tag-dialog" role="dialog" aria-modal="true" aria-labelledby="batch-tag-title" onMouseDown={(event) => event.stopPropagation()}>
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">保留文档已有的分类和标签</span>
            <h2 id="batch-tag-title">为 {documents.length} 篇文档添加标签</h2>
          </div>
          <button type="button" className="dialog-close" disabled={busy} onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body">
          <label className="batch-tag-dialog__field">
            <span>标签（用逗号或换行分隔）</span>
            <textarea autoFocus rows={5} value={value} disabled={busy} placeholder="灵感，故事类型，时间" onChange={(event) => setValue(event.target.value)} />
          </label>
          <p className="batch-tag-dialog__preview">将添加：{tags.length > 0 ? tags.map((tag) => `#${tag}`).join("　") : "尚未输入"}</p>
          {(localError || error) && <div className="trash-feedback is-error" role="alert">{localError ?? error}</div>}
          <p className="dialog-message">同名标签会自动复用；已有的其他 AI/人工标签不会被删除。若某篇添加后超过标签上限，只会报告该篇失败。</p>
        </div>
        <footer className="vault-dialog__actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="button" className="primary-action" disabled={busy || Boolean(localError) || tags.length === 0} onClick={() => onConfirm(tags)}>
            {busy ? "正在添加…" : `添加到 ${documents.length} 篇`}
          </button>
        </footer>
      </section>
    </div>
  );
}
