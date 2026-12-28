import { useEffect, useRef } from "react";
import { shortcutMatchesEvent } from "../utils/shortcutPreferences";

export function useCloseTabShortcut(options: {
  enabled: boolean;
  activeTabId: string | null;
  shortcut: string;
  blocked: () => boolean;
  onClose: (documentId: string) => void;
}) {
  const current = useRef(options);
  current.current = options;
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest(".side-draft-panel")) return;
      const state = current.current;
      if (!state.enabled || !shortcutMatchesEvent(state.shortcut, event) ||
        document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // Claim the binding before CodeMirror/WebView defaults. Repeated keys and
      // in-flight closes cannot fall through or close a newly selected tab.
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || state.blocked() || !state.activeTabId) return;
      state.onClose(state.activeTabId);
    }
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, []);
}
