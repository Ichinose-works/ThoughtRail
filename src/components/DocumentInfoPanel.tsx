import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import type { DocumentRelation, DocumentRelationType, DocumentType, ManualOrganizationInput, ThoughtDocument } from "../types";
import { DOCUMENT_RELATION_OPTIONS, filterRelationCandidates, relationAlreadyExists, relationDisplayLabel } from "../utils/documentRelations";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { Icon } from "./Icon";

const DOCUMENT_TYPES: DocumentType[] = ["未分类", "独立原创故事", "二次创作", "续作", "灵感碎片", "资料"];
const MAX_TAGS = 30, MAX_TAG_LENGTH = 40;

/** Adds what was typed or pasted; commas and line breaks separate tags. */
export function addTags(current: readonly string[], text: string): string[] {
  const tags = [...current], seen = new Set(current.map(tag => tag.toLocaleLowerCase()));
  for (const item of text.split(/[\n,，、]/u)) {
    const tag = item.trim().replace(/^#+/u, "").trim(), key = tag.toLocaleLowerCase();
    if (!tag || seen.has(key)) continue;
    seen.add(key); tags.push(tag);
  }
  return tags;
}

export interface DocumentInfoPanelProps {
  document: ThoughtDocument;
  documents: ThoughtDocument[];
  /** Finds what the panel hangs from; it may move while the panel is open. */
  anchor: () => Element | null;
  /** A place on the page itself. The text moves down for it and stays readable and editable. */
  slot?: Element | null;
  /** Names a document's folder, to tell drafts with the same title apart. */
  folderName?: (folderId: string) => string | undefined;
  showTitle?: boolean;
  saving: boolean;
  error: string | null;
  relations: DocumentRelation[];
  relationsLoading: boolean;
  relationsBusy: boolean;
  relationsError: string | null;
  onSave: (input: ManualOrganizationInput) => Promise<boolean>;
  /** `incoming` makes the target the one that points at this document. */
  onCreateRelation: (type: DocumentRelationType, targetId: string, incoming?: boolean) => Promise<boolean>;
  onRemoveRelation: (relationId: string) => Promise<boolean>;
  onOpenDocument: (id: string) => void;
  onOpenTrash: () => void;
  onClose: () => void;
}

/** Tags, series, type and relations, edited under the title. Closing keeps the changes. */
export function DocumentInfoPanel({ document: doc, documents, anchor, slot = null, folderName, showTitle = false, saving, error, relations, relationsLoading, relationsBusy, relationsError,
  onSave, onCreateRelation, onRemoveRelation, onOpenDocument, onOpenTrash, onClose }: DocumentInfoPanelProps) {
  const displayTitle = useDocumentTitleDisplay();
  const [tags, setTags] = useState<string[]>(doc.tags);
  const [tagText, setTagText] = useState("");
  const [series, setSeries] = useState(doc.seriesName ?? "");
  const [seriesLocked, setSeriesLocked] = useState(doc.seriesLocked ?? false);
  const [type, setType] = useState<DocumentType>(DOCUMENT_TYPES.includes(doc.kind as DocumentType) ? doc.kind as DocumentType : "未分类");
  const [typeLocked, setTypeLocked] = useState(doc.typeLocked ?? false);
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
    if (slot) return;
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
  }, [anchor, slot]);
  useEffect(() => {
    origin.current = document.activeElement;
    tagInput.current?.focus({ preventScroll: true });
    return () => { if (origin.current instanceof HTMLElement && origin.current.isConnected) origin.current.focus({ preventScroll: true }); };
  }, []);

  const closeAdding = () => { setAdding(false); setQuery(""); requestAnimationFrame(() => addTrigger.current?.focus()); };
  const pending = addTags(tags, tagText);
  const problem = pending.length > MAX_TAGS ? `最多 ${MAX_TAGS} 个标签`
    : pending.some(tag => Array.from(tag).length > MAX_TAG_LENGTH) ? `每个标签最多 ${MAX_TAG_LENGTH} 个字` : null;
  const [touched, setTouched] = useState(false);
  const settled = useRef(false);
  const touch = () => { settled.current = false; setTouched(true); };
  // On the page the document can change elsewhere while the panel is open; follow it until something is edited here.
  useEffect(() => {
    if (touched) return;
    setTags(doc.tags); setSeries(doc.seriesName ?? ""); setSeriesLocked(doc.seriesLocked ?? false); setTypeLocked(doc.typeLocked ?? false);
    setType(DOCUMENT_TYPES.includes(doc.kind as DocumentType) ? doc.kind as DocumentType : "未分类");
  }, [touched, doc.tags, doc.seriesName, doc.seriesLocked, doc.kind, doc.typeLocked]);
  const changed = touched && (pending.join("\n") !== doc.tags.join("\n") || series.trim() !== (doc.seriesName ?? "") || seriesLocked !== (doc.seriesLocked ?? false) ||
    type !== doc.kind && !(type === "未分类" && !DOCUMENT_TYPES.includes(doc.kind as DocumentType)) || typeLocked !== (doc.typeLocked ?? false));
  const commit = async () => {
    if (saving || problem) return false;
    if (!changed) return true;
    const saved = await onSave({ documentId: doc.id, documentType: type, typeLocked, seriesName: series, seriesLocked, tags: pending });
    settled.current = saved;
    return saved;
  };
  // Leaving the document by any other way still keeps what was typed.
  const unsaved = useRef<(() => void) | null>(null);
  unsaved.current = changed && !problem ? () => void onSave({ documentId: doc.id, documentType: type, typeLocked, seriesName: series, seriesLocked, tags: pending }) : null;
  useEffect(() => () => { if (!settled.current) unsaved.current?.(); }, []);
  const leave = (then: () => void = onClose) => { void commit().then(saved => { if (saved) then(); }); };

  useEscapeKey(panel, () => { if (adding) closeAdding(); else leave(); });
  const leaveRef = useRef(leave);
  leaveRef.current = leave;
  useEffect(() => {
    if (!slot) return;
    // After the click has done its work: the text moves back up once the panel is gone.
    const outside = (event: MouseEvent) => {
      const target = event.target as Element | null;
      if (target?.isConnected && !panel.current?.contains(target) && !target.closest('[data-info-trigger], [role="dialog"], [role="menu"]')) leaveRef.current();
    };
    window.addEventListener("click", outside);
    return () => window.removeEventListener("click", outside);
  }, [slot]);

  const known = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of documents) for (const tag of item.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
  }, [documents]);
  const needle = tagText.trim().replace(/^#+/u, "").toLocaleLowerCase();
  const taken = new Set(tags.map(tag => tag.toLocaleLowerCase()));
  const suggestions = needle ? known.filter(tag => !taken.has(tag.toLocaleLowerCase()) && tag.toLocaleLowerCase().includes(needle) &&
    tag.toLocaleLowerCase() !== needle).slice(0, 5) : [];
  const candidates = useMemo(() => adding ? filterRelationCandidates(documents, doc.id, query, 6, displayTitle) : [], [adding, documents, doc.id, query, displayTitle]);
  const relatedTitle = (relation: DocumentRelation) => {
    const target = documents.find(item => item.id === relation.relatedDocumentId);
    return relation.relatedStatus !== "trashed" && target?.title === relation.relatedTitle ? displayTitle(target) : relation.relatedTitle;
  };
  const take = (text: string) => { touch(); setTags(current => addTags(current, text)); setTagText(""); tagInput.current?.focus(); };
  const lock = (locked: boolean, name: string, set: (value: boolean) => void) => <button type="button" className="icon-button info-lock" aria-pressed={locked}
    aria-label={`锁定${name}`} title={locked ? "已锁定，AI 不会改" : "锁定后 AI 不会改"} disabled={saving} onClick={() => { touch(); set(!locked); }}>
    <Icon name={locked ? "lock" : "unlock"} size={15} /></button>;

  const fields = <section ref={panel} className={`info-panel${slot ? " info-panel--page" : ""}`} role={slot ? "group" : "dialog"} aria-modal={slot ? undefined : "true"}
      aria-label={`整理《${displayTitle(doc)}》`}
      // Transparent, not hidden, before it is placed: a hidden field cannot take the focus.
      style={slot ? undefined : position ?? { opacity: 0 }}
      >
      {showTitle && <h2>{displayTitle(doc)}</h2>}
      <div className="info-row info-row--tags">
        <label htmlFor="info-tags">标签</label>
        <div className="info-tags" onMouseDown={event => { if (event.target === event.currentTarget) { event.preventDefault(); tagInput.current?.focus(); } }}>
          {tags.map(tag => <span className="info-tag" key={tag}>#{tag}<button type="button" aria-label={`移除标签 ${tag}`} disabled={saving}
            onClick={() => { touch(); setTags(tags.filter(item => item !== tag)); }}><Icon name="close" size={11} /></button></span>)}
          <input ref={tagInput} id="info-tags" value={tagText} disabled={saving} placeholder={tags.length ? "＋" : "添加标签"} aria-invalid={!!problem}
            onChange={event => { const text = event.target.value; touch(); if (/[,，、\n]/u.test(text) && !(event.nativeEvent as InputEvent).isComposing) take(text); else setTagText(text); }}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") { event.preventDefault(); if (tagText.trim()) take(tagText); else leave(); }
              if (event.key === "Backspace" && !tagText && tags.length) { event.preventDefault(); touch(); setTags(tags.slice(0, -1)); }
            }} />
        </div>
      </div>
      {suggestions.length > 0 && <div className="info-suggestions" aria-label="已有标签">{suggestions.map(tag =>
        <button type="button" key={tag} onClick={() => take(tag)}>#{tag}</button>)}</div>}
      <div className="info-row">
        <label htmlFor="info-series">系列</label>
        <input id="info-series" value={series} maxLength={80} disabled={saving} placeholder="无" onChange={event => { touch(); setSeries(event.target.value); }} />
        {lock(seriesLocked, "系列", setSeriesLocked)}
      </div>
      <div className="info-row">
        <label htmlFor="info-type">类型</label>
        <select id="info-type" value={type} disabled={saving} onChange={event => { touch(); setType(event.target.value as DocumentType); }}>
          {DOCUMENT_TYPES.map(option => <option key={option}>{option}</option>)}
        </select>
        {lock(typeLocked, "类型", setTypeLocked)}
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
          {removed && <div className="info-quiet" role="status">已移除《{relatedTitle(removed)}》
            {removed.relatedStatus !== "trashed" && <button type="button" disabled={relationsBusy}
              onClick={() => void onCreateRelation(removed.relationType, removed.relatedDocumentId, removed.direction === "incoming").then(done => { if (done) setRemoved(null); })}>撤销</button>}</div>}
          {adding ? <div className="info-add">
            <select aria-label="关系类型" value={relationType} onChange={event => setRelationType(event.target.value as DocumentRelationType)}>
              {DOCUMENT_RELATION_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <input autoFocus aria-label="目标文档" placeholder="搜索文稿" value={query} onChange={event => setQuery(event.target.value)} />
            <div className="info-add__list">
              {candidates.map(candidate => <button type="button" key={candidate.id}
                disabled={relationsBusy || relationAlreadyExists(relations, doc.id, candidate.id, relationType)}
                onClick={() => void onCreateRelation(relationType, candidate.id).then(done => { if (done) { closeAdding(); setRemoved(null); } })}>{displayTitle(candidate)}<small>{folderName?.(candidate.folderId)}</small></button>)}
              {!candidates.length && <span className="info-quiet">没有匹配的文稿</span>}
            </div>
          </div> : <button type="button" ref={addTrigger} className="info-add-trigger" onClick={() => setAdding(true)}><Icon name="plus" size={14} />添加关系</button>}
        </div>
      </div>
      {(problem || error || relationsError) && <div className="ai-inline-error" role="alert">{problem ?? error ?? relationsError}
        {error && <button type="button" onClick={() => { settled.current = true; onClose(); }}>放弃更改</button>}</div>}
    </section>;
  return slot ? createPortal(fields, slot)
    : <div className="info-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) leave(); }}>{fields}</div>;
}
