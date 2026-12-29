import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet } from "@codemirror/view";
import { isolateHistory } from "@codemirror/commands";
import { createTextAttachment, getFileSnapshot, hasSnapshotContent, openFileSnapshot, type FileSnapshot } from "./services/fileSnapshots";
import { editorWithin } from "./utils/editorScrollAnchor";
import { resourceMarkdownInsertion } from "./utils/resourceInsertion";
import { resourceDecorations } from "./resourceDecorations";
import { bindResourceSourceClick } from "./resourceSourceClick";
import { tell } from "./components/AskDialog";
import { resourceSelectionLayoutChanged, resourceSourceSelectionExtensions } from "./resourceSourceSelection";
import { bindResourceObject, deleteResourceObject, selectResourceObject } from "./resourceObject";

export const OPEN_FILE_REFERENCE = "thoughtrail-file-reference";
const metadataCache = new WeakMap<EditorView, Map<string, Promise<FileSnapshot>>>();
function refreshResourceBadge(view: EditorView, card: HTMLElement, id: string) {
  let cache = metadataCache.get(view);
  if (!cache) { cache = new Map(); metadataCache.set(view, cache); }
  let pending = cache.get(id);
  if (!pending) { pending = Promise.resolve().then(() => getFileSnapshot(id)); cache.set(id, pending); }
  const currentCache = cache;
  void pending.then(snapshot => {
    if (!card.isConnected || metadataCache.get(view) !== currentCache) return;
    card.querySelector(".tr-file-path-only")?.remove();
    if (hasSnapshotContent(snapshot)) return;
    const badge = document.createElement("small"); badge.className = "tr-file-path-only"; badge.textContent = "仅链接原文件";
    badge.title = snapshot.contentState === "released" ? "已主动释放快照内容，历史仍保留引用和原路径" : "文件超过快照大小上限，未复制原文件";
    card.insertBefore(badge, card.querySelector("button"));
    view.requestMeasure();
  }).catch(() => { currentCache.delete(id); });
}
const metadataRefresh = ViewPlugin.fromClass(class {
  refresh = () => {
    metadataCache.delete(this.view);
    this.view.dom.querySelectorAll<HTMLElement>(".tr-file-card[data-snapshot-id]").forEach(card => refreshResourceBadge(this.view, card, card.dataset.snapshotId!));
  };
  constructor(readonly view: EditorView) { window.addEventListener("thoughtrail-resource-state-changed", this.refresh); }
  destroy() { window.removeEventListener("thoughtrail-resource-state-changed", this.refresh); metadataCache.delete(this.view); }
});
export interface FileReference { id: string; name: string; from: number; to: number }
export interface FileReferenceRequest {
  snapshotId: string | null;
  initialError?: string;
  menuPosition?: { x: number; y: number };
  editSource?: () => void;
  selectObject?: () => void;
  deleteObject?: () => void;
  apply: (snapshot: FileSnapshot) => void;
  cancel: () => void;
}
export function fileReferences(body: string): FileReference[] {
  const result: FileReference[] = [];
  const expression = /\[((?:\\.|[^\]\\\n])*)\]\(thoughtrail-file:\/\/([\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})\)/g;
  for (const match of body.matchAll(expression)) result.push({ id: match[2], name: match[1].replace(/\\(.)/g, "$1"), from: match.index!, to: match.index! + match[0].length });
  return result;
}
export const fileReferenceMarkdown = (snapshot: Pick<FileSnapshot, "id" | "fileName">) =>
  `[${snapshot.fileName.replace(/[\\[\]\n\r]/g, c => /[\n\r]/.test(c) ? " " : `\\${c}`)}](thoughtrail-file://${snapshot.id})`;

interface Bookmark { id: string; from: number; to: number; expected: string | null }
const begin = StateEffect.define<Bookmark>(), end = StateEffect.define<string>();
const bookmarks = StateField.define<ReadonlyMap<string, Bookmark>>({
  create: () => new Map(),
  update(current, tr) {
    const next = new Map([...current].map(([id, mark]) => [id, tr.docChanged ? { ...mark,
      from: tr.changes.mapPos(mark.from, 1), to: tr.changes.mapPos(mark.to, mark.expected === null ? 1 : -1) } : mark]));
    for (const effect of tr.effects) {
      if (effect.is(begin)) next.set(effect.value.id, effect.value);
      if (effect.is(end)) next.delete(effect.value);
    }
    return next;
  }
});

export function captureResourceInsertion(view: EditorView, position: number, reference: FileReference | null = null) {
  const id = crypto.randomUUID();
  view.dispatch({ effects: begin.of({ id, from: reference?.from ?? position, to: reference?.to ?? position,
    expected: reference ? view.state.sliceDoc(reference.from, reference.to) : null }) });
  const currentMark = () => {
    if (!view.dom.isConnected) throw new Error("目标编辑器已关闭，请重新打开文档。");
    const mark = view.state.field(bookmarks).get(id);
    if (!mark || mark.to < mark.from || (mark.expected !== null && view.state.sliceDoc(mark.from, mark.to) !== mark.expected)) {
      throw new Error("原文件引用已被修改，未覆盖当前正文；请重新选择要更新的文件卡片。");
    }
    return mark;
  };
  return {
    apply(markdown: string) {
      const mark = currentMark();
      const insert = mark.expected === null ? resourceMarkdownInsertion(view.state.doc.toString(), mark.from, markdown) : markdown;
      view.dispatch({ changes: { from: mark.from, to: mark.to, insert }, effects: end.of(id),
        annotations: isolateHistory.of("full"), userEvent: "input.fileSnapshot" });
    },
    editSource() {
      const mark = view.state.field(bookmarks).get(id);
      if (mark && view.dom.isConnected) { view.dispatch({ selection: { anchor: view.state.doc.lineAt(mark.from).to }, scrollIntoView: true }); view.focus(); }
    },
    selectObject() { selectResourceObject(view, { ...currentMark(), kind: "file" }); },
    deleteObject() { deleteResourceObject(view, { ...currentMark(), kind: "file" }); },
    cancel() { if (view.dom.isConnected) view.dispatch({ effects: end.of(id) }); }
  };
}
function showFileReference(view: EditorView, reference: FileReference | null, initialError?: string, menuPosition?: { x: number; y: number }) {
  const insertion = captureResourceInsertion(view, view.state.selection.main.to, reference);
  const request: FileReferenceRequest = {
    snapshotId: reference?.id ?? null, initialError, menuPosition,
    editSource: reference ? insertion.editSource : undefined,
    selectObject: reference ? insertion.selectObject : undefined,
    deleteObject: reference && !view.state.readOnly ? insertion.deleteObject : undefined,
    apply: snapshot => insertion.apply(fileReferenceMarkdown(snapshot)),
    cancel: insertion.cancel
  };
  view.dom.dispatchEvent(new CustomEvent(OPEN_FILE_REFERENCE, { detail: request, bubbles: true }));
}

export function pasteTextAttachment(view: EditorView, extension: "txt" | "md") {
  if (view.composing) return false;
  const insertion = captureResourceInsertion(view, view.state.selection.main.to);
  void (async () => {
    const text = await navigator.clipboard.readText();
    if (!text) throw new Error("剪贴板没有文本");
    if (!view.dom.isConnected) throw new Error("目标编辑器已关闭");
    const attachment = await createTextAttachment(text, extension);
    insertion.apply(fileReferenceMarkdown(attachment));
  })().catch(error => { insertion.cancel(); void tell("没有插入附件", String(error)); });
  return true;
}

export function insertFileReference(documentId: string): boolean {
  const view = editorWithin(document.body, documentId);
  // Not into a text that a history or the trash covers.
  if (!view || view.dom.closest("[inert]")) return false;
  showFileReference(view, null); return true;
}

class FileCard extends WidgetType {
  constructor(readonly reference: FileReference) { super(); }
  eq(other: FileCard) { return this.reference.id === other.reference.id && this.reference.from === other.reference.from && this.reference.to === other.reference.to && this.reference.name === other.reference.name; }
  toDOM(view: EditorView) {
    const block = document.createElement("div"); block.className = "tr-file-block";
    const card = document.createElement("div"); card.className = "tr-file-card";
    bindResourceSourceClick(block, view, this.reference.from, () => {
      void openFileSnapshot(this.reference.id, false).catch(error => {
        if (view.dom.isConnected) showFileReference(view, this.reference, String(error));
      });
    });
    card.dataset.snapshotId = this.reference.id;
    const name = document.createElement("strong");
    const fileName = this.reference.name || "文件快照";
    const dot = fileName.lastIndexOf(".");
    const extensionAt = dot > 0 && fileName.length - dot <= 17 ? dot : fileName.length;
    const base = document.createElement("span"); base.className = "tr-file-name-base";
    base.textContent = fileName.slice(0, extensionAt); name.append(base);
    if (extensionAt < fileName.length) {
      const extension = document.createElement("span"); extension.className = "tr-file-name-extension";
      extension.textContent = fileName.slice(extensionAt); name.append(extension);
    }
    name.title = this.reference.name;
    card.addEventListener("mousedown", event => event.preventDefault());
    bindResourceObject(card, view, { ...this.reference, kind: "file" },
      position => showFileReference(view, this.reference, undefined, position));
    const button = document.createElement("button"); button.type = "button"; button.title = "文件选项";
    button.setAttribute("aria-label", `文件选项：${this.reference.name}`);
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 18 18"); icon.setAttribute("aria-hidden", "true");
    for (const x of [4, 9, 14]) {
      const dot = document.createElementNS("http://www.w3.org/2000/svg", "circle");
      dot.setAttribute("cx", String(x)); dot.setAttribute("cy", "9"); dot.setAttribute("r", "1.5"); icon.append(dot);
    }
    button.append(icon);
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", () => showFileReference(view, this.reference));
    card.append(name, button); block.append(card);
    refreshResourceBadge(view, card, this.reference.id);
    return block;
  }
  ignoreEvent() { return true; }
}
const cards = StateField.define<DecorationSet>({
  create: state => decorations(state),
  update: (value, tr) => tr.docChanged || resourceSelectionLayoutChanged(tr)
    ? decorations(tr.state) : value,
  provide: field => EditorView.decorations.from(field)
});
function decorations(state: EditorState) {
  return Decoration.set(fileReferences(state.doc.toString()).flatMap(reference =>
    resourceDecorations(state, reference.from, reference.to, new FileCard(reference))), true);
}
export const fileReferenceExtensions = [resourceSourceSelectionExtensions, bookmarks, cards, metadataRefresh];
