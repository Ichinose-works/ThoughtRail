import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileReferenceMenu } from "./FileReferenceMenu";
import { Icon } from "./Icon";
import type { ArchivedSideDraft, SideDraftEntry } from "../services/sideDrafts";

interface ArchiveMenuProps {
  archived: readonly ArchivedSideDraft[];
  ready: boolean;
  onReopen: (draft: SideDraftEntry) => void;
  onDelete: (draft: SideDraftEntry, opener: HTMLButtonElement) => void;
}

export function SideDraftArchiveMenu({ archived, ready, onReopen, onDelete }: ArchiveMenuProps) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [context, setContext] = useState<{ draft: SideDraftEntry; anchor: HTMLButtonElement } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function dismiss() { setPoint(null); setContext(null); }
  function openAt(button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();
    setPoint({ x: rect.left, y: rect.bottom + 2 });
  }
  if (!archived.length && !point) return null;
  return <div className="side-draft-archive">
    <button ref={trigger} type="button" className="icon-button" aria-label="已关闭的侧稿" title="已关闭的侧稿" aria-haspopup="menu"
      disabled={!ready} aria-expanded={!!point}
      onPointerDown={event => { if (point) event.stopPropagation(); }}
      onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); openAt(event.currentTarget); } }}
      onClick={event => point ? dismiss() : openAt(event.currentTarget)}><Icon name="folder" size={17} /></button>
    {point && <FileReferenceMenu label="已关闭的侧稿" position={point} className="context-action-menu" busy={false} onClose={dismiss} closeOnBlur>
      {archived.map(draft => <button type="button" key={draft.id} role="menuitem" title={`重新打开《${draft.name}》`}
        onContextMenu={event => {
          event.preventDefault(); event.stopPropagation();
          setContext({ draft, anchor: event.currentTarget });
        }}
        onClick={() => { dismiss(); onReopen(draft); }}><span>{draft.name}</span></button>)}
      {context && archived.some(draft => draft.id === context.draft.id) && <FileReferenceMenu
        label="已关闭侧稿的操作" anchor={context.anchor} position={point} busy={false}
        className="context-action-menu" onClose={dismiss} onCollapse={() => setContext(null)}>
        <button type="button" role="menuitem" className="is-danger" onClick={() => {
          dismiss(); if (trigger.current) onDelete(context.draft, trigger.current);
        }}>删除…</button>
      </FileReferenceMenu>}
    </FileReferenceMenu>}
  </div>;
}

export function SideDraftDeleteDialog({ draft, passages = 0, onDelete, onCancel }: {
  draft: SideDraftEntry; passages?: number; onDelete: () => void; onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal?.();
    return () => element?.close?.();
  }, []);
  return createPortal(<dialog ref={dialog} className="ask-dialog side-draft-delete" role="dialog"
    aria-labelledby="side-draft-delete-title" aria-describedby="side-draft-delete-detail"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <h2 id="side-draft-delete-title">删除侧稿《{draft.name}》？</h2>
    <p id="side-draft-delete-detail">它的历史也会一起删除，不能恢复。{passages > 0 && `从正文收来的 ${passages} 段会回到正文。`}</p>
    <footer>
      <button type="button" className="secondary-dialog-action" autoFocus onClick={onCancel}>取消</button>
      <button type="button" className="primary-dialog-action is-danger" onClick={onDelete}>删除</button>
    </footer>
  </dialog>, document.querySelector(".app-shell") ?? document.body);
}
