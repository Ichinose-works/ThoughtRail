import { measuredInvoke as invoke } from "./diagnostics";
import type { DocumentSortMode } from "../types";
import { broadcastVaultChange } from "./windowing";

export interface FolderCreationDefaults {
  ordinaryDocumentSort: DocumentSortMode;
  aggregateDocumentSort: DocumentSortMode;
}
export const getFolderCreationDefaults = () => invoke<FolderCreationDefaults>("get_folder_creation_defaults");
export async function setFolderCreationDefaults(input: Partial<FolderCreationDefaults>) {
  const result = await invoke<FolderCreationDefaults>("set_folder_creation_defaults", { input });
  void broadcastVaultChange(null, "library").catch(() => undefined);
  return result;
}
