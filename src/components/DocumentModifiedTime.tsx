import { useEffect, useState } from "react";
import type { ThoughtDocument } from "../types";
import { documentModifiedTime } from "../utils/documentTime";

/** Only mounted labels wake at their next bucket; no document/tree snapshot is refreshed. */
export function DocumentModifiedTime({ document, className }: {
  document: Pick<ThoughtDocument, "updatedAt" | "displayModifiedAt" | "updatedLabel">; className?: string
}) {
  const timestamp = document.displayModifiedAt ?? document.updatedAt;
  const [clockTick, tick] = useState(0);
  const now = Date.now();
  const value = timestamp === undefined ? { label: document.updatedLabel } : documentModifiedTime(timestamp, now);
  useEffect(() => {
    if (value.nextChangeAt === undefined) return;
    const timer = window.setTimeout(() => tick((value) => value + 1), Math.min(2_147_483_647, Math.max(1, value.nextChangeAt - Date.now())));
    return () => window.clearTimeout(timer);
  }, [timestamp, value.nextChangeAt, clockTick]);
  return <span className={className} title={value.precise && `${document.displayModifiedAt === undefined ? "修改时间" : "本窗口输入时间（待保存）"}：${value.precise}`}>{value.label}</span>;
}
