import { useEffect, useState } from "react";
import { EditorView } from "@codemirror/view";
import type { EditorSelection, Text } from "@codemirror/state";
import { undo, undoDepth, redo, redoDepth, selectAll } from "@codemirror/commands";
import { branch, command, ContextActionMenu } from "./ContextActionMenu";
import { folderMoveMenu } from "./folderMoveMenu";
import { runParagraphMenuAction } from "../paragraphReferences";
import { excerptRanges } from "../services/sideDrafts";
import type { ThoughtDocument, ThoughtFolder } from "../types";
import { addSelectionToTitle } from "../utils/selectionTitle";
import { insertFileReference } from "../fileReferenceExtensions";

type BodyTarget = { x: number; y: number; openedAt: number; editor?: { view: EditorView; id: string; side: boolean; doc: Text; selection: EditorSelection } };

function editorAtTarget(target: Element) {
  const direct = target.closest<HTMLElement>(".cm-editor[data-editor-document-id]");
  if (direct) return direct;
  const surface = target.closest("[data-side-draft-id], [data-editor-document-surface], .flow-card, .single-view");
  if (!surface) return null;
  return [...surface.querySelectorAll<HTMLElement>(".cm-editor[data-editor-document-id]")].find(editor =>
    editor.closest("[data-side-draft-id], [data-editor-document-surface], .flow-card, .single-view") === surface) ?? null;
}

async function pasteInto(view: EditorView) {
  if (document.execCommand("paste")) return;
  const selection = view.state.selection, doc = view.state.doc;
  const transfer = new DataTransfer();
  for (const item of await navigator.clipboard.read()) {
    for (const type of item.types) {
      const blob = await item.getType(type);
      if (type.startsWith("image/")) transfer.items.add(new File([blob], "剪贴板图片", { type }));
      else if (type === "text/plain") transfer.setData(type, await blob.text());
    }
  }
  if (view.dom.isConnected && view.state.doc === doc && selection.eq(view.state.selection)) {
    view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  }
}

export function EditorBodyMenu({ onLocate, onError, documents, folders, onMove, reorderBusy, onQuickCapture, sidebarHidden, onToggleSidebar, excerptShortcut, onPolish }: {
  onLocate: (id: string) => void;
  onError: (error: string) => void;
  documents: ReadonlyMap<string, ThoughtDocument>;
  folders: ThoughtFolder[];
  onMove: (id: string, folderId: string) => unknown;
  reorderBusy: boolean;
  onQuickCapture: () => unknown;
  sidebarHidden: boolean;
  onToggleSidebar: () => void;
  excerptShortcut?: string;
  /** Absent until a model has been chosen. */
  onPolish?: (id: string) => unknown;
}) {
  const [menu, setMenu] = useState<BodyTarget | null>(null);
  useEffect(() => {
    const open = (event: MouseEvent) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target || event.defaultPrevented || target.closest(
        "a, button, input, textarea, select, img, [role=menu], [role=dialog], [role=scrollbar], [inert], [data-private-editor], .flow-overview, .cm-panels, .cm-tooltip, .statusbar, .flow-statusbar"
      )) return;
      const host = editorAtTarget(target);
      const view = host && EditorView.findFromDOM(host);
      if (view?.composing) return;
      if (!view && !target.matches(".workspace, .flow-view") &&
          !target.closest("[data-editor-common-surface], .flow-stage, .workspace-empty-state, .workspace > .empty-state")) return;
      event.preventDefault();
      const rect = target.getBoundingClientRect();
      const position = event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: rect.left + 8, y: rect.top + 8 };
      setMenu({ ...position, openedAt: event.timeStamp, editor: view && host ? { view, id: host.dataset.editorDocumentId!,
        side: !!host.closest("[data-side-draft-id]"), doc: view.state.doc, selection: view.state.selection } : undefined });
    };
    window.addEventListener("contextmenu", open);
    return () => window.removeEventListener("contextmenu", open);
  }, []);
  if (!menu) return null;
  const close = () => setMenu(null);
  const editor = menu.editor;
  if (!editor) return <ContextActionMenu label="编辑区操作" position={menu} onClose={close} onError={onError}
    actions={[command("新建文档", onQuickCapture), command(sidebarHidden ? "显示侧栏" : "收起侧栏", onToggleSidebar)]} />;
  const { view, id, doc, selection, side } = editor;
  const main = !side && documents.get(id);
  const hasSelection = selection.ranges.some(range => !range.empty);
  // Passage commands use the main (last) passage when several are selected.
  const hasPassage = !selection.main.empty &&
    !!doc.sliceString(selection.main.from, selection.main.to).trim();
  // Excerpts carry every selected passage in document order.
  const passages = excerptRanges(selection.ranges);
  const hasExcerpt = passages.some(range => !!doc.sliceString(range.from, range.to).trim());
  const run = (operation: (view: EditorView) => unknown) => () => {
    if (!view.dom.isConnected || view.state.doc !== doc || view.dom.dataset.editorDocumentId !== id) return;
    if (!view.state.selection.eq(selection)) view.dispatch({ selection });
    view.focus();
    return operation(view);
  };
  const target: { documentId: string; name?: string } = { documentId: id };
  if (hasExcerpt) window.dispatchEvent(new CustomEvent("thoughtrail:side-target", { detail: target }));
  const destination = target.name ? `《${target.name}》` : "侧稿";
  const excerpt = (move: boolean) => run(() => {
    window.dispatchEvent(new CustomEvent("thoughtrail:side-excerpt", { detail: {
      documentId: id, ranges: passages, body: doc.toString(), move
    } }));
  });
  return <ContextActionMenu key={menu.openedAt} label="正文操作" position={menu} onClose={close} onError={onError}
    actions={[
      command("剪切", run(() => document.execCommand("cut")), { disabled: !hasSelection }),
      command("复制", run(() => document.execCommand("copy")), { disabled: !hasSelection }),
      command("粘贴", run(pasteInto)),
      // Cutting is the default excerpt (M37); copying keeps the passage in the body.
      main && !main.isDraft && hasExcerpt && command(`剪切到${destination}`, excerpt(true), { shortcut: excerptShortcut, divider: true }),
      main && !main.isDraft && hasExcerpt && command(`复制到${destination}`, excerpt(false)),
      hasPassage && command("在侧稿中备注", run(v => runParagraphMenuAction("annotate", v))),
      main && hasSelection && command("加入标题", run(addSelectionToTitle)),
      main && !main.isDraft && hasPassage && onPolish && command("润色", run(() => onPolish(id))),
      main && !hasSelection && command("在目录中定位", () => onLocate(id), { divider: true }),
      main && !hasSelection && !main.isDraft && main.status !== "trashed" && folderMoveMenu(folders, main.folderId,
        folderId => onMove(id, folderId), true, reorderBusy),
      branch("更多", [
        command("撤销", run(undo), { disabled: !undoDepth(view.state) }),
        command("重做", run(redo), { disabled: !redoDepth(view.state) }),
        command("全选", run(selectAll)),
        hasPassage && command("复制段落引用", run(v => runParagraphMenuAction("copy", v))),
        command("插入段落引用", run(v => runParagraphMenuAction("insert", v))),
        command("插入文件引用…", run(() => insertFileReference(id)))
      ])
    ]} />;
}
