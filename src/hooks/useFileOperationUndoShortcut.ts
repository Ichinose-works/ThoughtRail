import { useEffect, useRef } from "react";
import { shortcutMatchesEvent } from "../utils/shortcutPreferences";

export function useFileOperationUndoShortcut(enabled: boolean, undo: () => Promise<void>) {
  const current = useRef({ enabled, undo }); current.current = { enabled, undo };
  useEffect(() => {
    let held = false;
    const down = (event: KeyboardEvent) => {
      if (!shortcutMatchesEvent("Ctrl+Alt+Z", event)) return;
      if (held && event.repeat) { event.preventDefault(); event.stopImmediatePropagation(); return; }
      const target = event.target instanceof Element ? event.target : null;
      if (!current.current.enabled || event.repeat ||
          target?.closest("input, textarea, select, [role=dialog]") ||
          document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      held = true;
      event.preventDefault(); event.stopImmediatePropagation();
      void current.current.undo();
    };
    const up = () => { held = false; };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", up);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", up);
    };
  }, []);
}
