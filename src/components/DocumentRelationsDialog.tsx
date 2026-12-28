import { useEffect, useMemo, useState } from "react";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import type {
  DocumentRelation,
  DocumentRelationType,
  ThoughtDocument
} from "../types";
import {
  DOCUMENT_RELATION_OPTIONS,
  filterRelationCandidates,
  relationAlreadyExists,
  relationDisplayLabel
} from "../utils/documentRelations";
import { Icon } from "./Icon";

interface DocumentRelationsDialogProps {
  document: ThoughtDocument;
  documents: ThoughtDocument[];
  relations: DocumentRelation[];
  loading: boolean;
  busy: boolean;
  error: string | null;
  onCreate: (relationType: DocumentRelationType, targetDocumentId: string) => Promise<boolean>;
  onRemove: (relationId: string) => Promise<boolean>;
  onOpenDocument: (documentId: string) => void;
  onOpenTrash: () => void;
  onClose: () => void;
}

export function DocumentRelationsDialog({
  document,
  documents,
  relations,
  loading,
  busy,
  error,
  onCreate,
  onRemove,
  onOpenDocument,
  onOpenTrash,
  onClose
}: DocumentRelationsDialogProps) {
  const displayTitle = useDocumentTitleDisplay();
  const proposedNames = useMemo(() => {
    const names = new Map<string, { formal: string; proposed: string }>();
    for (const doc of documents) {
      const title = displayTitle(doc);
      if (title !== doc.title && doc.status !== "trashed" && doc.draftVisible !== false) {
        names.set(doc.id, { formal: doc.title, proposed: title });
      }
    }
    return names;
  }, [documents, displayTitle]);
  const relatedTitle = (relation: DocumentRelation) => {
    const cached = proposedNames.get(relation.relatedDocumentId);
    return relation.relatedStatus !== "trashed" && cached?.formal === relation.relatedTitle ? cached.proposed : relation.relatedTitle;
  };
  const [relationType, setRelationType] = useState<DocumentRelationType>("sequel_of");
  const [query, setQuery] = useState("");
  const [confirmingRemovalId, setConfirmingRemovalId] = useState<string | null>(null);
  const candidates = useMemo(
    () => filterRelationCandidates(documents, document.id, query, undefined, displayTitle),
    [document.id, documents, query, displayTitle]
  );
  const selectedOption = DOCUMENT_RELATION_OPTIONS.find(
    (option) => option.value === relationType
  ) ?? DOCUMENT_RELATION_OPTIONS[0];

  useEffect(() => {
    setRelationType("sequel_of");
    setQuery("");
    setConfirmingRemovalId(null);
  }, [document.id]);

  return (
    <div
      className="dialog-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <section
        className="vault-dialog document-relations-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="document-relations-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="vault-dialog__header">
          <div>
            <span className="vault-dialog__eyebrow">手动建立的关系，改名或移动后仍然有效</span>
            <h2 id="document-relations-title">《{displayTitle(document)}》的文档关系</h2>
          </div>
          <button
            type="button"
            className="dialog-close"
            aria-label="关闭文档关系"
            disabled={busy}
            onClick={onClose}
          >
            <Icon name="close" size={16} />
          </button>
        </header>

        <div className="vault-dialog__body document-relations-body">
          <section className="relation-panel" aria-labelledby="relation-create-title">
            <header>
              <strong id="relation-create-title">添加关系</strong>
              <span>选择关系，再搜索目标文档</span>
            </header>
            <div className="relation-create-fields">
              <label className="ai-setting-field">
                <span>关系</span>
                <select
                  value={relationType}
                  disabled={busy}
                  onChange={(event) => setRelationType(event.target.value as DocumentRelationType)}
                >
                  {DOCUMENT_RELATION_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              <label className="ai-setting-field relation-search-field">
                <span>目标文档</span>
                <input
                  value={query}
                  disabled={busy}
                  placeholder="搜索标题、正文、系列或标签…"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </label>
            </div>
            <p className="relation-help">{selectedOption.help}</p>
            <div className="relation-candidate-list" aria-label="可建立关系的文档">
              {candidates.length === 0 ? (
                <div className="relation-empty">
                  {documents.length <= 1 ? "还没有其他已保存文档。" : "没有找到匹配文档。"}
                </div>
              ) : candidates.map((candidate) => {
                const exists = relationAlreadyExists(
                  relations,
                  document.id,
                  candidate.id,
                  relationType
                );
                return (
                  <article className="relation-candidate" key={candidate.id}>
                    <div>
                      <strong>{displayTitle(candidate)}</strong>
                      <span>
                        {candidate.kind}
                        {candidate.seriesName ? ` · ${candidate.seriesName}` : ""}
                        {candidate.tags.length ? ` · #${candidate.tags.slice(0, 2).join(" #")}` : ""}
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={busy || exists}
                      onClick={() => void onCreate(relationType, candidate.id)}
                    >
                      {exists ? "已存在" : "建立"}
                    </button>
                  </article>
                );
              })}
            </div>
          </section>

          <section className="relation-panel" aria-labelledby="relation-existing-title">
            <header>
              <strong id="relation-existing-title">已有关系</strong>
              <span>{relations.length} 项</span>
            </header>
            {error && <div className="ai-inline-error" role="alert">{error}</div>}
            {loading ? (
              <div className="relation-empty">正在读取关系…</div>
            ) : relations.length === 0 ? (
              <div className="relation-empty">尚未建立文档关系。</div>
            ) : (
              <div className="relation-list">
                {relations.map((relation) => (
                  <article className="relation-row" key={relation.id}>
                    <div className="relation-row__main">
                      <span className="relation-kind">{relationDisplayLabel(relation)}</span>
                      <strong>{relatedTitle(relation)}</strong>
                      {relation.relatedStatus === "trashed" && (
                        <span className="relation-status">在回收站</span>
                      )}
                    </div>
                    <div className="relation-row__actions">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => relation.relatedStatus === "trashed"
                          ? onOpenTrash()
                          : onOpenDocument(relation.relatedDocumentId)}
                      >
                        {relation.relatedStatus === "trashed" ? "查看回收站" : "打开"}
                      </button>
                      {confirmingRemovalId === relation.id ? (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setConfirmingRemovalId(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="is-danger-subtle"
                            disabled={busy}
                            onClick={() => void onRemove(relation.id).then((removed) => {
                              if (removed) setConfirmingRemovalId(null);
                            })}
                          >
                            确认移除
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="is-danger-subtle"
                          disabled={busy}
                          onClick={() => setConfirmingRemovalId(relation.id)}
                        >
                          移除…
                        </button>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
        <footer className="vault-dialog__footer">
          移动和改标题不会影响关系；移入回收站后关系保留，恢复即可继续打开。彻底删除端点时关系才会一并清理。
        </footer>
      </section>
    </div>
  );
}
