import { useEffect, useMemo, useState } from "react";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import type { DocumentType, ManualOrganizationInput, ThoughtDocument } from "../types";
import { Icon } from "./Icon";

const DOCUMENT_TYPE_OPTIONS: DocumentType[] = [
  "未分类",
  "独立原创故事",
  "二次创作",
  "续作",
  "灵感碎片",
  "资料"
];

interface OrganizeDialogProps {
  document: ThoughtDocument;
  saving: boolean;
  error: string | null;
  onSave: (input: ManualOrganizationInput) => void;
  onClose: () => void;
}

function parseTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of value.split(/[\n,，]/u)) {
    const tag = item.trim().replace(/^#+/u, "").trim();
    const key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  return tags;
}

export function OrganizeDialog({
  document,
  saving,
  error,
  onSave,
  onClose
}: OrganizeDialogProps) {
  const displayTitle = useDocumentTitleDisplay();
  const [documentType, setDocumentType] = useState<DocumentType>(
    (DOCUMENT_TYPE_OPTIONS.includes(document.kind as DocumentType)
      ? document.kind
      : "未分类") as DocumentType
  );
  const [typeLocked, setTypeLocked] = useState(document.typeLocked ?? false);
  const [seriesName, setSeriesName] = useState(document.seriesName ?? "");
  const [seriesLocked, setSeriesLocked] = useState(document.seriesLocked ?? false);
  const [tagText, setTagText] = useState(document.tags.join("，"));
  const tags = useMemo(() => parseTags(tagText), [tagText]);

  useEffect(() => {
    setDocumentType(
      DOCUMENT_TYPE_OPTIONS.includes(document.kind as DocumentType)
        ? (document.kind as DocumentType)
        : "未分类"
    );
    setTypeLocked(document.typeLocked ?? false);
    setSeriesName(document.seriesName ?? "");
    setSeriesLocked(document.seriesLocked ?? false);
    setTagText(document.tags.join("，"));
  }, [document]);

  const invalid = tags.length > 30 || tags.some((tag) => Array.from(tag).length > 40);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="vault-dialog organize-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="organize-dialog-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">锁定的字段不会被自动规则改动</span>
            <h2 id="organize-dialog-title">整理《{displayTitle(document)}》</h2>
          </div>
          <button type="button" className="dialog-close" aria-label="关闭整理" onClick={onClose}><Icon name="close" size={18} /></button>
        </header>
        <div className="vault-dialog__body organize-fields">
          <label className="ai-setting-field">
            <span>文档类型</span>
            <select
              value={documentType}
              disabled={saving}
              onChange={(event) => setDocumentType(event.target.value as DocumentType)}
            >
              {DOCUMENT_TYPE_OPTIONS.map((option) => (
                <option key={option} value={option}>{option}</option>
              ))}
            </select>
          </label>
          <label className="organize-lock-row">
            <input
              type="checkbox"
              checked={typeLocked}
              disabled={saving}
              onChange={(event) => setTypeLocked(event.target.checked)}
            />
            锁定文档类型，后续 AI 只能提出建议，不能覆盖
          </label>
          <label className="ai-setting-field">
            <span>系列 / 故事</span>
            <input
              value={seriesName}
              maxLength={80}
              disabled={saving}
              onChange={(event) => setSeriesName(event.target.value)}
              placeholder="例如：雨夜列车系列；留空表示不属于系列"
            />
          </label>
          <label className="organize-lock-row">
            <input
              type="checkbox"
              checked={seriesLocked}
              disabled={saving}
              onChange={(event) => setSeriesLocked(event.target.checked)}
            />
            锁定系列，后续 AI 不得改名或移入其他系列
          </label>
          <label className="ai-setting-field ai-polish-prompt-field">
            <span>
              标签
              <small>{tags.length}/30</small>
            </span>
            <textarea
              value={tagText}
              rows={5}
              disabled={saving}
              aria-invalid={invalid}
              onChange={(event) => setTagText(event.target.value)}
              placeholder="使用逗号或换行分隔，例如：列车，悬疑，抉择"
            />
          </label>
          <div className={invalid ? "ai-inline-error" : "ai-setting-help"}>
            {invalid
              ? "单篇最多 30 个标签，每个标签最多 40 个字符。"
              : "人工保存的标签会锁定。相同标签会复用规范标签；后续 AI 只能补充未锁定标签。"}
          </div>
          {tags.length > 0 && (
            <div className="organize-tag-preview" aria-label="整理后的标签">
              {tags.map((tag) => <span key={tag}>#{tag}</span>)}
            </div>
          )}
          {error && <div className="ai-inline-error" role="alert">{error}</div>}
        </div>
        <div className="title-suggestion-actions organize-actions">
          <button type="button" disabled={saving} onClick={onClose}>取消</button>
          <button
            type="button"
            className="is-primary"
            disabled={saving || invalid}
            onClick={() => onSave({
              documentId: document.id,
              documentType,
              typeLocked,
              seriesName,
              seriesLocked,
              tags
            })}
          >
            {saving ? "正在保存…" : "保存人工整理"}
          </button>
        </div>
        <footer className="vault-dialog__footer">
          保存会建立独立整理历史，不修改正文、标题或文件夹。
        </footer>
      </section>
    </div>
  );
}
