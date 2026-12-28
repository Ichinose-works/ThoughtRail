import { useCallback, useEffect, useState } from "react";
import { registerWindowDocuments } from "../services/documentLifecycle";

export function useOpenDocumentLeases(libraryId: string | null, ids: string[], paused: boolean, temporaryPreviewIds: string[] = []) {
  const key = JSON.stringify([libraryId, [...new Set(ids)].sort(), [...new Set(temporaryPreviewIds)].sort()]);
  const [registered, setRegistered] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState(false);
  const retry = useCallback(() => setAttempt(value => value + 1), []);
  useEffect(() => {
    if (!libraryId || paused) return;
    let disposed = false;
    setPending(true);
    const [, documentIds, previews] = JSON.parse(key) as [string, string[], string[]];
    void registerWindowDocuments(documentIds, previews).then(() => {
      if (!disposed) { setRegistered(key); setError(null); }
    }, (reason) => {
      if (!disposed) setError(`无法登记当前编辑文档：${String(reason)}`);
    }).finally(() => { if (!disposed) setPending(false); });
    return () => { disposed = true; };
  }, [libraryId, key, paused, attempt]);
  return { ready: registered === key, error, retry, pending: pending || paused };
}
