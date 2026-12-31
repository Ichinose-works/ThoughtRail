import { untranslated } from "../i18n/runtime";
import type { ThoughtDocument, ThoughtFolder } from "../types";

/** The folder for finished drafts is an ordinary one, named in the language in use when it was made. */
const RESOLVED_FOLDERS = new Set([untranslated("已解决"), "Resolved"]);

export function resolveCreationFolder(
  folders: readonly ThoughtFolder[], documents: ReadonlyMap<string, ThoughtDocument>,
  documentId: string | null | undefined, outsideResolved = false
): string {
  const doc = documentId ? documents.get(documentId) : undefined;
  const folder = doc && doc.status !== "trashed" ? folders.find(item => item.id === doc.folderId) : undefined;
  if (outsideResolved && folder && RESOLVED_FOLDERS.has(folder.name)) return folder.parentId ?? "inbox";
  return folder?.id ?? "inbox";
}

/** Folder names from the library root down to the given folder. */
export function documentFolderNames(folderId: string, folders: readonly Pick<ThoughtFolder, "id" | "parentId" | "name">[]): string[] {
  const names: string[] = [], visited = new Set<string>();
  let current = folders.find(folder => folder.id === folderId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id); names.unshift(current.id === "inbox" ? "未整理" : current.name);
    current = folders.find(folder => folder.id === current?.parentId);
  }
  return names;
}

export function documentFolderPath(libraryName: string, folderId: string, folders: readonly Pick<ThoughtFolder, "id" | "parentId" | "name">[]): string {
  return [libraryName, ...documentFolderNames(folderId, folders)].filter(Boolean).join("／");
}
