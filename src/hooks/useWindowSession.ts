import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { captureSessionGeometry, saveWindowSession, WindowSessionWriter, type WindowSessionPayload } from "../services/windowSessions";
import { isTauriRuntime } from "../services/vault";

export function useWindowSession(capture: RefObject<(() => WindowSessionPayload | null) | null>, generation: number | undefined, enabled: boolean) {
  const [error, setError] = useState<string | null>(null);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const busy = useRef(false);
  const writer = useRef<{ generation: number; value: WindowSessionWriter } | null>(null);
  // Timer and blur saves may reuse unchanged window geometry; explicit saves read it again.
  const flush = useCallback((options?: { reuseGeometry?: boolean }): Promise<void> => {
    const reuseGeometry = options?.reuseGeometry === true;
    if (!enabled || generation === undefined || !isTauriRuntime()) return Promise.resolve();
    if (writer.current?.generation !== generation) writer.current = { generation,
      value: new WindowSessionWriter(payload => saveWindowSession(generation,payload)) };
    const target = writer.current.value;
    busy.current = true;
    const next = pending.current.catch(() => {}).then(async () => {
      const payload = capture.current?.();
      if (!payload) return;
      await target.save(await captureSessionGeometry(payload, { reuseGeometry }));
      setError(null);
    });
    pending.current = next;
    void next.catch(error => setError(`窗口恢复记录尚未保存：${String(error)}`)).finally(() => {
      if (pending.current === next) busy.current = false;
    });
    return next;
  }, [capture,enabled,generation]);
  useEffect(() => {
    if (!enabled || !isTauriRuntime()) return;
    const save = (reuseGeometry: boolean) => { if (!busy.current) void flush({ reuseGeometry }).catch(() => {}); };
    const periodic = () => save(true);
    // Minimizing and restoring change visibility; read the native state for those.
    const visibility = () => save(false);
    save(false);
    const timer = window.setInterval(periodic,750);
    window.addEventListener("blur",periodic);
    document.addEventListener("visibilitychange",visibility);
    return () => {
      window.clearInterval(timer);window.removeEventListener("blur",periodic);
      document.removeEventListener("visibilitychange",visibility);
    };
  }, [enabled,flush]);
  return { flush, error };
}
