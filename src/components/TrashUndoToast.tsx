import { Icon } from "./Icon";
interface TrashUndoToastProps {
  titles?: readonly string[];
  message?: string;
  busyMessage?: string;
  actionLabel?: string;
  shortcut?: string;
  busy: boolean;
  onUndo?: () => void;
  onDismiss: () => void;
}

export function trashUndoMessage(titles: readonly string[]): string {
  if (titles.length === 0) return "文档已移入回收站";
  if (titles.length === 1) return `《${titles[0]}》已移入回收站`;
  return `${titles.length} 篇文档已移入回收站`;
}

export function TrashUndoToast({
  titles = [],
  message,
  busyMessage = "正在撤销…",
  actionLabel = "撤销",
  shortcut,
  busy,
  onUndo,
  onDismiss
}: TrashUndoToastProps) {
  return (
    <div className="trash-undo-toast" role="status" aria-live="polite">
      <span>{busy ? busyMessage : message ?? trashUndoMessage(titles)}</span>
      {onUndo && <button type="button" className="trash-undo-toast__undo" disabled={busy} onClick={onUndo}>
        {actionLabel}
      </button>}
      {shortcut && <kbd>{shortcut}</kbd>}
      <button type="button" aria-label="关闭提示" disabled={busy} onClick={onDismiss}>
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}
