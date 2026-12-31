import { useEffect, useRef, useState } from "react";
import { useEscapeKey } from "../hooks/useEscapeKey";
import type { ThoughtDocument } from "../types";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { Icon } from "./Icon";
import { holdLabelEdit, leftLabels } from "../services/labelEdits";
import { addTags, TagField, tagProblem } from "./TagField";
import { documentTypeLabel, UNCATEGORIZED } from "../utils/documentTypes";

const EDIT_TAGS = "thoughtrail:edit-tags";
/** Opens the tag editor on the line above a title. False when that document has no such line on screen. */
export const editTagsInPlace = (documentId: string) => !window.dispatchEvent(new CustomEvent(EDIT_TAGS, { detail: documentId, cancelable: true }));

/** The quiet line beside a title. Each part opens what it describes; tags are edited where they stand. */
export function DocumentLabels({ document, className = "document-meta", folderTrail, onLocate, onOpenFolder, flowNamed = false, onOpenTag, onOpenHistory, onOrganize, onOpenAlone, onSaveTags, knownTags = [], related, wordCount, labelsHidden = false }: {
  document: Pick<ThoughtDocument, "id" | "updatedAt" | "displayModifiedAt" | "updatedLabel" | "kind" | "seriesName" | "tags" | "isDraft">;
  className?: string;
  /** Folder names from the library root down to this document. */
  folderTrail?: readonly string[];
  /** Shows where the draft is in the directory. */
  onLocate?: () => void;
  /** Reads its folder as one page. */
  onOpenFolder?: () => void;
  /** Spells that out while the toolbar has no button for it. */
  flowNamed?: boolean;
  onOpenTag?: (tag: string) => void;
  onOpenHistory?: () => void;
  /** Series, type and relations. */
  onOrganize?: () => void;
  onOpenAlone?: () => void;
  /** `base` is what the tags were when editing began. */
  onSaveTags?: (tags: string[], base: readonly string[]) => Promise<boolean>;
  knownTags?: readonly string[];
  /** Drafts this one is tied to, one click away. */
  related?: readonly { id: string; label: string; title: string; open: () => void }[];
  wordCount?: number;
  labelsHidden?: boolean;
}) {
  const [editing, setEditing] = useState(() => !!onSaveTags && !!leftLabels(document.id));
  const editable = !!onSaveTags && !document.isDraft && !labelsHidden;
  // Commands elsewhere edit the tags here, where they stand, rather than in a second editor.
  useEffect(() => {
    if (!editable) return;
    const edit = (event: Event) => { if ((event as CustomEvent<string>).detail === document.id) { event.preventDefault(); setEditing(true); } };
    window.addEventListener(EDIT_TAGS, edit);
    return () => window.removeEventListener(EDIT_TAGS, edit);
  }, [editable, document.id]);
  const type = !labelsHidden && document.kind !== UNCATEGORIZED && documentTypeLabel(document.kind), series = !labelsHidden && document.seriesName;
  const kind = !!type || !!series, kindText = <>{type}{series && <>{type && " "}系列 <span>{series}</span></>}</>;
  const tags = labelsHidden ? [] : document.tags;
  // Pressing one of these is not opening the card it is on: that would swallow the click.
  return <div className={`${className}${kind || tags.length ? " has-labels" : ""}${editing ? " is-editing" : ""}`}
    onMouseDown={event => { if ((event.target as Element).closest("button")) event.stopPropagation(); }}>
    {folderTrail?.length ? <span className="document-place">
      {onOpenFolder && <button type="button" className="document-flow" aria-label={`用一图流打开「${folderTrail.at(-1)}」`} title={`一图流：把「${folderTrail.at(-1)}」连成一页`} onClick={onOpenFolder}><Icon name="stack" size={15} />{flowNamed && " 一图流"}</button>}
      <button type="button" className="document-location" title={`${folderTrail.join(" › ")}\n在目录里找到它`} onClick={onLocate}>{folderTrail.at(-1)}</button></span> : null}
    {wordCount !== undefined && <span>{wordCount.toLocaleString()} 字</span>}
    {onOpenHistory && !document.isDraft ? <button type="button" className="document-time" aria-label="历史" title="看历史" onClick={onOpenHistory}><DocumentModifiedTime document={document} /></button>
      : <DocumentModifiedTime document={document} />}
    {kind && (onOrganize ? <button type="button" className="document-labels" title="系列、类型与关系" onClick={onOrganize}>{kindText}</button> : <span>{kindText}</span>)}
    {editing && onSaveTags ? <TagEditor documentId={document.id} tags={tags} known={knownTags} onSave={onSaveTags} onClose={() => setEditing(false)} onMore={onOrganize} />
      : editable && !tags.length ? <button type="button" className="document-tags__add" aria-label="添加标签" title="添加标签" onClick={() => setEditing(true)}><Icon name="tag" size={15} /></button>
      : editable ? <span className="document-tags">{tags.map(tag => <button type="button" key={tag} title={`看「${tag}」的文档`} onClick={() => onOpenTag?.(tag)}>#{tag}</button>)}
      </span>
      : tags.length > 0 && <span className="document-tags">{tags.map(tag => <span key={tag}>#{tag}</span>)}</span>}
    {!editing && related?.slice(0, 2).map(item => <button type="button" key={item.id} className="document-relation" title={`打开《${item.title}》`} onClick={item.open}>
      {item.label} <span>{item.title}</span></button>)}
    {editable && !editing && tags.length > 0 && <button type="button" className="document-tags__edit" aria-label="编辑标签" title="编辑标签" onClick={() => setEditing(true)}><Icon name="plus" size={13} /></button>}
    {onOpenAlone && <button type="button" className="document-open-alone" aria-label="单独打开" title="单独打开" onClick={onOpenAlone}><Icon name="page" size={13} /></button>}
  </div>;
}

/** Saves when the writer leaves it, however they leave; until it is saved, or if it cannot be, it stays. */
function TagEditor({ documentId, tags: shown, known, onSave, onClose, onMore }: {
  documentId: string; tags: readonly string[]; known: readonly string[]; onSave: (tags: string[], base: readonly string[]) => Promise<boolean>; onClose: () => void; onMore?: () => void;
}) {
  // What the labels were when editing began, or were last saved as: only the difference is saved, onto whatever they are by then.
  const [left] = useState(() => leftLabels(documentId));
  const base = useRef<readonly string[]>(left?.base ?? [...shown]);
  const [tags, setTags] = useState([...left?.tags ?? shown]);
  const [text, setText] = useState(left?.text ?? "");
  const [saving, setSaving] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = addTags(tags, text), problem = tagProblem(pending);
  const latest = useRef({ tags, text, pending, onSave });
  latest.current = { tags, text, pending, onSave };
  const [origin] = useState(() => globalThis.document.activeElement);
  const refocus = useRef(true);
  useEffect(() => {
    if (saving || !refocus.current) return;
    refocus.current = false;
    input.current?.focus({ preventScroll: true });
  }, [saving]);
  const running = useRef<Promise<boolean> | null>(null);
  const [commit] = useState(() => (): Promise<boolean> => {
    const { pending, onSave } = latest.current;
    if (running.current) return running.current;
    if (pending.join("\n") === base.current.join("\n")) return Promise.resolve(true);
    if (tagProblem(pending)) return Promise.resolve(false);
    setSaving(true);
    running.current = onSave(pending, base.current).catch(() => false).then(done => {
      if (done) base.current = pending; else refocus.current = globalThis.document.activeElement === globalThis.document.body;
      running.current = null; setSaving(false);
      return done;
    });
    return running.current;
  });
  const leave = async (then?: () => void) => { if (await commit()) { onClose(); then?.(); } };
  useEscapeKey(root, () => { void leave(() => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); }); });
  // Leaving the draft, the view or the window waits for this, and a flow keeps the card while it scrolls.
  useEffect(() => {
    const release = holdLabelEdit({ documentId, commit, draft: () => ({ ...latest.current, base: base.current }), show: () => { root.current?.scrollIntoView?.({ block: "nearest" }); input.current?.focus({ preventScroll: true }); } });
    return () => release(commit());
  }, [documentId, commit]);
  return <span ref={root} className="document-tag-editor" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget) && globalThis.document.hasFocus()) void leave();
  }}>
    <TagField tags={tags} text={text} known={known} disabled={saving} onTags={setTags} onText={setText} onEmptyEnter={() => void leave()} inputRef={input} />
    {problem && <span className="document-tag-editor__problem" role="alert">{problem}</span>}
    {onMore && <button type="button" className="document-tag-editor__more" onClick={() => void leave(onMore)}>系列与关系…</button>}
  </span>;
}
