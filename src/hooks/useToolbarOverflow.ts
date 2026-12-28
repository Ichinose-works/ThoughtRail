import { useLayoutEffect, useState } from "react";

// Less frequently used commands yield their place first. Measurement uses
// the actual labels, warning badges, user settings and available pane width.
const collapseOrder = [
  "transfer", "relations", "organize", "history", "more", "pair", "navigation",
  "notification", "windows", "ai", "view", "sideDrafts", "dissolve", "sidebar", "mode"
] as const;
export type OverflowTool = typeof collapseOrder[number];

export function useToolbarOverflow() {
  const [toolbar, ref] = useState<HTMLElement | null>(null);
  const [overflow, setOverflow] = useState<OverflowTool[]>([]);
  useLayoutEffect(() => {
    if (!toolbar) return;
    function measure() {
      if (!toolbar || !toolbar.clientWidth) return;
      const style = getComputedStyle(toolbar);
      const gap = parseFloat(style.columnGap) || 0;
      const available = toolbar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const children = Array.from(toolbar.children) as HTMLElement[];
      const measureTools = () => {
        const widths = new Map<string, number>();
        let total = -gap;
        for (const child of children) {
          const childStyle = getComputedStyle(child);
          if (childStyle.display === "none" || childStyle.position === "absolute") continue;
          let width = child.getBoundingClientRect().width;
          if (child.classList.contains("toolbar-spacer")) width = 0;
          // The range title can grow into free space. Reserve enough for its
          // label before assigning space to the collapsible commands.
          if (child.classList.contains("flow-range-title")) width = Math.min(88, available * 0.2);
          width += (parseFloat(childStyle.marginLeft) || 0) + (parseFloat(childStyle.marginRight) || 0) + gap;
          total += width;
          if (child.dataset.toolbarTool) widths.set(child.dataset.toolbarTool, width);
        }
        return { total, widths };
      };
      toolbar.setAttribute("data-measuring-tools", "");
      // Give up the icons beside the labels before moving any command out of reach.
      toolbar.removeAttribute("data-compact");
      let { total, widths } = measureTools();
      if (total > available) {
        toolbar.setAttribute("data-compact", "");
        ({ total, widths } = measureTools());
      }
      const collapsed: OverflowTool[] = [];
      for (const id of collapseOrder) {
        if (total <= available) break;
        const width = widths.get(id);
        if (width !== undefined) {
          total -= width;
          collapsed.push(id);
        }
      }
      for (const child of children) {
        child.toggleAttribute("data-auto-overflow", collapsed.includes(child.dataset.toolbarTool as OverflowTool));
      }
      toolbar.removeAttribute("data-measuring-tools");
      setOverflow(previous => previous.join() === collapsed.join() ? previous : collapsed);
    }
    measure();
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(toolbar);
    const mutations = new MutationObserver(measure);
    mutations.observe(toolbar, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "hidden"] });
    let mounted = true;
    void document.fonts?.ready.then(() => { if (mounted) measure(); });
    return () => { mounted = false; resize?.disconnect(); mutations.disconnect(); };
  }, [toolbar]);
  return { ref, overflow };
}
