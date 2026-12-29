import { useEffect, useRef, useState } from "react";
import { useEscapeKey } from "../hooks/useEscapeKey";
import type { ThoughtDocument } from "../types";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { Icon } from "./Icon";
import { addTags, TagField, tagProblem } from "./TagField";

const EDIT_TAGS = "thoughtrail:edit-tags";
/** Opens the tag editor on the line above a title. False when that document has no such line on screen. */
export const editTagsInPlace = (documentId: string) => !window.dispatchEvent(new CustomEvent(EDIT_TAGS, { detail: documentId, cancelable: true }));

/** The quiet line beside a title. Each part opens what it describes; tags are edited where they stand. */
export function DocumentLabels({ document, className = "document-meta", folderTrail, onOpenFolder, onOpenHistory, onOrganize, onOpenAlone, onSaveTags, knownTags = [], related, wordCount, labelsHidden = false }: {
  document: Pick<ThoughtDocument, "id" | "updatedAt" | "displayModifiedAt" | "updatedLabel" | "kind" | "seriesName" | "tags" | "isDraft">;
  className?: string;
  /** Folder names from the library root down to this document. */
  folderTrail?: readonly string[];
  onOpenFolder?: () => void;
  onOpenHistory?: () => void;
  /** Series, type and relations. */
  onOrganize?: () => void;
  onOpenAlone?: () => void;
  onSaveTags?: (tags: string[]) => Promise<boolean>;
  knownTags?: readonly string[];
  /** Drafts this one is tied to, one click away. */
  related?: readonly { id: string; label: string; title: string; open: () => void }[];
  wordCount?: number;
  labelsHidden?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const editable = !!onSaveTags && !document.isDraft && !labelsHidden;
  // Commands elsewhere edit the tags here, where they stand, rather than in a second editor.
  useEffect(() => {
    if (!editable) return;
    const edit = (event: Event) => { if ((event as CustomEvent<string>).detail === document.id) { event.preventDefault(); setEditing(true); } };
    window.addEventListener(EDIT_TAGS, edit);
    return () => window.removeEventListener(EDIT_TAGS, edit);
  }, [editable, document.id]);
  const type = !labelsHidden && document.kind !== "未分类" && document.kind, series = !labelsHidden && document.seriesName;
  const kind = !!type || !!series, kindText = <>{type}{series && <>{type && " "}系列 <span>{series}</span></>}</>;
  const tags = labelsHidden ? [] : document.tags;
  return <div className={`${className}${kind || tags.length ? " has-labels" : ""}${editing ? " is-editing" : ""}`}>
    {folderTrail?.length ? <button type="button" className="document-location" title={`${folderTrail.join(" › ")}\n一图流：把这个文件夹连成一页`}
      onClick={onOpenFolder}><Icon name="stack" size={13} />{folderTrail.at(-1)}</button> : null}
    {wordCount !== undefined && <span>{wordCount.toLocaleString()} 字</span>}
    {onOpenHistory && !document.isDraft ? <button type="button" className="document-time" aria-label="历史" title="看历史" onClick={onOpenHistory}><DocumentModifiedTime document={document} /></button>
      : <DocumentModifiedTime document={document} />}
    {kind && (onOrganize ? <button type="button" className="document-labels" title="系列、类型与关系" onClick={onOrganize}>{kindText}</button> : <span>{kindText}</span>)}
    {editing && onSaveTags ? <TagEditor tags={tags} known={knownTags} onSave={onSaveTags} onClose={() => setEditing(false)} onMore={onOrganize} />
      : editable ? <button type="button" className="document-tags" aria-label={tags.length ? "编辑标签" : "添加标签"} title={tags.length ? "编辑标签" : "添加标签"} onClick={() => setEditing(true)}>
        {tags.length ? tags.map(tag => <span key={tag}>#{tag}</span>) : <Icon name="tag" size={13} />}</button>
      : tags.length > 0 && <span className="document-tags">{tags.map(tag => <span key={tag}>#{tag}</span>)}</span>}
    {!editing && related?.slice(0, 2).map(item => <button type="button" key={item.id} className="document-relation" title={`打开《${item.title}》`} onClick={item.open}>
      {item.label} <span>{item.title}</span></button>)}
    {onOpenAlone && <button type="button" aria-label="单独打开" title="单独打开" onMouseDown={event => event.stopPropagation()} onClick={onOpenAlone}><Icon name="page" size={13} /></button>}
  </div>;
}

/** Saves when the writer leaves it, however they leave. */
function TagEditor({ tags: saved, known, onSave, onClose, onMore }: {
  tags: readonly string[]; known: readonly string[]; onSave: (tags: string[]) => Promise<boolean>; onClose: () => void; onMore?: () => void;
}) {
  const [tags, setTags] = useState([...saved]);
  const [text, setText] = useState("");
  const root = useRef<HTMLSpanElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const leaving = useRef(false);
  const pending = addTags(tags, text), problem = tagProblem(pending);
  const latest = useRef(pending);
  latest.current = pending;
  const [origin] = useState(() => globalThis.document.activeElement);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  const commit = async () => latest.current.join("\n") === saved.join("\n") || await onSave(latest.current);
  const leave = async (then?: () => void) => {
    if (leaving.current || problem) return;
    leaving.current = true;
    if (await commit()) { onClose(); then?.(); } else leaving.current = false;
  };
  useEscapeKey(root, () => { void leave(() => { if (origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true }); }); });
  // Switching drafts takes the field away without a blur; what was typed still counts.
  const unsaved = useRef(commit);
  unsaved.current = commit;
  useEffect(() => () => { if (!leaving.current && !tagProblem(latest.current)) void unsaved.current(); }, []);
  return <span ref={root} className="document-tag-editor" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget) && globalThis.document.hasFocus()) void leave();
  }}>
    <TagField tags={tags} text={text} known={known} onTags={setTags} onText={setText} onEmptyEnter={() => void leave()} inputRef={input} />
    {problem && <span className="document-tag-editor__problem" role="alert">{problem}</span>}
    {onMore && <button type="button" className="document-tag-editor__more" onClick={() => void leave(onMore)}>系列与关系…</button>}
  </span>;
}
