import type { DocumentViewState, FlowViewAnchor, ViewMode } from "../types";
import { parseEditorDisplayPreferences, type EditorDisplayPreferences } from "./editorDisplayPreferences";
import { normalizeSidebarWidth } from "./sidebarWidthPreferences";
import { parseEditorScrollAnchor } from "./editorScrollAnchor";

/** Presentation only, embedded in the existing per-library sidebar recovery record. */
export interface WorkspaceRecovery {
  sidebarHidden: boolean;
  sidebarWidth: number;
  sidebarScrollTop?: number;
  display: EditorDisplayPreferences;
  viewMode: ViewMode;
  activeDocumentId: string | null;
  activeFolderId: string;
  lastOrdinaryFolderId?: string;
  /** One-time creation handoff; ordinary workspace captures omit this field. */
  newDocumentFolderId?: string;
  pinnedIds: string[];
  /** Places whose flow has a tab. Absent in records of earlier versions. */
  flowPlaces?: string[];
  documentViews: DocumentViewState[];
  flowAnchor: { key: string; anchor: FlowViewAnchor } | null;
}

/** Explicit document windows inherit presentation, never the parent's open tabs. */
export function workspaceForTargetDocument(workspace: WorkspaceRecovery | undefined, documentId: string | null): WorkspaceRecovery | undefined {
  if (!workspace || !documentId) return workspace;
  return { ...workspace, activeDocumentId: documentId, viewMode: "single",
    pinnedIds: workspace.display.multiTabEnabled ? [documentId] : [],
    documentViews: workspace.documentViews.filter(view => view.documentId === documentId), flowPlaces: [], flowAnchor: null };
}
export function workspaceForTargetFolder(workspace: WorkspaceRecovery | undefined, folderId: string | null): WorkspaceRecovery | undefined {
  if (!workspace || !folderId) return workspace;
  return { ...workspace, activeFolderId: folderId, lastOrdinaryFolderId: folderId,
    newDocumentFolderId: folderId, activeDocumentId: null, pinnedIds: [], documentViews: [], flowPlaces: [], flowAnchor: null };
}
const validId = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 2048;

export function parseWorkspaceFlowAnchor(value: unknown): WorkspaceRecovery["flowAnchor"] {
  const flow = value as WorkspaceRecovery["flowAnchor"];
  return flow && validId(flow.key) && flow.anchor && validId(flow.anchor.documentId) &&
    typeof flow.anchor.anchorOffset === "number" && Number.isFinite(flow.anchor.anchorOffset)
    ? { key: flow.key, anchor: { ...flow.anchor, bodyAnchor: parseEditorScrollAnchor(flow.anchor.bodyAnchor) } } : null;
}

export function parseWorkspaceRecovery(value: unknown): WorkspaceRecovery | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as WorkspaceRecovery;
  const id = validId;
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
  if (typeof item.sidebarHidden !== "boolean" || !finite(item.sidebarWidth) ||
      (item.viewMode !== "single" && item.viewMode !== "flow") ||
      !(item.activeDocumentId === null || id(item.activeDocumentId)) || !id(item.activeFolderId) ||
      !Array.isArray(item.pinnedIds) || item.pinnedIds.length > 1000 || !item.pinnedIds.every(id) ||
      !Array.isArray(item.documentViews) || item.documentViews.length > 1001 ||
      !item.documentViews.every((view) => view && id(view.documentId) && finite(view.anchor) &&
        finite(view.head) && finite(view.scrollTop) && finite(view.updatedAt))) return undefined;
  return {
    ...(finite(item.sidebarScrollTop) ? { sidebarScrollTop: item.sidebarScrollTop } : {}),
    sidebarHidden: item.sidebarHidden, sidebarWidth: normalizeSidebarWidth(item.sidebarWidth),
    display: parseEditorDisplayPreferences(JSON.stringify(item.display)), viewMode: item.viewMode,
    activeDocumentId: item.activeDocumentId, activeFolderId: item.activeFolderId,
    ...(id(item.lastOrdinaryFolderId) ? { lastOrdinaryFolderId: item.lastOrdinaryFolderId } : {}),
    ...(id(item.newDocumentFolderId) ? { newDocumentFolderId: item.newDocumentFolderId } : {}),
    ...(Array.isArray(item.flowPlaces) && item.flowPlaces.length <= 1000 && item.flowPlaces.every(id) ? { flowPlaces: [...new Set(item.flowPlaces)] } : {}),
    pinnedIds: [...new Set(item.pinnedIds)], documentViews: item.documentViews.map((view) => ({ ...view,
      scrollAnchor: parseEditorScrollAnchor(view.scrollAnchor) })),
    flowAnchor: parseWorkspaceFlowAnchor(item.flowAnchor)
  };
}
