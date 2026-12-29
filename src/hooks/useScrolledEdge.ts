import { useLayoutEffect } from "react";

/** Marks a pane whose text has gone under its toolbar. `page` names what is on show, so a new page starts unmarked. */
export function useScrolledEdge(pane: string, page: unknown) {
  useLayoutEffect(() => {
    const root = document.querySelector<HTMLElement>(pane);
    if (!root) return;
    const mark = () => root.toggleAttribute("data-scrolled", [...root.querySelectorAll(".single-view, .flow-scroll")].some(view => view.closest(pane) === root && view.scrollTop > 2));
    // A reopened page puts its place back a frame or two later, which arrives as a scroll.
    mark();
    const frame = requestAnimationFrame(mark);
    root.addEventListener("scroll", mark, { capture: true, passive: true });
    return () => { cancelAnimationFrame(frame); root.removeEventListener("scroll", mark, { capture: true }); };
  }, [pane, page]);
}
