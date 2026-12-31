import { useEffect, useState } from "react";
import type { ThoughtDocument } from "../types";
import { documentModifiedTime } from "../utils/documentTime";

/** Only mounted labels wake at their next bucket; no document/tree snapshot is refreshed. */
export function DocumentModifiedTime({ document, className = "", compact = false }: {
  document: Pick<ThoughtDocument, "updatedAt" | "displayModifiedAt" | "updatedLabel">; className?: string;
  /** Shorter wording for dense lists; anything touched within a day is marked as recent. */
  compact?: boolean;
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
  const recent = compact && timestamp !== undefined && now - timestamp < 24 * 60 * 60 * 1000;
  const label = compact ? value.label.replace(/前$| ago$/u, "").replace(`${new Date(now).getFullYear()}-`, "") : value.label;
  return <span className={`${className}${recent ? " is-recent" : ""}` || undefined} title={value.precise && `${document.displayModifiedAt === undefined ? "修改时间" : "本窗口输入时间（待保存）"}：${value.precise}`}>{label}</span>;
}
