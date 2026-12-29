import { useEffect, useRef } from "react";
import type {
  DocumentSaveStatus,
  EditorRevealRequest,
  ImageAsset,
  ThoughtDocument
} from "../types";
import { DocumentStatistics } from "./DocumentStatistics";
import { DocumentModifiedTime } from "./DocumentModifiedTime";
import { MarkdownEditor } from "./MarkdownEditor";
import { InlineTitleEditor, type TitleEditorSessionProps } from "./InlineTitleEditor";
import { Icon } from "./Icon";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { focusBodyBlankArea } from "../utils/editorFocus";
import { SaveStatusIndicator } from "./SaveStatusIndicator";
import { watchEditorScrollAnchor } from "../utils/editorScrollAnchor";
import { useDocumentTitleDisplay } from "../hooks/useDocumentTitleDisplay";
import { watchDraftScroll } from "../utils/sideDraftEditorSession";

type SingleEditorDocument = Pick<ThoughtDocument, "id" | "title" | "proposedTitle" | "titleLocked" | "titleOrigin" |
  "body" | "viewState" | "createdAt" | "updatedAt" | "displayModifiedAt" | "updatedLabel" |
  "kind" | "seriesName" | "tags" | "isDraft" | "temporaryDraft">;

interface SingleDocumentViewProps {
  document: SingleEditorDocument | null;
  sideDraft?: { id: string; ownerId: string; onFocus: () => void };
  saveStatus?: DocumentSaveStatus;
  persistent?: boolean;
  quickMode?: boolean;
  quickTitleVisible?: boolean;
  temporaryDraftIndicator?: boolean;
  temporaryDraftPath?: string;
  /** Folder names from the library root down to this document. */
  folderTrail?: readonly string[];
  onLocate?: () => void;
  alwaysShowDocumentPath?: boolean;
  aiStatusText?: string | null;
  onEditTitle?: (documentId: string) => void;
  onOpenHistory?: () => void;
  onOrganize?: () => void;
  titleEditor?: TitleEditorSessionProps;
  revealRequest?: EditorRevealRequest | null;
  imageAssets?: readonly ImageAsset[];
  onImportImage?: (file: File) => Promise<ImageAsset>;
  shortcuts?: ShortcutPreferences;
  highlightMatchingSelection?: boolean;
  autoCompletion?: boolean;
  wordCountVisible?: boolean;
  onFontScaleStep?: (direction: -1 | 1) => void;
  onChange: (documentId: string, body: string) => void;
  onViewStateChange?: (
    documentId: string,
    patch: Partial<Pick<ThoughtDocument["viewState"], "anchor" | "head" | "scrollTop" | "scrollAnchor">>
  ) => void;
}

export function SingleDocumentView({
  document,
  sideDraft,
  saveStatus,
  persistent = false,
  quickMode = false,
  quickTitleVisible = true,
  temporaryDraftIndicator = true,
  temporaryDraftPath,
  folderTrail,
  onLocate,
  alwaysShowDocumentPath = false,
  aiStatusText = null,
  onEditTitle,
  onOpenHistory,
  onOrganize,
  titleEditor,
  revealRequest,
  imageAssets,
  onImportImage,
  shortcuts,
  highlightMatchingSelection,
  autoCompletion,
  wordCountVisible = true,
  onFontScaleStep,
  onChange,
  onViewStateChange
}: SingleDocumentViewProps) {
  const displayTitle = useDocumentTitleDisplay();
  const mainRef = useRef<HTMLElement>(null);
  const onViewStateChangeRef = useRef(onViewStateChange);
  onViewStateChangeRef.current = onViewStateChange;

  useEffect(() => {
    if (!document || !mainRef.current) return;
    if (sideDraft) return watchDraftScroll(mainRef.current, document.id, revealRequest?.documentId === document.id);
    return watchEditorScrollAnchor(mainRef.current, {
      documentId: document.id, initial: document.viewState.scrollAnchor, initialScrollTop: document.viewState.scrollTop,
      reveal: revealRequest?.documentId === document.id,
      onChange: (scrollTop, scrollAnchor) => onViewStateChangeRef.current?.(document.id, { scrollTop, scrollAnchor })
    });
  }, [document?.id, revealRequest?.requestId]);

  if (!document) {
    return <div className="empty-state">点击「快速记录」开始写作</div>;
  }

  const showTitle = !quickMode || quickTitleVisible || titleEditor?.editing;
  const title = displayTitle(document);
  const labels = sideDraft ? "" : [document.kind !== "未分类" && document.kind, document.seriesName,
    ...document.tags.map(tag => `#${tag}`)].filter(Boolean).join("  ");
  const Viewport = sideDraft ? "section" : "main";

  return (
    <Viewport
      ref={mainRef}
      className={`single-view${quickMode ? " single-view--quick" : ""}${sideDraft ? " side-draft-content" : ""}`}
      aria-label={sideDraft ? (quickMode ? "侧稿快速记录" : "侧稿单篇编辑") : (quickMode ? "快速想法记录" : "单篇编辑")}
      data-side-draft-id={sideDraft?.id}
      data-side-owner-id={sideDraft?.ownerId}
      data-editor-viewport={sideDraft ? "" : undefined}
      onMouseDown={focusBodyBlankArea}
    >
      <article className={`single-document${quickMode ? " single-document--quick" : ""}`}>
        {!quickMode && (
          <div className="document-meta">
            {folderTrail?.length ? <button type="button" className="document-location" title={`在目录中定位：${folderTrail.join(" › ")}`}
              onClick={onLocate}>{folderTrail.at(-1)}</button> : null}
            {onOpenHistory && !document.isDraft ? <button type="button" aria-label="历史" onClick={onOpenHistory}><DocumentModifiedTime document={document} /></button>
              : <DocumentModifiedTime document={document} />}
            {!onOrganize && labels && <span>{labels}</span>}
            {onOrganize && !document.isDraft && <button type="button" className="document-labels" aria-label="整理类型、系列和标签" title="整理类型、系列和标签" onClick={onOrganize}>
              {labels || <Icon name="tag" size={13} />}
            </button>}
          </div>
        )}
        {showTitle && (
          <div className="document-title-row">
            <InlineTitleEditor
              key={document.id}
              currentTitle={title}
              saving={false}
              onSave={() => undefined}
              onCancel={() => undefined}
              {...titleEditor}
              editing={Boolean(titleEditor?.editing && !document.isDraft)}
              onStart={() => {
                if (!document.isDraft) onEditTitle?.(document.id);
              }}
            />
          </div>
        )}
        <MarkdownEditor
          key={`single-editor-${document.id}`}
          value={document.body}
          onChange={(body) => onChange(document.id, body)}
          onFocus={sideDraft?.onFocus}
          documentId={document.id}
          selection={document.viewState}
          revealSelection={revealRequest}
          imageAssets={imageAssets}
          onImportImage={onImportImage}
          shortcuts={shortcuts}
          highlightMatchingSelection={highlightMatchingSelection}
          autoCompletion={autoCompletion}
          onFontScaleStep={onFontScaleStep}
          onSelectionChange={({ anchor, head }) =>
            onViewStateChange?.(document.id, { anchor, head })
          }
          ariaLabel={sideDraft ? `${title}侧稿编辑区` : `${title} 正文`}
        />
      </article>
      <footer className={`statusbar${quickMode ? " statusbar--quick" : ""}`}>
        {persistent && <SaveStatusIndicator status={saveStatus} />}
        {(alwaysShowDocumentPath || temporaryDraftIndicator && document.temporaryDraft) && temporaryDraftPath && <span
          className="temporary-draft-path" title={temporaryDraftPath}
        >{temporaryDraftPath}</span>}
        {aiStatusText && <span className="single-ai-status" role="status">{aiStatusText}</span>}
        {wordCountVisible && <div className="editor-word-count"><DocumentStatistics document={document} /></div>}
      </footer>
    </Viewport>
  );
}
