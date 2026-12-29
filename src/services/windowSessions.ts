import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { currentWindowSizeSession } from "./windowPresentation";
import { parseSidebarExpansion, type SidebarExpansionSnapshot } from "../utils/sidebarExpansionPreferences";
import { isRememberableWindowPlacement, type RememberedWindowPlacement, type WindowPresentationState } from "../utils/windowSizePreferences";
import type { TitleDraftSnapshot } from "../hooks/useTitleDrafts";
import type { DocumentSearchFields } from "../utils/library";
import { parseQuickDocumentPair, remapQuickDocumentPair, type QuickDocumentPair } from "../utils/quickDocumentPair";

export interface RecoveryBody { id: string; title: string; body: string }
export interface RecoveryPanels {
  historyId: string | null; relationsId: string | null; organizeId: string | null;
  aggregateMergeId: string | null; transferFolderId: string | null;
  trash: boolean; tagManager: boolean; switchLibrary: boolean;
  settingsSection: "editor" | "shortcuts" | "ai" | "backup" | "other" | "about" | null;
}
export interface WindowSessionPayload {
  version: 1;
  rangeTitle?: string;
  /** Places whose flow has a tab. Absent in sessions saved by earlier versions. */
  flowPlaces?: string[];
  /** Added to the native restore receipt for an explicit organizer action. */
  workspaceRestore?: boolean;
  quickPair?: QuickDocumentPair;
  recoveredBodyCount?: number;
  sidebar: SidebarExpansionSnapshot | null;
  bodies: RecoveryBody[];
  temporaryIds: string[];
  titleDrafts: TitleDraftSnapshot[];
  sidebarNameDrafts: TitleDraftSnapshot[];
  search: { query: string; fields: DocumentSearchFields; wholeLibrary: boolean; fuzzy?: boolean };
  selection: { ids: string[]; mode: boolean; flowOnly: boolean };
  previewId: string | null;
  dialogs: { settings: boolean; aiQueue: boolean; transfer: boolean };
  panels?: RecoveryPanels;
  placement?: RememberedWindowPlacement | null;
  presentation?: WindowPresentationState;
}
interface WindowRecord { id: string; libraryId: string; payload: WindowSessionPayload }
let recovery: WindowRecord | null = null;
let initialization: Promise<void> | null = null;
const rendererId = globalThis.crypto.randomUUID();
let minimizeAfterPaint: AbortController | null = null;
const restoredBodies = new Map<string, Promise<WindowSessionPayload | null>>();

export function parseWindowSessionPayload(value: unknown): WindowSessionPayload | null {
  if (!value || typeof value !== "object") return null;
  const item = value as WindowSessionPayload;
  const ids = (values: unknown): values is string[] => Array.isArray(values) && values.length <= 10000 && values.every(id => typeof id === "string" && id.length <= 2048);
  if (item.version !== 1 || !ids(item.temporaryIds) || !ids(item.selection?.ids) ||
      !Array.isArray(item.bodies) || item.bodies.length > 1000 || !item.bodies.every(body => body && typeof body.id === "string" && typeof body.body === "string" && typeof body.title === "string") ||
      !item.search || typeof item.search.query !== "string" || !["all", "title", "body"].includes(item.search.fields) ||
      typeof item.search.wholeLibrary !== "boolean" || (item.search.fuzzy !== undefined && typeof item.search.fuzzy !== "boolean") ||
      typeof item.selection.mode !== "boolean" || typeof item.selection.flowOnly !== "boolean" ||
      !(item.previewId === null || typeof item.previewId === "string") ||
      !item.dialogs || ![item.dialogs.settings,item.dialogs.aiQueue,item.dialogs.transfer].every(value => typeof value === "boolean") ||
      !Array.isArray(item.titleDrafts) || !Array.isArray(item.sidebarNameDrafts)) return null;
  if (item.panels && (![item.panels.historyId,item.panels.relationsId,item.panels.organizeId,item.panels.aggregateMergeId,item.panels.transferFolderId].every(id => id === null || typeof id === "string") ||
    ![item.panels.trash,item.panels.tagManager,item.panels.switchLibrary].every(value => typeof value === "boolean") ||
    (item.panels.settingsSection !== null && !["editor","shortcuts","ai","backup","other","about"].includes(item.panels.settingsSection)))) return null;
  return { ...item, flowPlaces: ids(item.flowPlaces) ? item.flowPlaces : undefined, quickPair: parseQuickDocumentPair(item.quickPair), sidebar: parseSidebarExpansion(item.sidebar),
    placement: isRememberableWindowPlacement(item.placement) ? item.placement : null };
}

/**
 * Restored startup windows wait hidden and appear together in the order they
 * were last used, the most recent on top (M37). Any other window shows itself.
 */
async function presentWindow(presentation?: WindowPresentationState) {
  const appWindow = getCurrentWindow();
  const deferred = await invoke<boolean>("present_restored_window", {
    maximized: presentation?.maximized === true, fullscreen: presentation?.fullscreen === true
  }).catch(() => false);
  if (deferred === true) return;
  if (presentation?.maximized) await appWindow.maximize();
  if (presentation?.fullscreen) await appWindow.setFullscreen(true);
  await appWindow.show();
}

export function initializeWindowSession(): Promise<void> {
  return initialization ??= (async () => {
    let record: WindowRecord | null;
    try { record = await invoke<WindowRecord | null>("restore_window_session", { rendererId }); }
    catch (error) { await presentWindow(); throw error; }
    const payload = parseWindowSessionPayload(record?.payload);
    if (record && !payload) { await presentWindow(); throw new Error("窗口恢复记录格式不完整，原件仍保留。"); }
    recovery = record && payload ? { ...record, payload } : null;
    const appWindow = getCurrentWindow();
    if (recovery?.payload.workspaceRestore) {
      // An existing window may still be maximized from another layout. Apply the
      // saved normal rectangle first, then restore its saved presentation.
      if (await appWindow.isMinimized()) await appWindow.unminimize();
      if (await appWindow.isFullscreen()) await appWindow.setFullscreen(false);
      if (await appWindow.isMaximized()) await appWindow.unmaximize();
    }
    await currentWindowSizeSession().initialize(recovery?.payload.placement ?? undefined);
    if (recovery?.payload.presentation?.minimized) {
      const request = new AbortController();
      minimizeAfterPaint = request;
      for (const event of ["pointerdown", "keydown"]) window.addEventListener(event, () => request.abort(), { capture: true, signal: request.signal });
      const unlisten = await appWindow.listen("thoughtrail-explicit-window-focus", () => request.abort());
      if (request.signal.aborted) unlisten();
      else request.signal.addEventListener("abort", unlisten, { once: true });
    }
    await presentWindow(recovery?.payload.presentation);
  })();
}

export function workspaceContentPainted(documentId: string | null) {
  const request = minimizeAfterPaint;
  if (!request) return;
  minimizeAfterPaint = null;
  const delay = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
  void (async () => {
    // A restored window can wait hidden until the others are ready (M37); it
    // minimizes only after it was shown in its place.
    const appWindow = getCurrentWindow();
    const waiting = performance.now();
    while (!request.signal.aborted && !(await appWindow.isVisible().catch(() => true)) &&
      performance.now() - waiting < 8000) await delay(80);
    const selector = documentId ? `.cm-editor[data-editor-document-id="${CSS.escape(documentId)}"] .cm-content` :
      ".flow-scroll, .workspace-empty-state, .app-shell .asset-warning";
    const started = performance.now();
    while (!request.signal.aborted && !document.querySelector(selector)?.getBoundingClientRect().height &&
      performance.now() - started < 4000) await delay(40);
    if (request.signal.aborted) return;
    // DOM layout can finish before WebView2 submits a new composited frame to the shell.
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    await delay(600);
    if (request.signal.aborted) return;
    await invoke("wait_for_restored_window_frame").catch(console.warn);
    // Minimizes without handing activation to another window, which would raise it above the
    // window used last.
    if (!request.signal.aborted) await invoke("minimize_restored_window").catch(() => appWindow.minimize());
  })().catch(console.warn).finally(() => request.abort());
}

export function remapSessionDocuments(payload: WindowSessionPayload, mapping: Record<string, string>): WindowSessionPayload {
  const id = (value: string | null) => value ? mapping[value] ?? value : null;
  const workspace = payload.sidebar?.workspace;
  const recoveringActive = Boolean(workspace?.activeDocumentId && mapping[workspace.activeDocumentId]);
  const quickPair = remapQuickDocumentPair(payload.quickPair, mapping);
  return { ...payload, recoveredBodyCount: Object.keys(mapping).length, bodies: [], temporaryIds: payload.temporaryIds.filter(value => !mapping[value]),
    quickPair,
    panels: payload.panels ? { ...payload.panels, historyId: id(payload.panels.historyId), relationsId: id(payload.panels.relationsId), organizeId: id(payload.panels.organizeId) } : undefined,
    previewId: id(payload.previewId),
    selection: { ...payload.selection, ids: payload.selection.ids.map(value => id(value)!) },
    titleDrafts: payload.titleDrafts.map(draft => ({ ...draft, id: id(draft.id)! })),
    sidebarNameDrafts: payload.sidebarNameDrafts.map(draft => ({ ...draft,
      id: draft.id.startsWith("document:") ? `document:${id(draft.id.slice(9))}` : draft.id })),
    sidebar: payload.sidebar ? { ...payload.sidebar, workspace: workspace ? { ...workspace,
      ...(recoveringActive && !quickPair ? { activeFolderId: "inbox", viewMode: "single" as const } : {}),
      activeDocumentId: id(workspace.activeDocumentId), pinnedIds: workspace.pinnedIds.map(value => id(value)!),
      documentViews: workspace.documentViews.map(view => ({ ...view, documentId: id(view.documentId)! })),
      flowAnchor: workspace.flowAnchor ? { ...workspace.flowAnchor, anchor: { ...workspace.flowAnchor.anchor, documentId: id(workspace.flowAnchor.anchor.documentId)! } } : null
    } : undefined } : null
  };
}

export function recoverBodiesForLibrary(libraryId: string): Promise<WindowSessionPayload | null> {
  if (!recovery || recovery.libraryId !== libraryId) return Promise.resolve(null);
  let pending = restoredBodies.get(libraryId);
  if (!pending) {
    const payload = recovery.payload;
    pending = invoke<Record<string,string>>("recover_window_bodies").then(mapping => remapSessionDocuments(payload,mapping));
    restoredBodies.set(libraryId,pending);
  }
  return pending;
}

/** Ordered writes: a late snapshot can never replace newer input. */
export class WindowSessionWriter {
  private pending: Promise<void> = Promise.resolve();
  private last = "";
  constructor(private readonly write: (payload: WindowSessionPayload) => Promise<void>) {}
  save(payload: WindowSessionPayload): Promise<void> {
    const frozen = JSON.stringify(payload);
    const next = this.pending.catch(() => {}).then(async () => {
      if (this.last === frozen) return;
      await this.write(JSON.parse(frozen));
      this.last = frozen;
    });
    this.pending = next;
    return next;
  }
}
type SessionGeometry = Pick<WindowSessionPayload, "placement" | "presentation">;
/** Safety net for a native change that produced no move, resize or DPI event. */
export const SESSION_GEOMETRY_REFRESH_MS = 15_000;
let sessionGeometry: { value: SessionGeometry; at: number } | null = null;
let sessionGeometryDirty = true;
let sessionGeometryWatched = false;
let sessionGeometryWatch: Promise<void> | null = null;

// Each native read waits for the app's main thread. Reading the window's bounds
// and state on every periodic session save cost each open window about 17 such
// round trips per tick, queued with the work of creating and closing windows.
function watchSessionGeometry() {
  sessionGeometryWatch ??= (async () => {
    const appWindow = getCurrentWindow();
    const changed = () => { sessionGeometryDirty = true; };
    await Promise.all([appWindow.onMoved(changed), appWindow.onResized(changed), appWindow.onScaleChanged(changed)]);
    sessionGeometryWatched = true;
  })().catch(() => { sessionGeometryWatch = null; });
  return sessionGeometryWatch;
}

/**
 * Adds the native bounds and presentation. A periodic save can reuse the last
 * reading while no move, resize (including maximize and minimize) or scale
 * change was observed; explicit saves always read the window again.
 */
export async function captureSessionGeometry(payload: WindowSessionPayload,
  options: { reuseGeometry?: boolean } = {}): Promise<WindowSessionPayload> {
  void watchSessionGeometry();
  const cached = sessionGeometry;
  if (options.reuseGeometry === true && sessionGeometryWatched && !sessionGeometryDirty && cached &&
      Date.now() - cached.at < SESSION_GEOMETRY_REFRESH_MS) return { ...payload, ...cached.value };
  // Clear first, so a change that arrives during these reads triggers another one.
  sessionGeometryDirty = false;
  const appWindow = getCurrentWindow();
  try {
    const [placement, maximized, minimized, fullscreen] = await Promise.all([
      currentWindowSizeSession().capture(), appWindow.isMaximized(), appWindow.isMinimized(), appWindow.isFullscreen()
    ]);
    const value: SessionGeometry = { placement, presentation: { maximized, minimized, fullscreen } };
    sessionGeometry = { value, at: Date.now() };
    return { ...payload, ...value };
  } catch (error) {
    sessionGeometryDirty = true;
    throw error;
  }
}

/** Test hook: forget cached geometry and listeners between isolated cases. */
export function resetSessionGeometryForTests() {
  sessionGeometry = null; sessionGeometryDirty = true; sessionGeometryWatched = false; sessionGeometryWatch = null;
}
export const saveWindowSession = (bindingGeneration: number, payload: WindowSessionPayload) =>
  invoke<void>("save_window_session", { bindingGeneration, payload, rendererId });
export const windowCloseMode = () => invoke<string | null>("window_close_mode");
export const commitWindowClose = (groupId: string | null) => invoke<void>("commit_window_close", { groupId });
export const cancelWindowSessionClose = () => invoke<void>("cancel_window_session_close");
export const closeAllWindows = () => invoke<void>("close_all_windows");
