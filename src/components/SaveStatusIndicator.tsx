import type { DocumentSaveStatus } from "../types";

export function SaveStatusIndicator({ status }: { status?: DocumentSaveStatus }) {
  const abnormal = status?.state === "error" || status?.state === "conflict";
  return <span className={`saved-state${abnormal ? ` saved-state--${status.state}` : ""}`}
    title={abnormal ? status.message : "自动保存功能已开启；最新输入可能仍在等待写入，关闭时会检查保存结果。"}
    role={abnormal ? "alert" : "status"}>
    <i />{abnormal ? "保存异常" : "自动保存已开启"}
    {abnormal && status.message && <span> · {status.message}</span>}
  </span>;
}
