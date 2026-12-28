// Window close, library switch and batch parking can all settle the same open editor.
let saveEditor: ((documentId?: string) => Promise<boolean>) | undefined;

export function registerPrivateEditor(save: (documentId?: string) => Promise<boolean>) {
  saveEditor = save;
  return () => { if (saveEditor === save) saveEditor = undefined; };
}

export async function settlePrivateEditor(documentId?: string): Promise<boolean> {
  return saveEditor ? saveEditor(documentId) : true;
}

export interface PrivateChange {
  libraryId: string;
  documentId: string;
  hidden: boolean;
}

export function onDocumentHidden(listener: (documentId: string) => void) {
  const receive = (event: Event) => {
    const change = (event as CustomEvent<PrivateChange>).detail;
    if (change?.hidden) listener(change.documentId);
  };
  window.addEventListener("thoughtrail:privacy-changed", receive);
  return () => window.removeEventListener("thoughtrail:privacy-changed", receive);
}

export function resourceEditorOwner(target: EventTarget | null) {
  if (!(target instanceof Element)) return undefined;
  return target.closest<HTMLElement>("[data-side-owner-id]")?.dataset.sideOwnerId
    ?? target.closest<HTMLElement>("[data-editor-document-id]")?.dataset.editorDocumentId;
}
