import { EditorView } from "@codemirror/view";
import type { ChangeDesc } from "@codemirror/state";
import type { EditorScrollAnchor } from "../types";

export const IMAGE_LAYOUT_EVENT = "thoughtrail-image-layout";
export const IMAGE_LAYOUT_START_EVENT = "thoughtrail-image-layout-start";
export interface ImageLayoutChange { documentId?: string; changes?: ChangeDesc }

export function parseEditorScrollAnchor(value: unknown): EditorScrollAnchor | undefined {
  if (!value || typeof value !== "object") return undefined;
  const anchor = value as EditorScrollAnchor;
  if (!Number.isSafeInteger(anchor.position) || anchor.position < 0 || !Number.isFinite(anchor.offset) ||
      Math.abs(anchor.offset) > 1e7) return undefined;
  return { position: anchor.position, offset: anchor.offset, ...(anchor.image === true ? { image: true } : {}),
    ...(typeof anchor.imageRatio === "number" && anchor.imageRatio >= 0 && anchor.imageRatio <= 1
      ? { imageRatio: anchor.imageRatio } : {}) };
}

export function editorWithin(root: HTMLElement, documentId?: string): EditorView | null {
  for (const node of root.querySelectorAll<HTMLElement>(".cm-editor")) {
    if (!documentId || node.dataset.editorDocumentId === documentId) return EditorView.findFromDOM(node);
  }
  return null;
}

export function captureEditorScrollAnchor(root: HTMLElement, documentId?: string): EditorScrollAnchor | undefined {
  const view = editorWithin(root, documentId);
  if (!view) return undefined;
  const top = root.getBoundingClientRect().top;
  for (const element of view.contentDOM.querySelectorAll<HTMLElement>(".cm-line, .tr-image-preview")) {
    const rect = element.getBoundingClientRect();
    if (rect.height <= 0 || rect.bottom <= top) continue;
    if (element.dataset.imageFrom !== undefined) {
      return { position: Number(element.dataset.imageFrom), offset: rect.top - top, image: true,
        ...(rect.top < top ? { imageRatio: (top - rect.top) / rect.height } : {}) };
    }
    try { return { position: view.posAtDOM(element, 0), offset: rect.top - top }; }
    catch { /* A replaced line can disappear during a CodeMirror layout pass. */ }
  }
  return undefined;
}

/** Restore a content location without touching the cursor, selection or history. */
export function restoreEditorScrollAnchor(root: HTMLElement, anchor: EditorScrollAnchor, documentId?: string): boolean {
  const view = editorWithin(root, documentId);
  if (!view) return false;
  const position = Math.min(anchor.position, view.state.doc.length);
  const image = anchor.image ? [...view.contentDOM.querySelectorAll<HTMLElement>(".tr-image-preview")]
    .find(element => Number(element.dataset.imageFrom) === position) : undefined;
  let y: number;
  if (image) {
    const rect = image.getBoundingClientRect();
    y = rect.top + (anchor.imageRatio === undefined ? -anchor.offset : rect.height * anchor.imageRatio);
  } else {
    // captureEditorScrollAnchor stores the line box's top, not the glyph top.
    // coordsAtPos excludes line leading and would add half the extra line height
    // to every restoration after typing/resizing.
    y = view.documentTop + view.lineBlockAt(position).top - anchor.offset;
  }
  const difference = y - root.getBoundingClientRect().top;
  if (Math.abs(difference) > .5) root.scrollTop += difference;
  return true;
}

/** One controller for a single view's existing scroll state, including late image measurements. */
export function watchEditorScrollAnchor(root: HTMLElement, options: {
  documentId: string;
  initial?: EditorScrollAnchor;
  initialScrollTop: number;
  reveal?: boolean;
  onChange: (scrollTop: number, anchor: EditorScrollAnchor | undefined) => void;
}) {
  // The first ResizeObserver delivery can arrive after an explicit jump.
  // Start tracking the new position without restoring the previous one.
  let anchor = options.reveal ? undefined : options.initial;
  let initializing = !options.reveal;
  let atPageTop = false;
  let interacting = false;
  let captureFrame = 0, restoreFrame = 0, settledFrame = 0;
  let adjusting = false;
  const capture = () => {
    cancelAnimationFrame(captureFrame);
    captureFrame = requestAnimationFrame(() => {
      // React can replace the editor inside this same scroll container before
      // the old watcher's queued scroll capture is cleaned up.
      if (adjusting || initializing || !editorWithin(root, options.documentId)) return;
      // The top of the page includes the title above the first CodeMirror line.
      atPageTop = root.scrollTop <= 0.5;
      anchor = atPageTop ? undefined : captureEditorScrollAnchor(root, options.documentId);
      options.onChange(root.scrollTop, anchor);
      interacting = false;
    });
  };
  const restore = () => {
    if (interacting) { capture(); return; }
    cancelAnimationFrame(restoreFrame); cancelAnimationFrame(captureFrame); cancelAnimationFrame(settledFrame);
    adjusting = true;
    restoreFrame = requestAnimationFrame(() => {
      if (atPageTop) root.scrollTop = 0;
      else if (anchor) restoreEditorScrollAnchor(root, anchor, options.documentId);
      else if (initializing && editorWithin(root, options.documentId)) root.scrollTop = options.initialScrollTop;
      settledFrame = requestAnimationFrame(() => {
        adjusting = false;
        const view = editorWithin(root, options.documentId);
        if (view?.dom.dataset.imagesPending === "true") return;
        initializing = false;
        capture();
      });
    });
  };
  const userInput = () => {
    initializing = false; adjusting = false;
    interacting = true;
    cancelAnimationFrame(restoreFrame); cancelAnimationFrame(settledFrame);
    capture();
  };
  const inputs = ["wheel", "touchstart", "pointerdown", "keydown", "beforeinput"] as const;
  for (const type of inputs) root.addEventListener(type, userInput, { passive: true });
  root.addEventListener("scroll", capture, { passive: true });
  const beforeLayout = (event: Event) => {
    const detail = (event as CustomEvent<ImageLayoutChange>).detail;
    if (anchor && detail?.documentId === options.documentId && detail.changes) {
      anchor = { ...anchor, position: detail.changes.mapPos(Math.min(anchor.position, detail.changes.length), -1) };
    }
  };
  root.addEventListener(IMAGE_LAYOUT_START_EVENT, beforeLayout);
  root.addEventListener(IMAGE_LAYOUT_EVENT, restore);
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(restore) : undefined;
  const content = root.querySelector(".single-document");
  if (content) observer?.observe(content);
  if (!options.reveal) restore();
  return () => {
    observer?.disconnect();
    cancelAnimationFrame(captureFrame); cancelAnimationFrame(restoreFrame); cancelAnimationFrame(settledFrame);
    for (const type of inputs) root.removeEventListener(type, userInput);
    root.removeEventListener("scroll", capture); root.removeEventListener(IMAGE_LAYOUT_EVENT, restore);
    root.removeEventListener(IMAGE_LAYOUT_START_EVENT, beforeLayout);
  };
}
