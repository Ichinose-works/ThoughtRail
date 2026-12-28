import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  loadWindowSizePreference
} from "../utils/windowSizePreferences";
import { workspaceWindowPlacement } from "./windowPresentation";

export const VAULT_CHANGED_EVENT = "thoughtrail-vault-changed";
export const LIBRARY_RENAMED_EVENT = "thoughtrail-library-renamed";

export type VaultChangeKind =
  | "body"
  | "title"
  | "organization"
  | "move"
  | "trash"
  | "restore"
  | "delete"
  | "library"
  | "aiQueue";

export interface VaultChangePayload {
  libraryId: string;
  sourceWindowUuid: string;
  sourceWindowLabel: string;
  targetBindingGeneration: number;
  sequence: number;
  documentId: string | null;
  kind: VaultChangeKind;
}

export interface WindowLibraryContext {
  windowId: string;
  libraryId: string;
  libraryName: string;
  libraryPath: string;
  bindingGeneration: number;
}

export interface LibraryRenamedPayload {
  libraryId: string;
  name: string;
  targetBindingGeneration: number;
}

export interface OpenWorkspaceWindowReceipt {
  label: string;
  windowId: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseWorkspaceWindowRequest(search: string): string | null {
  const parameters = new URLSearchParams(search);
  if (parameters.get("window") !== "workspace") return null;
  const initialDocumentId = parameters.get("initialDocumentId")?.trim() ?? "";
  return UUID_PATTERN.test(initialDocumentId) ? initialDocumentId : null;
}

export function shouldCreateBlankWorkspaceDocument(search: string): boolean {
  const parameters = new URLSearchParams(search);
  return parameters.get("window") === "workspace" && parameters.get("newDocument") === "1";
}

export function parseWorkspaceWindowLabel(label: string): string | null {
  const windowId = label.startsWith("workspace-") ? label.slice("workspace-".length) : "";
  return UUID_PATTERN.test(windowId) ? windowId : null;
}

export async function openWorkspaceWindow(
  initialDocumentId: string | null,
  options: { newDocument?: boolean; beforeOpen?: (windowId: string) => void; startupArguments?: string[] } = {}
): Promise<OpenWorkspaceWindowReceipt> {
  const placement = await workspaceWindowPlacement().catch(() => null);
  const size = placement ?? loadWindowSizePreference();
  const windowId = crypto.randomUUID();
  options.beforeOpen?.(windowId);
  return invoke<OpenWorkspaceWindowReceipt>("open_workspace_window", {
    input: {
      windowId,
      ...(options.startupArguments ? { startupArguments: options.startupArguments } : {}),
      initialDocumentId,
      newDocument: Boolean(options.newDocument),
      width: size.width,
      height: size.height,
      x: placement?.position.x ?? null,
      y: placement?.position.y ?? null
    }
  });
}

export async function isLastAppWindow(): Promise<boolean> {
  return invoke<boolean>("is_last_app_window");
}

export async function broadcastVaultChange(
  documentId: string | null,
  kind: VaultChangeKind
): Promise<void> {
  return invoke<void>("broadcast_vault_change", {
    input: { documentId, kind }
  });
}

export async function getWindowLibraryContext(): Promise<WindowLibraryContext> {
  return invoke<WindowLibraryContext>("get_window_library_context");
}

export function createVaultChangeFilter(context: WindowLibraryContext) {
  let lastAcceptedSequence = 0;
  return (payload: VaultChangePayload): boolean => {
    if (
      payload.libraryId !== context.libraryId ||
      payload.targetBindingGeneration !== context.bindingGeneration ||
      payload.sourceWindowUuid === context.windowId ||
      !UUID_PATTERN.test(payload.sourceWindowUuid) ||
      !Number.isSafeInteger(payload.sequence) ||
      payload.sequence <= lastAcceptedSequence
    ) {
      return false;
    }
    lastAcceptedSequence = payload.sequence;
    return true;
  };
}

export function createLibraryRenameFilter(context: WindowLibraryContext) {
  return (payload: LibraryRenamedPayload): boolean => (
    payload.libraryId === context.libraryId &&
    payload.targetBindingGeneration === context.bindingGeneration &&
    payload.name.trim() === payload.name &&
    payload.name.length > 0 &&
    [...payload.name].length <= 80 &&
    ![...payload.name].some((character) => /[\u0000-\u001f\u007f]/.test(character))
  );
}

export async function listenForVaultChanges(
  handler: (payload: VaultChangePayload) => void
): Promise<UnlistenFn> {
  const context = await getWindowLibraryContext();
  const shouldAccept = createVaultChangeFilter(context);
  return listen<VaultChangePayload>(VAULT_CHANGED_EVENT, (event) => {
    if (shouldAccept(event.payload)) handler(event.payload);
  });
}

export async function listenForLibraryRenames(
  context: WindowLibraryContext,
  handler: (payload: LibraryRenamedPayload) => void
): Promise<UnlistenFn> {
  const shouldAccept = createLibraryRenameFilter(context);
  return listen<LibraryRenamedPayload>(LIBRARY_RENAMED_EVENT, (event) => {
    if (shouldAccept(event.payload)) handler(event.payload);
  });
}

export function currentWindowLabel(): string {
  return getCurrentWindow().label;
}
