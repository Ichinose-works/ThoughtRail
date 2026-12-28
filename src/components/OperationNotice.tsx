import { useCallback, useEffect, useState, type CSSProperties } from "react";

export type OperationNoticeValue = string | { message: string; expiresAt: number | null };
const LIFETIME = 1900;
const FADE = 150;

/** One result per existing operation surface. Warnings explicitly opt out of expiry. */
export function useOperationNotice() {
  const [notice, setNotice] = useState<OperationNoticeValue | null>(null);
  const publish = useCallback((message: string | null, persistent = false) => {
    setNotice(message === null ? null : { message, expiresAt: persistent ? null : Date.now() + LIFETIME });
  }, []);
  return [notice, publish] as const;
}

export function OperationNotice({ notice, className = "dialog-message", as: Tag = "div" }: {
  notice: OperationNoticeValue | null | undefined; className?: string; as?: "div" | "small";
}) {
  const [started, setStarted] = useState(() => ({ notice, at: Date.now() }));
  const [, refresh] = useState(0);
  if (started.notice !== notice) setStarted({ notice, at: Date.now() });
  const expiresAt = typeof notice === "string" ? started.at + LIFETIME : notice?.expiresAt;
  const remaining = expiresAt == null ? null : expiresAt - Date.now();
  useEffect(() => {
    if (expiresAt == null) return;
    const timer = window.setTimeout(() => refresh((value) => value + 1), Math.max(0, expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [notice, expiresAt]);
  if (!notice || (remaining !== null && remaining <= 0)) return null;
  return <Tag key={expiresAt ?? "persistent"} role="status"
    className={`${className}${remaining === null ? "" : " operation-notice--expires"}`}
    style={remaining === null ? undefined : { "--notice-fade-delay": `${Math.max(0, remaining - FADE)}ms` } as CSSProperties}>
    {typeof notice === "string" ? notice : notice.message}
  </Tag>;
}
