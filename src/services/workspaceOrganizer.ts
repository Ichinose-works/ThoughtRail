import { invoke } from "@tauri-apps/api/core";
import type { DocumentViewState } from "../types";

export interface WorkspaceDocument {
  id: string;
  title: string;
  proposedTitle: string | null;
}

export interface WorkspaceWindow {
  id: string;
  libraryId: string;
  libraryName: string;
  state: "open" | "parked" | "closed";
  scope: string | null;
  activeId: string | null;
  docs: WorkspaceDocument[];
  groupId: string | null;
}

export interface WorkspaceOverview {
  currentWindowId: string | null;
  pins: WorkspaceDocument[];
  tabs: WorkspaceDocument[];
  windows: WorkspaceWindow[];
  groups: { id: string; name: string; windowIds: string[] }[];
  layouts: { id: string; name: string; windowCount: number }[];
}

export type WorkspaceAction =
  | { action: "setPin"; documentId: string; pinned: boolean }
  | { action: "movePin"; documentId: string; direction: "up" | "down" }
  | { action: "openDocument"; documentId: string; recent?: boolean }
  | { action: "activate"; windowId: string; documentId?: string }
  | { action: "park" | "restore"; windowId: string }
  | { action: "createGroup" | "createLayout"; name: string }
  | { action: "renameGroup"; groupId: string; name: string }
  | { action: "removeGroup" | "restoreGroup"; groupId: string }
  | { action: "assignGroup"; windowId: string; groupId: string | null }
  | { action: "updateLayout" | "restoreLayout" | "removeLayout"; layoutId: string };

export type WorkspaceRequest = {
  requestId: string;
  libraryId: string;
} & ({ kind: "document"; documentId: string; viewState?: DocumentViewState } | { kind: "layout" | "snapshot" });

export const workspaceOverview = () => invoke<WorkspaceOverview>("workspace_overview");
export const workspacePins = () => invoke<string[]>("workspace_pins");
export const applyWorkspaceAction = (input: WorkspaceAction, bindingGeneration: number) =>
  invoke<void>("workspace_action", { input, bindingGeneration });
export const takeWorkspaceRequest = () => invoke<WorkspaceRequest | null>("take_workspace_request");
export const finishWorkspaceRequest = (requestId: string, error: string | null) =>
  invoke<void>("finish_workspace_request", { requestId, error });
export const acceptWorkspaceLayout = (requestId: string) => invoke<void>("accept_workspace_layout", { requestId });
