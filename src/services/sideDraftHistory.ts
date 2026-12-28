import { invoke } from "@tauri-apps/api/core";
import { signalSettingChange } from "./settingsSync";
import { flushSideDraftWrite, sideScopeKey, trackSideOperation, type SideDraft, type SideScope } from "./sideDrafts";

export interface HistoryItem {
  revision: number;
  createdAt: number;
  reason: string;
  name: string;
  excerpt: string;
}
export interface SideDraftHistory {
  current: SideDraft;
  items: HistoryItem[];
  selectedBody: string | null;
}

async function flush(scope: SideScope, sideId: string) {
  if (!await flushSideDraftWrite(scope, sideId)) throw new Error("请先处理这份侧稿的保存提示");
}

export async function readSideDraftHistory(scope: SideScope, sideId: string, revision: number | null) {
  await flush(scope, sideId);
  return invoke<SideDraftHistory>("read_side_draft_history", { ...scope, sideId, revision });
}

export function restoreSideDraftRevision(scope: SideScope, sideId: string, revision: number, expectedRevision: number) {
  return trackSideOperation((async () => {
    await flush(scope, sideId);
    await invoke("restore_side_draft_revision", { ...scope, sideId, revision, expectedRevision });
    signalSettingChange(sideScopeKey(scope));
    window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
  })());
}
