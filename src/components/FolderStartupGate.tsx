import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { WindowLoading } from "./WindowLoading";

/** Mounted after library binding; never restores another scope on resolution failure. */
export function FolderStartupGate({ path, children }: {
  path?: string | null; children: (folderId: string | null) => ReactNode;
}) {
  const [result, setResult] = useState<{ id?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let current = true;
    void invoke<string>("resolve_startup_folder", { path }).then(id => {
      if (current) setResult({ id });
    }).catch(error => { if (current) setResult({ error: String(error) }); });
    return () => { current = false; };
  }, [path]);
  if (!path) return children(null);
  if (!result?.id) return <WindowLoading error={result?.error} />;
  return children(result.id);
}
