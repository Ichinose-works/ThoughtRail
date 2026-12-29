import { useEffect, useRef, type RefObject } from "react";

/** Escape for a panel, also after a click or a removed button has left the focus on the page itself. */
export function useEscapeKey(root: RefObject<HTMLElement | null>, onEscape: () => void) {
  const latest = useRef(onEscape);
  latest.current = onEscape;
  useEffect(() => {
    const handle = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      const target = event.target as Node | null;
      if (target !== document.body && !root.current?.contains(target)) return;
      event.preventDefault();
      latest.current();
    };
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [root]);
}
