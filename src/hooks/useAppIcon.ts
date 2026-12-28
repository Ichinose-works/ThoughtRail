import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { appIconObjectUrl, getAppIcon } from "../services/appIcon";

export function useAppIcon() {
  const [preview, setPreview] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let active = true, revision = 0, objectUrl: string | null = null;
    const refresh = async () => {
      const current = ++revision;
      try { const value = await getAppIcon(); if (active && revision === current) {
        const next = value.preview ? appIconObjectUrl(value.preview) : null;
        if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = next; setPreview(next); setError(null);
      } }
      catch (error) { if (active && revision === current) setError(String(error)); }
    };
    const unlisten = listen("thoughtrail:app-icon-changed", () => { void refresh(); });
    void unlisten.then(refresh).catch(error => { if (active) setError(String(error)); });
    return () => { active = false; if (objectUrl) URL.revokeObjectURL(objectUrl); void unlisten.then(stop => stop()).catch(() => {}); };
  }, []);
  return { preview, error };
}
