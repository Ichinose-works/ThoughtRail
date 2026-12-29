import { useEffect, useState, useSyncExternalStore } from "react";
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../utils/sidebarWidthPreferences";
import { useReducedSidebarMotion } from "../components/SidebarCollapse";

const subscribeViewport = (update: () => void) => {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
};
const viewportWidth = () => window.innerWidth;
export const DEFAULT_SIDE_DRAFT_WIDTH = 350;
const MIN_MAIN_WIDTH = 340;
/** As long as `.app-shell` takes to move its columns. */
const SLIDE_MS = 210;

/** `wanted` is what the writer chose; `available` whether the draft in front can have a side column at all. */
export function useSideDraftLayout(wanted: boolean, leftHidden: boolean, leftWidth: number, available = true) {
  const visible = wanted && available;
  const [preferredWidth, setWidth] = useState(DEFAULT_SIDE_DRAFT_WIDTH);
  const viewport = useSyncExternalStore(subscribeViewport, viewportWidth);
  const reduced = useReducedSidebarMotion();

  // Only opening and closing a column slides. A resized window or another draft in front is laid out at once.
  const [last, setLast] = useState({ wanted, leftHidden, visible, viewport, sliding: false, leaving: false });
  if (last.wanted !== wanted || last.leftHidden !== leftHidden || last.visible !== visible || last.viewport !== viewport) {
    const sliding = last.wanted !== wanted || last.leftHidden !== leftHidden;
    setLast({ wanted, leftHidden, visible, viewport, sliding, leaving: sliding && !reduced && available && !visible && (last.visible || last.leaving) });
  }
  useEffect(() => {
    if (!last.leaving) return;
    const timer = window.setTimeout(() => setLast(current => ({ ...current, leaving: false })), SLIDE_MS + 40);
    return () => window.clearTimeout(timer);
  }, [last.leaving]);

  // Below the usual desktop width, keep both writing areas usable before
  // allowing the directory to grow. These limits do not change the saved width.
  const minLeftWidth = visible ? Math.min(MIN_SIDEBAR_WIDTH, Math.floor(viewport / 3)) : MIN_SIDEBAR_WIDTH;
  const maxLeftWidth = visible
    ? Math.max(minLeftWidth, Math.min(MAX_SIDEBAR_WIDTH, viewport - 2 * MIN_SIDEBAR_WIDTH))
    : MAX_SIDEBAR_WIDTH;
  const directoryWidth = Math.min(leftWidth, maxLeftWidth);
  const room = viewport - (leftHidden ? 0 : directoryWidth);
  const minWidth = Math.min(MIN_SIDEBAR_WIDTH, Math.floor(room / 2));
  const maxWidth = Math.max(minWidth, room - MIN_MAIN_WIDTH);
  const width = Math.min(maxWidth, Math.max(minWidth, preferredWidth));

  const className = [leftHidden && "app-shell--sidebar-hidden", visible && "app-shell--side-drafts", !last.sliding && "app-shell--still"]
    .filter(Boolean).join(" ");
  return { width, minWidth, maxWidth, setWidth, leftWidth: directoryWidth, minLeftWidth, maxLeftWidth, className, leaving: last.leaving };
}
