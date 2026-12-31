import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import type { DocumentRelation, DocumentRelationType, DocumentType, ManualOrganizationInput, ThoughtDocument } from "../types";
import { DOCUMENT_RELATION_OPTIONS, filterRelationCandidates, relationAlreadyExists, relationDisplayLabel } from "../utils/documentRelations";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { Icon } from "./Icon";
import { holdLabelEdit, leftLabels, mergeTagEdit } from "../services/labelEdits";
import { addTags, TagField, tagProblem, useKnownTags } from "./TagField";
import { DOCUMENT_TYPES, documentTypeLabel, UNCATEGORIZED } from "../utils/documentTypes";

export const organizationOf = (document: ThoughtDocument): ManualOrganizationInput => ({
  documentId: document.id, documentType: DOCUMENT_TYPES.find(type => type === document.kind) ?? UNCATEGORIZED, typeLocked: document.typeLocked ?? false,
  seriesName: document.seriesName ?? "", seriesLocked: document.seriesLocked ?? false, tags: document.tags
});
export interface DocumentInfoPanelProps {
  document: ThoughtDocument;
  documents: ThoughtDocument[];
  /** Finds what the panel hangs from; it may move while the panel is open. */
  anchor: () => Element | null;
  /** Names a document's folder, to tell drafts with the same title apart. */
  folderName?: (folderId: string) => string | undefined;
  showTitle?: boolean;
  /** Left out where the line above the title already edits them. */
  showTags?: boolean;
  /** Locks keep AI from changing a field, so they only matter once there is a model. */
  lockable?: boolean;
  saving: boolean;
  error: string | null;
  relations: DocumentRelation[];
  relationsLoading: boolean;
  relationsBusy: boolean;
  relationsError: string | null;
  /** `base` is what was on screen when it was edited. */
  onSave: (input: ManualOrganizationInput, base: ManualOrganizationInput) => Promise<boolean>;
  /** `incoming` makes the target the one that points at this document. */
  onCreateRelation: (type: DocumentRelationType, targetId: string, incoming?: boolean) => Promise<boolean>;
  onRemoveRelation: (relationId: string) => Promise<boolean>;
  onOpenDocument: (id: string) => void;
  onOpenTrash: () => void;
  onClose: () => void;
}

/** Tags, series, type and relations, edited beside the title. Closing keeps the changes. */
export function DocumentInfoPanel({ document: doc, documents, anchor, folderName, showTitle = false, showTags = true, lockable = true, saving, error, relations, relationsLoading, relationsBusy, relationsError,
  onSave, onCreateRelation, onRemoveRelation, onOpenDocument, onOpenTrash, onClose }: DocumentInfoPanelProps) {
  const displayTitle = useDocumentTitleDisplay();
  // Only what is changed here is kept here; everything else follows the document, which another window may change meanwhile.
  const [left] = useState(() => leftLabels(doc.id));
  const [edit, setEdit] = useState<{ tags?: string[]; base?: readonly string[]; series?: string; seriesLocked?: boolean; type?: DocumentType; typeLocked?: boolean }>(left ? { tags: [...left.tags], base: left.base } : {});
  const change = (next: typeof edit) => setEdit(current => ({ ...current, ...next }));
  const tags = edit.tags ? mergeTagEdit(doc.tags, edit.base!, edit.tags) : doc.tags;
  const setTags = (next: string[]) => change({ base: doc.tags, tags: next });
  const [tagText, setTagText] = useState(left?.text ?? "");
  const stored = organizationOf(doc);
  const series = edit.series ?? stored.seriesName, seriesLocked = edit.seriesLocked ?? stored.seriesLocked;
  const type = edit.type ?? stored.documentType, typeLocked = edit.typeLocked ?? stored.typeLocked;
  const [adding, setAdding] = useState(false);
  const [relationType, setRelationType] = useState<DocumentRelationType>("sequel_of");
  const [query, setQuery] = useState("");
  const [removed, setRemoved] = useState<DocumentRelation | null>(null);
  const [position, setPosition] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const panel = useRef<HTMLElement>(null);
  const tagInput = useRef<HTMLInputElement>(null);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const origin = useRef<Element | null>(null);

  useLayoutEffect(() => {
    const place = () => {
      // Hang below the title, so the name being labelled stays in view.
      const element = anchor(), title = element?.closest(".single-document")?.querySelector(".document-title-row");
      const target = element?.getBoundingClientRect(), width = panel.current?.offsetWidth ?? 360, height = panel.current?.scrollHeight ?? 0;
      const top = Math.max(12, Math.min(((title?.getBoundingClientRect() ?? target)?.bottom ?? 96) + 8, innerHeight - Math.min(height, 420) - 12));
      setPosition({ left: Math.max(12, Math.min(target?.left ?? innerWidth, innerWidth - width - 12)), top, maxHeight: innerHeight - top - 12 });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor]);
  useEffect(() => {
    origin.current = document.activeElement;
    (tagInput.current ?? panel.current?.querySelector("input"))?.focus({ preventScroll: true });
    return () => { if (origin.current instanceof HTMLElement && origin.current.isConnected) origin.current.focus({ preventScroll: true }); };
  }, []);

  const closeAdding = () => { setAdding(false); setQuery(""); requestAnimationFrame(() => addTrigger.current?.focus()); };
  const pending = addTags(tags, tagText), problem = tagProblem(pending);
  const edited: ManualOrganizationInput = { documentId: doc.id, documentType: type, typeLocked, seriesName: series.trim(), seriesLocked, tags: pending };
  const running = useRef<Promise<boolean> | null>(null);
  const commit = (): Promise<boolean> => {
    if (running.current) return running.current;
    if (problem) return Promise.resolve(false);
    if (JSON.stringify(edited) === JSON.stringify(stored)) return Promise.resolve(true);
    running.current = onSave(edited, stored)
      .then(done => { if (done) { setEdit({}); setTagText(""); } return done; }).finally(() => { running.current = null; });
    return running.current;
  };
  const latest = useRef(commit);
  latest.current = commit;
  useEffect(() => { const release = holdLabelEdit({ documentId: doc.id, commit: () => latest.current() }); return () => release(running.current); }, []);
  const leave = (then: () => void = onClose) => { void commit().then(saved => { if (saved) then(); }); };

  useEscapeKey(panel, () => { if (adding) closeAdding(); else leave(); });

  const known = useKnownTags(documents);
  const candidates = useMemo(() => adding ? filterRelationCandidates(documents, doc.id, query, 6, displayTitle) : [], [adding, documents, doc.id, query, displayTitle]);
  const relatedTitle = (relation: DocumentRelation) => {
    const target = documents.find(item => item.id === relation.relatedDocumentId);
    return relation.relatedStatus !== "trashed" && target?.title === relation.relatedTitle ? displayTitle(target) : relation.relatedTitle;
  };
  const lock = (locked: boolean, name: string, set: (value: boolean) => void) => (lockable || locked) && <button type="button" className="icon-button info-lock" aria-pressed={locked}
    aria-label={`锁定${name}`} title={locked ? "已锁定，AI 不会改" : "锁定后 AI 不会改"} disabled={saving} onClick={() => set(!locked)}>
    <Icon name={locked ? "lock" : "unlock"} size={15} /></button>;

  return <div className="info-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) leave(); }}>
    <section ref={panel} className="info-panel" role="dialog" aria-modal="true" aria-label={`整理《${displayTitle(doc)}》`}
      // Transparent, not hidden, before it is placed: a hidden field cannot take the focus.
      style={position ?? { opacity: 0 }}
      >
      {showTitle && <h2>{displayTitle(doc)}</h2>}
      {showTags && <div className="info-row info-row--tags">
        <label htmlFor="info-tags">标签</label>
        <TagField id="info-tags" tags={tags} text={tagText} known={known} disabled={saving} onTags={setTags} onText={setTagText}
          onEmptyEnter={() => leave()} inputRef={tagInput} />
      </div>}
      <div className="info-row">
        <label htmlFor="info-series">系列</label>
        <input id="info-series" value={series} maxLength={80} disabled={saving} placeholder="无" onChange={event => change({ series: event.target.value })} />
        {lock(seriesLocked, "系列", locked => change({ seriesLocked: locked }))}
      </div>
      <div className="info-row">
        <label htmlFor="info-type">类型</label>
        <select id="info-type" value={type} disabled={saving} onChange={event => change({ type: event.target.value as DocumentType })}>
          {DOCUMENT_TYPES.map(option => <option key={option} value={option}>{documentTypeLabel(option)}</option>)}
        </select>
        {lock(typeLocked, "类型", locked => change({ typeLocked: locked }))}
      </div>
      <div className="info-row info-row--relations">
        <span id="info-relations">关系</span>
        <div role="group" aria-labelledby="info-relations">
          {relationsLoading && <span className="info-quiet">正在读取…</span>}
          {relations.map(relation => <div className="info-relation" key={relation.id}>
            <span>{relationDisplayLabel(relation)}</span>
            <button type="button" className="info-relation__open" disabled={relationsBusy} title={relation.relatedStatus === "trashed" ? "在回收站中" : undefined}
              onClick={() => leave(() => relation.relatedStatus === "trashed" ? onOpenTrash() : onOpenDocument(relation.relatedDocumentId))}>
              {relatedTitle(relation)}{relation.relatedStatus === "trashed" && <small>回收站</small>}</button>
            <button type="button" className="icon-button" aria-label={`移除关系：${relationDisplayLabel(relation)}《${relatedTitle(relation)}》`} title="移除关系" disabled={relationsBusy}
              onClick={() => void onRemoveRelation(relation.id).then(done => { if (done) setRemoved(relation); })}><Icon name="close" size={13} /></button>
          </div>)}
          {removed && documents.some(item => item.id === removed.relatedDocumentId) && <div className="info-quiet" role="status">已移除《{relatedTitle(removed)}》
            <button type="button" disabled={relationsBusy}
              onClick={() => void onCreateRelation(removed.relationType, removed.relatedDocumentId, removed.direction === "incoming").then(done => { if (done) setRemoved(null); })}>撤销</button></div>}
          {adding ? <div className="info-add">
            <select aria-label="关系类型" value={relationType} onChange={event => setRelationType(event.target.value as DocumentRelationType)}>
              {DOCUMENT_RELATION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <input autoFocus aria-label="目标文档" placeholder="搜索文档" value={query} onChange={event => setQuery(event.target.value)} />
            <div className="info-add__list">
              {candidates.map(candidate => <button type="button" key={candidate.id}
                disabled={relationsBusy || relationAlreadyExists(relations, doc.id, candidate.id, relationType)}
                onClick={() => void onCreateRelation(relationType, candidate.id).then(done => { if (done) { closeAdding(); setRemoved(null); } })}>{displayTitle(candidate)}<small>{folderName?.(candidate.folderId)}</small></button>)}
              {!candidates.length && <span className="info-quiet">没有匹配的文档</span>}
            </div>
          </div> : <button type="button" ref={addTrigger} className="info-add-trigger" onClick={() => setAdding(true)}><Icon name="plus" size={14} />添加关系</button>}
        </div>
      </div>
      {(problem || error || relationsError) && <div className="ai-inline-error" role="alert">{problem ?? error ?? relationsError}
        {error && <button type="button" onClick={onClose}>放弃更改</button>}</div>}
    </section>
  </div>;
}
