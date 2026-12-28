import { measuredInvoke as invoke } from "./diagnostics";

export interface FileSnapshot {
  id: string;
  sourcePath: string;
  fileName: string;
  relativePath: string;
  sha256: string;
  sizeBytes: number;
  createdAt: number;
  contentState?: "snapshot" | "pathOnly" | "released";
}
export const hasSnapshotContent = (snapshot: FileSnapshot) => !snapshot.contentState || snapshot.contentState === "snapshot";
export interface ResourcePreferences { snapshotLimitBytes: number }
export const getResourcePreferences = () => invoke<ResourcePreferences>("get_resource_preferences");
export const setResourcePreferences = (snapshotLimitBytes: number) => invoke<ResourcePreferences>("set_resource_preferences", { input: { snapshotLimitBytes } });
export interface ResourceItem {
  id: string; kind: "image" | "file" | "pending"; name: string; sourcePath: string | null; relativePath: string;
  sizeBytes: number; storedBytes: number; contentState: string;
  references: { current: number; trash: number; history: number; candidates: number };
  pendingImport: boolean; issue: string | null;
  documents?: { documentId: string; title: string; source: "current" | "history" | "trash" | "candidates" | "sideDraft" | "trashSideDraft"; count: number }[];
  referenceToken?: string; originalStatus?: string | null;
}
export interface ResourceInventory {
  databaseBytes: number; imageBytes: number; fileBytes: number; backupLogicalBytes: number; items: ResourceItem[];
  lastCleanup?: ResourceCleanupReport | null;
}
export interface ResourceCleanupInput { ids: string[]; releaseSnapshots: boolean; includeBackups: boolean; referenceTokens?: Record<string,string> }
export interface ResourceCleanupReport { processed: string[]; removedLogicalBytes: number; freedBytes: number; failures: string[] }
export const scanResources = () => invoke<ResourceInventory>("scan_resources");
export const cleanResources = (input: ResourceCleanupInput) => invoke<ResourceCleanupReport>("clean_resources", { input });
export const scheduleResourceCleanup = () => invoke<void>("schedule_resource_cleanup");
export const createTextAttachment = (text: string, extension: "txt" | "md") => invoke<FileSnapshot>("create_text_attachment", { text, extension });
export const importFileSnapshot = () => invoke<FileSnapshot | null>("import_file_snapshot");
export const getFileSnapshot = (id: string) => invoke<FileSnapshot>("get_file_snapshot", { input: { id } });
export const updateFileSnapshot = (id: string) => invoke<FileSnapshot>("update_file_snapshot", { input: { id } });
export const openFileSnapshot = (id: string, snapshot: boolean) => invoke<void>("open_file_snapshot", { input: { id, snapshot } });
export const copyFileSnapshot = (id: string) => invoke<boolean>("copy_file_snapshot", { input: { id } });
export const revealFileSnapshot = (id: string) => invoke<void>("reveal_file_snapshot", { input: { id } });

export type SnapshotComparison = { status: "equal" } | { status: "changed" } | { status: "unavailable"; reason: string };
export const compareFileSnapshot = (id: string) => invoke<SnapshotComparison>("compare_file_snapshot", { input: { id } });

// Only pending resource operations; body persistence remains in the existing editor/save chain.
const pending = new Set<Promise<boolean>>();
export async function runFileReferenceOperation(action: () => Promise<boolean>): Promise<boolean> {
  const task = Promise.resolve().then(action);
  pending.add(task);
  try { return await task; } finally { pending.delete(task); }
}
export async function waitForFileReferenceOperations(): Promise<boolean> {
  let succeeded = true;
  while (pending.size) {
    const results = await Promise.allSettled([...pending]);
    succeeded = results.every(result => result.status === "fulfilled" && result.value) && succeeded;
  }
  return succeeded;
}
