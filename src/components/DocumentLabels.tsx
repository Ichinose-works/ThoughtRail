import type { ThoughtDocument } from "../types";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { Icon } from "./Icon";

/** The quiet line beside a title. Each part opens what it describes: the folder, the history, the labels. */
export function DocumentLabels({ document, className = "document-meta", folderTrail, onLocate, onOpenHistory, onOrganize, onOpenAlone, related, wordCount, labelsHidden = false }: {
  document: Pick<ThoughtDocument, "updatedAt" | "displayModifiedAt" | "updatedLabel" | "kind" | "seriesName" | "tags" | "isDraft">;
  className?: string;
  /** Folder names from the library root down to this document. */
  folderTrail?: readonly string[];
  onLocate?: () => void;
  onOpenHistory?: () => void;
  onOrganize?: () => void;
  onOpenAlone?: () => void;
  /** Drafts this one is tied to, one click away. */
  related?: readonly { id: string; label: string; title: string; open: () => void }[];
  wordCount?: number;
  labelsHidden?: boolean;
}) {
  const labels = labelsHidden ? "" : [document.kind !== "未分类" && document.kind, document.seriesName,
    ...document.tags.map(tag => `#${tag}`)].filter(Boolean).join("  ");
  return <div className={`${className}${labels ? " has-labels" : ""}`}>
    {folderTrail?.length ? <button type="button" className="document-location" title={`${folderTrail.join(" › ")}\n把这个文件夹连成一页`}
      onClick={onLocate}>{folderTrail.at(-1)}</button> : null}
    {wordCount !== undefined && <span>{wordCount.toLocaleString()} 字</span>}
    {onOpenHistory && !document.isDraft ? <button type="button" aria-label="历史" onClick={onOpenHistory}><DocumentModifiedTime document={document} /></button>
      : <DocumentModifiedTime document={document} />}
    {onOrganize && !document.isDraft ? <button type="button" className="document-labels" data-info-trigger="" aria-label="标签与关系" title="标签、系列、类型与关系" onClick={onOrganize}>
      {labels || <Icon name="tag" size={13} />}</button> : labels && <span>{labels}</span>}
    {related?.slice(0, 2).map(item => <button type="button" key={item.id} className="document-relation" title={`${item.label}《${item.title}》`} onClick={item.open}>
      {item.label} <span>{item.title}</span></button>)}
    {onOpenAlone && <button type="button" aria-label="单独打开" title="单独打开" onMouseDown={event => event.stopPropagation()} onClick={onOpenAlone}><Icon name="page" size={13} /></button>}
  </div>;
}
