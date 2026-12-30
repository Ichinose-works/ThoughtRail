import { useEffect, useMemo, useRef, useState } from "react";
import type {
  DocumentSaveStatus,
  EditorRevealRequest,
  ImageAsset,
  ThoughtDocument
} from "../types";
import { DocumentStatistics } from "./DocumentStatistics";
import { DocumentLabels } from "./DocumentLabels";
import { MarkdownEditor } from "./MarkdownEditor";
import { InlineTitleEditor, type TitleEditorSessionProps } from "./InlineTitleEditor";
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
  onOpenFolder?: () => void;
  flowNamed?: boolean;
  onLocate?: () => void;
  onOpenTag?: (tag: string) => void;
  alwaysShowDocumentPath?: boolean;
  aiStatusText?: string | null;
  onEditTitle?: (documentId: string) => void;
  onOpenHistory?: () => void;
  onOrganize?: () => void;
  related?: Parameters<typeof DocumentLabels>[0]["related"];
  onSaveTags?: (tags: string[], base: readonly string[]) => Promise<boolean>;
  knownTags?: readonly string[];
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
  onOpenFolder,
  flowNamed,
  onLocate,
  onOpenTag,
  alwaysShowDocumentPath = false,
  aiStatusText = null,
  onEditTitle,
  onOpenHistory,
  onOrganize,
  related,
  onSaveTags,
  knownTags,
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

  // A reopened draft remembers where the caret was, not a selection anyone can see; only one made here is counted.
  const [selectedIn, setSelectedIn] = useState<string | null>(null);
  useEffect(() => setSelectedIn(null), [document?.id]);
  const counted = useMemo(() => !document || selectedIn === document.id ? document
    : { ...document, viewState: { ...document.viewState, anchor: document.viewState.head } }, [document, selectedIn]);

  if (!document) {
    return <div className="empty-state">尚未打开文档</div>;
  }

  const showTitle = !quickMode || quickTitleVisible || titleEditor?.editing;
  const title = displayTitle(document);
  const Viewport = sideDraft ? "section" : "main";

  return (
    <Viewport
      ref={mainRef}
      className={`single-view${quickMode ? " single-view--quick" : ""}${sideDraft ? " side-draft-content" : ""}`}
      aria-label={sideDraft ? (quickMode ? "侧稿快速记录" : "侧稿单篇编辑") : (quickMode ? "专注写作" : "单篇编辑")}
      data-side-draft-id={sideDraft?.id}
      data-side-owner-id={sideDraft?.ownerId}
      data-editor-viewport={sideDraft ? "" : undefined}
      onMouseDown={focusBodyBlankArea}
    >
      <article className={`single-document${quickMode ? " single-document--quick" : ""}`}>
        {!quickMode && (
          <DocumentLabels key={document.id} document={document} folderTrail={folderTrail} onOpenFolder={onOpenFolder} flowNamed={flowNamed} onLocate={onLocate} onOpenTag={onOpenTag} labelsHidden={!!sideDraft}
            onOpenHistory={onOpenHistory} onOrganize={onOrganize} onSaveTags={onSaveTags} knownTags={knownTags} related={related} />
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
          onSelectionChange={({ anchor, head }) => {
            setSelectedIn(document.id);
            onViewStateChange?.(document.id, { anchor, head });
          }}
          ariaLabel={sideDraft ? `${title}侧稿编辑区` : `${title} 正文`}
        />
      </article>
      <footer className={`statusbar${quickMode ? " statusbar--quick" : ""}`}>
        {/* The main page says once, at the bottom left, that saving is on; a side draft speaks up only when it fails. */}
        {persistent && (!sideDraft || saveStatus) && <SaveStatusIndicator status={saveStatus} />}
        {(alwaysShowDocumentPath || temporaryDraftIndicator && document.temporaryDraft) && temporaryDraftPath && <span
          className="temporary-draft-path" title={temporaryDraftPath}
        >{temporaryDraftPath}</span>}
        {aiStatusText && <span className="single-ai-status" role="status">{aiStatusText}</span>}
        {wordCountVisible && <div className="editor-word-count"><DocumentStatistics document={counted ?? document} /></div>}
      </footer>
    </Viewport>
  );
}
