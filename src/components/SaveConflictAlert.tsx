interface SaveConflictAlertProps {
  count: number;
  documentTitle?: string;
  message?: string;
  busy?: boolean;
  onReload: () => void;
  onOverwrite: () => void;
}

export function SaveConflictAlert({
  count,
  documentTitle,
  message,
  busy = false,
  onReload,
  onOverwrite
}: SaveConflictAlertProps) {
  if (count < 1) return null;

  return (
    <div className="save-conflict-alert" role="alert" title={message}>
      <div>
        <strong>{count > 1 ? `${count} 篇文档存在窗口冲突` : "检测到窗口编辑冲突"}</strong>
        <span>
          {documentTitle ? `《${documentTitle}》` : "当前文档"}的本窗口文字仍完整保留，请选择采用哪一版。
        </span>
      </div>
      <div className="save-conflict-alert__actions">
        <button type="button" disabled={busy} onClick={onReload}>
          采用其他窗口版本
        </button>
        <button type="button" className="is-primary" disabled={busy} onClick={onOverwrite}>
          {busy ? "正在处理…" : "保留本窗口版本"}
        </button>
      </div>
    </div>
  );
}
