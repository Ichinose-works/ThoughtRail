import { measuredInvoke as invoke } from "./diagnostics";
import type { VaultInfo } from "../types";
import type { WindowLibraryContext } from "./windowing";

export type KnownLibraryStatus =
  | "available"
  | "upgradeRequired"
  | "missing"
  | "invalid"
  | "identityMismatch"
  | "notFound"
  | "defaultCompatibility";

export const KNOWN_LIBRARY_STATUS_LABELS: Record<KnownLibraryStatus, string> = {
  available: "可打开",
  upgradeRequired: "打开时升级",
  missing: "路径失效",
  invalid: "库已损坏或格式无效",
  identityMismatch: "库身份不一致",
  notFound: "记录不存在",
  defaultCompatibility: "默认库"
};

export interface KnownLibraryView {
  libraryId: string | null;
  name: string | null;
  path: string;
  lastOpenedAt: number | null;
  status: KnownLibraryStatus;
  error: string | null;
}

export interface LibraryStartupState {
  source: "explicitPath" | "explicitId" | "recent" | "defaultCompatibility";
  status: KnownLibraryStatus;
  requestedLibraryId: string | null;
  requestedPath: string | null;
  candidate: KnownLibraryView;
  knownLibraries: KnownLibraryView[];
}

export interface LibraryOpenReceipt {
  vault: VaultInfo;
  context: WindowLibraryContext;
  created: boolean;
}

export interface LibraryRenameReceipt {
  context: WindowLibraryContext;
  name: string;
  renamed: boolean;
  warnings: string[];
}

export type LibraryCreationTargetStatus =
  | "empty"
  | "existingLibrary"
  | "nonEmpty"
  | "missing"
  | "invalid";

export interface LibraryCreationTargetView {
  path: string;
  suggestedName: string;
  status: LibraryCreationTargetStatus;
  existingLibrary: KnownLibraryView | null;
  error: string | null;
}

export function isLibraryReadyToOpen(library: KnownLibraryView): boolean {
  return library.status === "available" || library.status === "upgradeRequired";
}

export function canRelocateLibrary(library: KnownLibraryView): boolean {
  return Boolean(library.libraryId && (library.status === "missing" || library.status === "notFound"));
}

export function displayLibraryPath(path: string): string {
  if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice(8)}`;
  if (path.startsWith("\\\\?\\")) return path.slice(4);
  return path;
}

export async function listKnownLibraries(): Promise<KnownLibraryView[]> {
  return invoke<KnownLibraryView[]>("list_known_libraries");
}

export async function inspectLibraryPath(
  path: string,
  expectedLibraryId: string | null = null,
  relocating = false
): Promise<KnownLibraryView> {
  return invoke<KnownLibraryView>("inspect_library_path", {
    input: { path, expectedLibraryId, ...(relocating ? { relocating: true } : {}) }
  });
}

export async function inspectLibraryCreationPath(
  path: string
): Promise<LibraryCreationTargetView> {
  return invoke<LibraryCreationTargetView>("inspect_library_creation_path", {
    input: { path }
  });
}

export function normalizeLibraryName(value: string): { name: string; error: string | null } {
  const name = value.trim();
  if (!name) return { name, error: "想法库名称不能为空" };
  if ([...name].length > 80) {
    return { name, error: "想法库名称不能超过 80 个字符" };
  }
  if ([...name].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
  })) {
    return { name, error: "想法库名称不能包含控制字符" };
  }
  return { name, error: null };
}

export async function getLibraryStartupState(): Promise<LibraryStartupState> {
  const query = new URLSearchParams(typeof location === "undefined" ? "" : location.search);
  if (query.has("libraryPath") || query.has("libraryId")) {
    const args = ["ThoughtRail"];
    if (query.has("libraryPath")) args.push("--library-path", query.get("libraryPath")!);
    if (query.has("libraryId")) args.push("--library-id", query.get("libraryId")!);
    return invoke<LibraryStartupState>("get_library_startup_state", { arguments: args });
  }
  return invoke<LibraryStartupState>("get_library_startup_state");
}

export async function openLibraryInWindow(
  path: string,
  expectedLibraryId: string | null = null,
  relocating = false
): Promise<LibraryOpenReceipt> {
  return invoke<LibraryOpenReceipt>("open_library_in_window", {
    input: { path, expectedLibraryId, ...(relocating ? { relocating: true } : {}) }
  });
}

export async function createLibraryInWindow(
  path: string,
  name: string
): Promise<LibraryOpenReceipt> {
  return invoke<LibraryOpenReceipt>("create_library_in_window", {
    input: { path, name }
  });
}

export async function switchLibraryInWindow(
  path: string,
  expectedLibraryId: string | null = null,
  relocating = false
): Promise<LibraryOpenReceipt> {
  return invoke<LibraryOpenReceipt>("switch_library_in_window", {
    input: { path, expectedLibraryId, ...(relocating ? { relocating: true } : {}) }
  });
}

export async function renameLibraryInWindow(name: string): Promise<LibraryRenameReceipt> {
  return invoke<LibraryRenameReceipt>("rename_library_in_window", {
    input: { name }
  });
}

export async function resumeBoundLibraryInWindow(): Promise<LibraryOpenReceipt> {
  return invoke<LibraryOpenReceipt>("resume_bound_library_in_window");
}

export async function pickLibraryDirectory(
  purpose: "open" | "create"
): Promise<string | null> {
  return invoke<string | null>("pick_library_directory", {
    input: { purpose }
  });
}
