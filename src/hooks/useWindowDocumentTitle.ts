import { useEffect } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { WindowLibraryContext } from "../services/windowing";

// Serialize IPC in this WebView, including StrictMode and library remounts.
let pendingTitle: Promise<unknown> = Promise.resolve();

export function useWindowDocumentTitle(
  context: WindowLibraryContext | null,
  quickMode: boolean,
  documentTitle: string | null,
  temporary = false,
  documentId?: string,
  tagViewId?: string
) {
  const libraryId = context?.libraryId;
  const generation = context?.bindingGeneration;
  useEffect(() => {
    if (!libraryId || generation === undefined) return;
    let disposed = false;
    pendingTitle = pendingTitle.catch(() => undefined).then(async () => {
      if (disposed) return;
      await invoke("set_window_document_title", { input: {
        libraryId, bindingGeneration: generation, documentTitle,
        ...(documentId ? { documentId } : {}),
        ...(tagViewId ? { tagViewId } : {}),
        ...(!quickMode && documentTitle ? { includeLibrary: true } : {}),
        ...(temporary ? { temporary: true } : {})
      } });
    }).catch((error) => {
      if (!disposed) console.warn("ThoughtRail 窗口显示标题更新失败", error);
    });
    return () => { disposed = true; };
  }, [libraryId, generation, documentId, documentTitle, tagViewId, quickMode, temporary]);
}
