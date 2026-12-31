import { untranslated } from "../i18n/runtime";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import type { FolderMoveShortcutTarget } from "./shortcutPreferences";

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

type NamedFolder = Pick<ThoughtFolder, "id" | "parentId" | "name">;
/** How settings files and the desktop side write the folder of documents that are in none. */
const STORED_UNSORTED = untranslated("未整理");

/** Folder names from the library root down to the given folder. */
export function documentFolderNames(folderId: string, folders: readonly NamedFolder[], unsorted = "未整理"): string[] {
  const names: string[] = [], visited = new Set<string>();
  let current = folders.find(folder => folder.id === folderId);
  while (current && !visited.has(current.id)) {
    visited.add(current.id); names.unshift(current.id === "inbox" ? unsorted : current.name);
    current = folders.find(folder => folder.id === current?.parentId);
  }
  return names;
}

export function documentFolderPath(libraryName: string, folderId: string, folders: readonly NamedFolder[]): string {
  return [libraryName, ...documentFolderNames(folderId, folders)].filter(Boolean).join("／");
}

export const shownFolderPath = (path: readonly string[]): string =>
  path.map((name, level) => level === 0 && name === STORED_UNSORTED ? "未整理" : name).join(" / ");

/** Folders a shortcut can move documents to. Their paths go into settings files, so they stay the same in every language. */
export function shortcutMoveTargets(folders: readonly NamedFolder[], aggregates: readonly NamedFolder[]): FolderMoveShortcutTarget[] {
  return [
    ...folders.map(({ id }) => {
      const path = documentFolderNames(id, folders, STORED_UNSORTED);
      return { folderId: id, operation: "library" as const, path, label: `想法库 / ${shownFolderPath(path)}` };
    }),
    ...aggregates.map(({ id }) => {
      const path = documentFolderNames(id, aggregates);
      return { folderId: id, operation: "aggregate" as const, path, label: `总集归属 / ${path.join(" / ")}` };
    })
  ];
}
