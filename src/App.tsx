import type { ManualAcceptance } from "./dev/manualAcceptance";
import type { StartupWindowOptions } from "./utils/startupPresentation";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { DocumentTabs } from "./components/DocumentTabs";
import { EditorDisplayDialog } from "./components/EditorDisplayDialog";
import { FileReferenceDialog } from "./components/FileReferenceDialog";
import { ImageViewer } from "./components/ImageViewer";
import { ResourceObjectMenu } from "./components/ResourceObjectMenu";
import { FlowView } from "./components/FlowView";
import { Sidebar } from "./components/Sidebar";
import { SidebarResizeHandle } from "./components/SidebarResizeHandle";
import { SingleDocumentView } from "./components/SingleDocumentView";
import { LibraryStartupGate } from "./components/LibraryStartupGate";
import { WindowLoading } from "./components/WindowLoading";
import { FolderStartupGate } from "./components/FolderStartupGate";
import { buildMockDocuments, mockFolders } from "./data/mock";
import { DesktopApp } from "./DesktopApp";
import { startupWindowOptions } from "./services/launchRequests";
import { initializeWindowSession, recoverBodiesForLibrary, type WindowSessionPayload } from "./services/windowSessions";
import { isTauriRuntime } from "./services/vault";
import {
  currentWindowLabel,
  parseWorkspaceWindowLabel,
  parseWorkspaceWindowRequest,
  shouldCreateBlankWorkspaceDocument
} from "./services/windowing";
import type { DatasetSize, ViewMode } from "./types";
import {
  editorDisplayCssVariables,
  customImagePreviewPercent,
  loadEditorDisplayPreferences,
  persistEditorDisplayPreferences
} from "./utils/editorDisplayPreferences";
import { ROOT_FOLDER_ID, ROOT_FOLDER_LABEL } from "./utils/library";
import {
  loadSidebarWidth,
  persistSidebarWidth
} from "./utils/sidebarWidthPreferences";
import {
  loadThemePreferences,
  persistThemePreferences,
  themeCssVariables
} from "./utils/themePreferences";
import { untranslated } from "./i18n/runtime";

const datasetOptions: DatasetSize[] = [400, 1000, 10000];

export function PrototypeApp() {
  const [datasetSize, setDatasetSize] = useState<DatasetSize>(400);
  const baseDocuments = useMemo(() => buildMockDocuments(datasetSize), [datasetSize]);
  const [bodyOverrides, setBodyOverrides] = useState<Map<string, string>>(() => new Map());
  const documents = useMemo(
    () =>
      baseDocuments.map((document) => ({
        ...document,
        body: bodyOverrides.get(document.id) ?? document.body
      })),
    [baseDocuments, bodyOverrides]
  );
  const documentMap = useMemo(
    () => new Map(documents.map((document) => [document.id, document])),
    [documents]
  );

  const [sidebarHidden, setSidebarHidden] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth);
  const [viewMode, setViewMode] = useState<ViewMode>("single");
  const [editorDisplayPreferences, setEditorDisplayPreferences] = useState(
    loadEditorDisplayPreferences
  );
  const [themePreferences, setThemePreferences] = useState(loadThemePreferences);
  const [editorDisplayOpen, setEditorDisplayOpen] = useState(false);
  const [activeFolderId, setActiveFolderId] = useState("inbox");
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [pinnedIds, setPinnedIds] = useState<string[]>([]);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [previewGuideHeld, setPreviewGuideHeld] = useState(false);
  const peekOriginRef = useRef<string | null>(null);

  const folderDocuments = useMemo(
    () =>
      documents.filter((document) => document.folderId === activeFolderId),
    [activeFolderId, documents]
  );

  const activeDocument = activeDocumentId ? documentMap.get(activeDocumentId) ?? null : null;
  const quickIdeaMode = viewMode === "single" && editorDisplayPreferences.quickIdeaMode;
  const activeFolderName =
    activeFolderId === ROOT_FOLDER_ID
      ? ROOT_FOLDER_LABEL
      : mockFolders.find((folder) => folder.id === activeFolderId)?.name ?? "当前文件夹";

  useEffect(() => {
    const firstDocument = baseDocuments[0];
    setBodyOverrides(new Map());
    setActiveFolderId(firstDocument?.folderId ?? "inbox");
    setPreviewId(firstDocument?.id ?? null);
    setActiveDocumentId(firstDocument?.id ?? null);
    setPinnedIds([]);
  }, [baseDocuments]);

  useEffect(() => {
    persistEditorDisplayPreferences(editorDisplayPreferences);
  }, [editorDisplayPreferences]);

  useEffect(() => {
    persistThemePreferences(themePreferences);
  }, [themePreferences]);

  useEffect(() => {
    if (editorDisplayPreferences.multiTabEnabled || !activeDocumentId) return;
    setPreviewId(activeDocumentId);
  }, [activeDocumentId, editorDisplayPreferences.multiTabEnabled]);

  const endPeek = useCallback(() => {
    setPreviewGuideHeld(false);
    if (peekOriginRef.current) {
      setActiveDocumentId(peekOriginRef.current);
      peekOriginRef.current = null;
    }
  }, []);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Alt" || event.repeat) return;
      event.preventDefault();
      setPreviewGuideHeld(true);
    }

    function handleKeyUp(event: KeyboardEvent) {
      if (event.key === "Alt") endPeek();
    }

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    window.addEventListener("blur", endPeek);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
      window.removeEventListener("blur", endPeek);
    };
  }, [endPeek]);

  const updateBody = useCallback((documentId: string, body: string) => {
    setBodyOverrides((current) => {
      const next = new Map(current);
      next.set(documentId, body);
      return next;
    });
  }, []);

  function previewDocument(documentId: string) {
    setPreviewId(documentId);
    setActiveDocumentId(documentId);
  }

  function keepPreviewTab(documentId: string) {
    setPinnedIds((current) =>
      current.includes(documentId) ? current : [...current, documentId]
    );
    setPreviewId((current) => (current === documentId ? null : current));
  }

  function pinDocument(documentId: string) {
    if (!editorDisplayPreferences.multiTabEnabled) {
      previewDocument(documentId);
      return;
    }
    keepPreviewTab(documentId);
    setActiveDocumentId(documentId);
  }

  function closePinnedDocument(documentId: string) {
    setPinnedIds((current) => current.filter((id) => id !== documentId));
    if (activeDocumentId === documentId) {
      const fallback = previewId ?? pinnedIds.find((id) => id !== documentId) ?? null;
      setActiveDocumentId(fallback);
    }
  }

  function changeFolder(folderId: string) {
    setActiveFolderId(folderId);
  }

  function peekDocument(documentId: string) {
    if (!peekOriginRef.current) peekOriginRef.current = activeDocumentId;
    setActiveDocumentId(documentId);
  }

  function activateFromFlow(documentId: string) {
    setActiveDocumentId(documentId);
    setPreviewId(documentId);
  }

  function toggleQuickIdeaMode() {
    setEditorDisplayPreferences((current) => ({
      ...current,
      quickIdeaMode: !current.quickIdeaMode
    }));
  }

  function toggleMultiTabMode() {
    if (editorDisplayPreferences.multiTabEnabled) setPinnedIds([]);
    setEditorDisplayPreferences((current) => ({
      ...current,
      multiTabEnabled: !current.multiTabEnabled
    }));
  }

  return (
    <div
      className={`app-shell${sidebarHidden ? " app-shell--sidebar-hidden" : ""}${quickIdeaMode ? " app-shell--quick" : ""}`}
      data-view={viewMode}
      style={{
        ...editorDisplayCssVariables(editorDisplayPreferences),
        ...themeCssVariables(themePreferences),
        "--sidebar-width": `${sidebarWidth}px`
      } as CSSProperties}
    >
      {!sidebarHidden && (
        <Sidebar
          documents={documents}
          folders={mockFolders}
          activeFolderId={activeFolderId}
          activeDocumentId={activeDocumentId}
          previewGuideHeld={previewGuideHeld}
          multiTabEnabled={editorDisplayPreferences.multiTabEnabled}
          onFolderChange={changeFolder}
          onPreview={previewDocument}
          onPin={pinDocument}
          onPeek={peekDocument}
        />
      )}
      {!sidebarHidden && (
        <SidebarResizeHandle
          width={sidebarWidth}
          onChange={setSidebarWidth}
          onCommit={(width) => setSidebarWidth(persistSidebarWidth(width))}
        />
      )}

      <section className="workspace">
        <header className={`workspace-toolbar${quickIdeaMode ? " workspace-toolbar--quick" : ""}${quickIdeaMode && !editorDisplayPreferences.quickIdeaTopDividerVisible ? " workspace-toolbar--no-divider" : ""}`}>
          <button
            type="button"
            className="icon-button"
            aria-label={sidebarHidden ? "显示目录" : "隐藏目录"}
            onClick={() => setSidebarHidden((current) => !current)}
          >
            <span className="sidebar-toggle-glyph" aria-hidden="true" />
          </button>

          <div className="view-switch" role="group" aria-label="视图模式">
            <button
              type="button"
              className={viewMode === "single" ? "is-active" : ""}
              aria-pressed={viewMode === "single"}
              onClick={() => setViewMode("single")}
            >
              单篇
            </button>
            <button
              type="button"
              className={viewMode === "flow" ? "is-active" : ""}
              aria-pressed={viewMode === "flow"}
              onClick={() => setViewMode("flow")}
            >
              一图流
            </button>
          </div>

          {viewMode === "single" && (
            <div className="single-mode-controls" role="group" aria-label="单篇显示设置">
              <button
                type="button"
                className={`single-view-toggle${quickIdeaMode ? " is-active single-view-toggle--return" : ""}`}
                aria-pressed={quickIdeaMode}
                aria-label={quickIdeaMode ? "返回标准视图" : undefined}
                title={quickIdeaMode ? "返回标准视图" : undefined}
                onClick={toggleQuickIdeaMode}
              >
                {quickIdeaMode ? <span aria-hidden="true">⤢</span> : "快速记录模式"}
              </button>
              {!quickIdeaMode && (
                <button
                  type="button"
                  className="single-tabs-toggle"
                  aria-pressed={editorDisplayPreferences.multiTabEnabled}
                  onClick={toggleMultiTabMode}
                >
                  多标签：{editorDisplayPreferences.multiTabEnabled ? "开" : "关"}
                </button>
              )}
            </div>
          )}
          {viewMode === "flow" ? (
            <strong className="toolbar-spacer">{activeFolderName}</strong>
          ) : (
            <div className="toolbar-spacer" />
          )}

          <button
            type="button"
            className="text-action editor-display-action"
            title="调整单篇与一图流共用的正文字号和字体"
            onClick={() => setEditorDisplayOpen(true)}
          >
            正文 {Math.round(editorDisplayPreferences.fontScale * 100)}%
          </button>

          <button type="button" className="text-action" disabled>
            ✦ 生成标题
          </button>
          <button type="button" className="text-action" disabled>
            润色
          </button>

          <label className="dataset-picker">
            <span>模拟规模</span>
            <select
              value={datasetSize}
              onChange={(event) => setDatasetSize(Number(event.target.value) as DatasetSize)}
            >
              {datasetOptions.map((option) => (
                <option key={option} value={option}>
                  {option.toLocaleString()} 篇
                </option>
              ))}
            </select>
          </label>
        </header>

        {viewMode === "single" ? (
          <>
            <DocumentTabs
              onPinPreview={keepPreviewTab}
              documentMap={documentMap}
              previewId={previewId}
              pinnedIds={pinnedIds}
              activeId={activeDocumentId}
              hidden={quickIdeaMode || !editorDisplayPreferences.multiTabEnabled}
              onActivate={setActiveDocumentId}
              onClosePinned={closePinnedDocument}
            />
            <SingleDocumentView
              wordCountVisible={editorDisplayPreferences.wordCountVisible !== false}
              document={activeDocument}
              quickMode={quickIdeaMode}
              quickTitleVisible={editorDisplayPreferences.quickIdeaTitleVisible}
              onChange={updateBody}
            />
          </>
        ) : (
          <FlowView
            imagePreviewHeightPercent={customImagePreviewPercent(editorDisplayPreferences)}
            wordCountVisible={editorDisplayPreferences.wordCountVisible !== false}
            documents={folderDocuments}
            viewKey={activeFolderId}
            activeDocumentId={activeDocumentId}
            onActivate={activateFromFlow}
            onViewportChange={activateFromFlow}
            onChange={updateBody}
          />
        )}
      </section>
      <ResourceObjectMenu />
      <FileReferenceDialog />
      <ImageViewer />
      {editorDisplayOpen && (
        <EditorDisplayDialog
          preferences={editorDisplayPreferences}
          themePreferences={themePreferences}
          onChange={setEditorDisplayPreferences}
          onThemeChange={setThemePreferences}
          onClose={() => setEditorDisplayOpen(false)}
        />
      )}
    </div>
  );
}

function WindowSessionGate({ libraryId, children }: { libraryId: string;
  children: (payload: WindowSessionPayload | null, manual: ManualAcceptance | null) => React.ReactNode }) {
  const [result, setResult] = useState<{ payload: WindowSessionPayload | null; manual: ManualAcceptance | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      recoverBodiesForLibrary(libraryId),
      import.meta.env.MODE === "manual-acceptance" ? import("./dev/manualAcceptance").then(m => m.loadManualAcceptance()) : null
    ]).then(([payload, manual]) => {
      if (cancelled) return;
      const reopen = manual && sessionStorage.getItem("thoughtrail.acceptance.openHome") === manual.vaultId;
      if (reopen) sessionStorage.removeItem("thoughtrail.acceptance.openHome");
      setResult({ payload, manual: manual ? {...manual, reopen: !!reopen} : null });
    })
      .catch(error => { if (!cancelled) setError(`恢复内容未被覆盖：${String(error)}`); });
    return () => { cancelled = true; };
  }, [libraryId]);
  return result ? <>{children(result.payload, result.manual)}</> : <WindowLoading error={error ?? undefined} />;
}

export default function App() {
  const initialBindingGenerationRef = useRef<number | null>(null);
  const [startupOptions, setStartupOptions] = useState<StartupWindowOptions | null>(null);
  const [startupError, setStartupError] = useState<string | null>(null);
  useEffect(() => {
    if (isTauriRuntime()) void initializeWindowSession().then(startupWindowOptions).then(setStartupOptions)
      .catch(error => setStartupError(String(error)));
  }, []);
  if (!isTauriRuntime()) return <PrototypeApp />;
  if (startupError) return <WindowLoading error={startupError} />;
  if (startupOptions === null) return <WindowLoading />;
  const windowLabel = currentWindowLabel();
  const windowId = parseWorkspaceWindowLabel(currentWindowLabel());
  return (
    <LibraryStartupGate windowLabel={windowLabel}>
      {(receipt, replaceReceipt) => {
        if (initialBindingGenerationRef.current === null) {
          initialBindingGenerationRef.current = receipt.context.bindingGeneration;
        }
        const isInitialBinding =
          initialBindingGenerationRef.current === receipt.context.bindingGeneration;
        return (
          <WindowSessionGate key={`${receipt.context.libraryId}:${receipt.context.bindingGeneration}`} libraryId={receipt.context.libraryId}>
          {(session, manual) => {
            const useLaunchOptions = isInitialBinding && session?.workspaceRestore !== true;
            const documentId = useLaunchOptions ? parseWorkspaceWindowRequest(window.location.search) : null;
            const batchLaunch = manual && session?.workspaceRestore !== true && (manual.reopen || (isInitialBinding && !documentId &&
              !startupOptions.newDocument && startupOptions.folderPath === untranslated("开发批次/") + manual.batch));
            // A folder-only launch intentionally opens no document. The handoff
            // targets the stable document ID, even if its folder has been renamed.
            return <FolderStartupGate path={useLaunchOptions && !batchLaunch ? startupOptions.folderPath : null}>
              {folderId => <DesktopApp
                manualAcceptance={manual}
                initialSession={isInitialBinding && !batchLaunch ? session : null}
                key={`${receipt.context.libraryId}:${receipt.context.bindingGeneration}`}
                initialDocumentId={batchLaunch ? manual.homeId : documentId}
                initialFolderId={folderId}
                createBlankOnOpen={useLaunchOptions && !batchLaunch &&
                  (Boolean(startupOptions.newDocument) || shouldCreateBlankWorkspaceDocument(window.location.search))}
                startupOptions={useLaunchOptions ? startupOptions : {}}
                windowId={windowId}
                initialVaultInfo={receipt.vault}
                initialWindowLibraryContext={receipt.context}
                onLibrarySwitchCommitted={replaceReceipt}
              />}
            </FolderStartupGate>;
          }}
          </WindowSessionGate>
        );
      }}
    </LibraryStartupGate>
  );
}
