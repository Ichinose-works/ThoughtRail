interface SaveFailureAlertProps {
  count: number;
  message?: string;
  onRetry: () => void;
}

export function SaveFailureAlert({ count, message, onRetry }: SaveFailureAlertProps) {
  if (count < 1) return null;

  return (
    <div className="save-failure-alert" role="alert" title={message}>
      <div>
        <strong>{count} 篇文档保存失败</strong>
        <span>正文仍保留在当前窗口，尚未写入本地想法库。</span>
      </div>
      <button type="button" onClick={onRetry}>
        重试保存
      </button>
    </div>
  );
}
