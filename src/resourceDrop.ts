import type { EditorView } from "@codemirror/view";
import type { ImageAsset } from "./types";
import { captureResourceInsertion, fileReferenceMarkdown } from "./fileReferenceExtensions";
import { importDroppedFiles } from "./services/fileDrop";
import { runFileReferenceOperation } from "./services/fileSnapshots";
import { imageAltFromFileName, isSupportedImageFile } from "./utils/images";

export const FILE_IMPORT_ERROR = "thoughtrail-file-import-error";
export function droppedFiles(transfer: DataTransfer | null): File[] {
  return transfer ? Array.from(transfer.files) : [];
}
export function isExternalFileTransfer(transfer: DataTransfer | null): boolean {
  return Boolean(transfer && Array.from(transfer.types).includes("Files"));
}

/** Resolve only the editor's own body surfaces, never a neighbouring flow card. */
export function resourceDropPosition(view: EditorView, event: Pick<DragEvent, "target" | "clientX" | "clientY">): number | null {
  const target = event.target;
  if (!(target instanceof HTMLElement) || target.closest("button, input, textarea, a, [role=button], .cm-widgetBuffer, .tr-image-preview, .tr-file-block")) return null;
  const inContent = view.contentDOM.contains(target);
  if (!inContent && !target.matches(".single-view, .side-draft-content, .single-document, .flow-card, .markdown-editor, .cm-editor, .cm-scroller")) return null;
  const bounds = target.getBoundingClientRect();
  if ((target.offsetWidth > target.clientWidth && event.clientX >= bounds.left + target.clientLeft + target.clientWidth) ||
      (target.offsetHeight > target.clientHeight && event.clientY >= bounds.top + target.clientTop + target.clientHeight)) return null;
  const content = view.contentDOM.getBoundingClientRect();
  if (event.clientY < content.top) return null;
  if (event.clientY >= content.bottom) return view.state.doc.length;
  return view.posAtCoords({ x: Math.max(content.left, Math.min(content.right - 1,event.clientX)), y:event.clientY }) ?? null;
}

export function installResourceDropHandlers(view: EditorView, imageImporter: () => ((file: File) => Promise<ImageAsset>) | undefined): () => void {
  const surface = view.dom.closest<HTMLElement>(".flow-card, .single-view, .side-draft-content") ?? view.dom.parentElement ?? view.dom;
  const handle = (event: DragEvent) => {
    if (!isExternalFileTransfer(event.dataTransfer)) return;
    const position = resourceDropPosition(view,event);
    if (position === null) return;
    event.preventDefault();
    // Capture before CodeMirror's native file-as-text fallback. Text drags and
    // sidebar drags never enter this branch.
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (event.type === "drop") {
      const files = droppedFiles(event.dataTransfer);
      if (files.length) void importResourcesAt(view,files,position,imageImporter());
    }
  };
  surface.addEventListener("dragover",handle,true);
  surface.addEventListener("drop",handle,true);
  return () => { surface.removeEventListener("dragover",handle,true); surface.removeEventListener("drop",handle,true); };
}
export function importResourcesAt(view: EditorView, files: File[], position: number, importImage?: (file: File) => Promise<ImageAsset>) {
  const insertion = captureResourceInsertion(view, position);
  return runFileReferenceOperation(async () => {
    const errors: string[] = [], markdown = new Map<File, string>();
    try {
      const ordinary = files.filter(file => !isSupportedImageFile(file));
      if (ordinary.length) {
        try {
          const result = await importDroppedFiles(ordinary);
          errors.push(...result.errors);
          result.snapshots.forEach((snapshot, index) => markdown.set(ordinary[result.indices[index]], fileReferenceMarkdown(snapshot)));
        } catch (error) { errors.push(String(error)); }
      }
      for (const file of files.filter(isSupportedImageFile)) {
        try {
          if (!importImage) throw new Error("当前编辑器不能插入图片");
          const asset = await importImage(file);
          markdown.set(file, `![${imageAltFromFileName(file.name)}](thoughtrail-asset://${asset.id})`);
        } catch (error) { errors.push(`${file.name}：${String(error)}`); }
      }
      const content = files.map(file => markdown.get(file)).filter(Boolean).join("\n");
      if (content) insertion.apply(content);
    } catch (error) { errors.push(String(error)); }
    finally { insertion.cancel(); }
    if (errors.length) window.dispatchEvent(new CustomEvent(FILE_IMPORT_ERROR, { detail: errors.join("\n") }));
    return errors.length === 0;
  });
}
