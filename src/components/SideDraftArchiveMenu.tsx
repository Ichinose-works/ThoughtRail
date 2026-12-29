import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileReferenceMenu } from "./FileReferenceMenu";
import { Icon } from "./Icon";
import type { ArchivedSideDraft, SideDraftEntry } from "../services/sideDrafts";

interface ArchiveMenuProps {
  archived: readonly ArchivedSideDraft[];
  ready: boolean;
  current: SideDraftEntry | null;
  onCloseCurrent: (id: string) => void;
  onReopen: (draft: SideDraftEntry) => void;
  onDelete: (draft: SideDraftEntry, opener: HTMLButtonElement) => void;
}

export function SideDraftArchiveMenu({ archived, ready, current, onCloseCurrent, onReopen, onDelete }: ArchiveMenuProps) {
  const [point, setPoint] = useState<{ x: number; y: number } | null>(null);
  const [context, setContext] = useState<{ draft: SideDraftEntry; anchor: HTMLButtonElement } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  function dismiss() { setPoint(null); setContext(null); }
  function openAt(button: HTMLButtonElement) {
    const rect = button.getBoundingClientRect();
    setPoint({ x: rect.left, y: rect.bottom + 2 });
  }
  return <div className="side-draft-archive">
    <button ref={trigger} type="button" className="icon-button" aria-label="归档" title="归档" aria-haspopup="menu"
      disabled={!ready} aria-expanded={!!point}
      onPointerDown={event => { if (point) event.stopPropagation(); }}
      onKeyDown={event => { if (event.key === "ArrowDown") { event.preventDefault(); openAt(event.currentTarget); } }}
      onClick={event => point ? dismiss() : openAt(event.currentTarget)}><Icon name="archive" size={17} /></button>
    {point && <FileReferenceMenu label="侧稿归档" position={point} className="context-action-menu" busy={false} onClose={dismiss} closeOnBlur>
      <button type="button" role="menuitem" disabled={!current} onClick={() => {
        dismiss(); if (current) onCloseCurrent(current.id);
      }}>关闭当前侧稿</button>
      <div className="sidebar-context-menu__group-label">已归档</div>
      {!archived.length && <div className="side-draft-archive-empty" role="status">暂无归档侧稿</div>}
      {archived.map(draft => <button type="button" key={draft.id} role="menuitem" title={`重新打开《${draft.name}》`}
        onContextMenu={event => {
          event.preventDefault(); event.stopPropagation();
          setContext({ draft, anchor: event.currentTarget });
        }}
        onClick={() => { dismiss(); onReopen(draft); }}><span>{draft.name}</span></button>)}
      {context && archived.some(draft => draft.id === context.draft.id) && <FileReferenceMenu
        label="归档侧稿操作" anchor={context.anchor} position={point} busy={false}
        className="context-action-menu" onClose={dismiss} onCollapse={() => setContext(null)}>
        <button type="button" role="menuitem" className="is-danger" onClick={() => {
          dismiss(); if (trigger.current) onDelete(context.draft, trigger.current);
        }}>删除…</button>
      </FileReferenceMenu>}
    </FileReferenceMenu>}
  </div>;
}

export function SideDraftDeleteDialog({ draft, onDelete, onCancel }: {
  draft: SideDraftEntry; onDelete: () => void; onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal?.();
    return () => element?.close?.();
  }, []);
  return createPortal(<dialog ref={dialog} className="vault-dialog side-draft-delete" role="dialog"
    aria-labelledby="side-draft-delete-title" aria-describedby="side-draft-delete-detail"
    onCancel={event => { event.preventDefault(); onCancel(); }}>
    <header className="vault-dialog__header"><h2 id="side-draft-delete-title">删除《{draft.name}》？</h2></header>
    <p className="vault-dialog__body" id="side-draft-delete-detail">这份侧稿及其历史版本将被永久删除。</p>
    <footer className="vault-dialog__footer">
      <button type="button" autoFocus onClick={onCancel}>取消</button>
      <button type="button" className="is-danger" onClick={onDelete}>确认删除</button>
    </footer>
  </dialog>, document.querySelector(".app-shell") ?? document.body);
}
