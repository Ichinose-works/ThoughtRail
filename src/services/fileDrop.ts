import { Channel } from "@tauri-apps/api/core";
import { invoke } from "./ipc";
import type { FileSnapshot } from "./fileSnapshots";

export interface FileDropResult { snapshots: FileSnapshot[]; indices: number[]; errors: string[] }
type FileBridge = { postMessageWithAdditionalObjects(message: unknown, files: File[]): void };
export async function importDroppedFiles(files: File[]): Promise<FileDropResult> {
  const bridge = (window as Window & { chrome?: { webview?: FileBridge } }).chrome?.webview;
  if (!bridge?.postMessageWithAdditionalObjects) throw new Error("当前无法取得原文件路径，请使用插入文件引用入口。");
  if (!files.length || files.length > 32) throw new Error("每次请拖入 1～32 个普通文件。");
  return new Promise((resolve, reject) => {
    const requestId = crypto.randomUUID();
    const onEvent = new Channel<FileDropResult>();
    onEvent.onmessage = resolve;
    void invoke<void>("prepare_file_drop", { requestId, onEvent }).then(() => {
      // Wry consumes string messages first; object messages stop its event chain.
      // The host is ready before transferring DOM Files. No caller path strings.
      bridge.postMessageWithAdditionalObjects(JSON.stringify({ type: "thoughtrail-file-drop", requestId }), files);
    }).catch(reject);
  });
}
