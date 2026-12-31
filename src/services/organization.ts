import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { measuredInvoke } from "./diagnostics";
import type { LibraryTreeItemRef } from "../types";
import { translatePayload } from "./ipc";
export interface OrganizationStatus { foldersFirst: boolean; generation: number }
export interface OrganizationReceipt { undoId: string | null; status: OrganizationStatus; revision: string }
export type OrganizationRequest =
  | { command: "setFoldersFirst"; enabled: boolean }
  | { command: "foldersFirstOnce"; space: "library" | "aggregate"; parentId: string | null; items: LibraryTreeItemRef[] }
  | { command: "undo"; undoId: string };
/** Sent by the library's single watcher to each of its windows when the status changes or a read starts failing. */
export interface OrganizationStatusEvent { libraryId: string; status?: OrganizationStatus; error?: string }
export const ORGANIZATION_STATUS_EVENT = "thoughtrail-organization-status";
/** Returns the current status and makes sure the window's library is watched. */
export const watchOrganization = () => measuredInvoke<OrganizationStatus>("watch_organization");
/** Listens to events addressed to this window only; the global `listen` would also receive every other window's copy. */
export const listenOrganizationStatus = (handler: (event: OrganizationStatusEvent) => void): Promise<UnlistenFn> =>
  listen<OrganizationStatusEvent>(ORGANIZATION_STATUS_EVENT, event => handler(translatePayload(event.payload)),
    { target: { kind: "WebviewWindow", label: getCurrentWindow().label } });
export const organizeLibrary = (request: OrganizationRequest) => measuredInvoke<OrganizationReceipt>("organize_library", { request });
