import { useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

export const SIDEBAR_LIST_DURATION = 170;
const reducedQuery = "(prefers-reduced-motion: reduce)";
const reducedSnapshot = () => typeof matchMedia !== "function" || matchMedia(reducedQuery).matches;
function subscribeReducedMotion(notify: () => void) {
  if (typeof matchMedia !== "function") return () => undefined;
  const media = matchMedia(reducedQuery);
  media.addEventListener("change", notify);
  return () => media.removeEventListener("change", notify);
}
export function useReducedSidebarMotion() {
  return useSyncExternalStore(subscribeReducedMotion, reducedSnapshot, () => true);
}

/** Retains only exiting content; open remains the caller's authoritative state. */
export function SidebarCollapse({ open, enabled = true, children }: {
  open: boolean;
  enabled?: boolean;
  children: ReactNode;
}) {
  const reduced = useReducedSidebarMotion();
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [present, setPresent] = useState(open);
  const previous = useRef({ open, enabled });

  useLayoutEffect(() => {
    const element = outer.current!;
    const content = inner.current!;
    const before = previous.current;
    previous.current = { open, enabled };
    let animation: Animation | undefined;
    let disposed = false;
    const finish = () => {
      element.style.height = open ? "auto" : "0px";
      animation?.cancel();
      animation = undefined;
      setPresent(open);
    };
    if (!enabled || !before.enabled || reduced || typeof element.animate !== "function" ||
        before.open === open) {
      finish();
      return;
    }
    if (open) setPresent(true);
    const start = !before.open && !present ? 0 : element.getBoundingClientRect().height;
    const run = (from: number) => {
      const target = open ? content.getBoundingClientRect().height : 0;
      animation?.cancel();
      element.style.height = `${target}px`;
      const current = element.animate([{ height: `${from}px` }, { height: `${target}px` }], {
        duration: SIDEBAR_LIST_DURATION, easing: "cubic-bezier(.2, 0, 0, 1)", fill: "both"
      });
      animation = current;
      current.onfinish = () => { if (!disposed && animation === current) finish(); };
    };
    run(start);
    // Async list content may change while opening. Retarget its measured size.
    let naturalHeight = content.getBoundingClientRect().height;
    const observer = new ResizeObserver(() => {
      const height = content.getBoundingClientRect().height;
      if (open && animation && Math.abs(height - naturalHeight) > .5) {
        run(element.getBoundingClientRect().height);
      }
      naturalHeight = height;
    });
    observer.observe(content);
    return () => {
      disposed = true;
      observer.disconnect();
      // Capture the in-flight height before cancelling so a reversal starts here.
      if (animation) element.style.height = `${element.getBoundingClientRect().height}px`;
      animation?.cancel();
    };
    // present is retained DOM, not an animation trigger.
  }, [open, enabled, reduced]);

  return <div ref={outer} className="sidebar-collapse" hidden={!open && !present}
    aria-hidden={!open} inert={!open}>
    <div ref={inner} className="sidebar-collapse__content">{open || present ? children : null}</div>
  </div>;
}
