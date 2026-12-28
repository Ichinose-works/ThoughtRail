import { useEffect, useRef } from "react";
import { shortcutMatchesEvent } from "../utils/shortcutPreferences";

export function useCycleTabShortcut(options: {
  enabled: boolean;
  tabIds: readonly string[];
  activeTabId: string | null;
  nextShortcut: string;
  previousShortcut: string;
  blocked: () => boolean;
  onActivate: (id: string) => Promise<unknown> | void;
  onError: (error: unknown) => void;
}) {
  const current = useRef(options);
  current.current = options;
  useEffect(() => {
    let pending = false;
    function handleKey(event: KeyboardEvent) {
      if (event.target instanceof Element && event.target.closest(".side-draft-panel")) return;
      const state = current.current;
      if (!state.enabled || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const direction = shortcutMatchesEvent(state.nextShortcut, event) ? 1
        : shortcutMatchesEvent(state.previousShortcut, event) ? -1 : 0;
      if (!direction) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat || pending || state.blocked() || state.tabIds.length < 2) return;
      const index = state.tabIds.indexOf(state.activeTabId ?? "");
      const next = index < 0 ? (direction === 1 ? 0 : state.tabIds.length - 1)
        : (index + direction + state.tabIds.length) % state.tabIds.length;
      pending = true;
      // The existing activation chain owns saving and reports navigation failures.
      Promise.resolve().then(() => state.onActivate(state.tabIds[next]))
        .catch(state.onError).finally(() => { pending = false; });
    }
    window.addEventListener("keydown", handleKey, true);
    return () => window.removeEventListener("keydown", handleKey, true);
  }, []);
}
