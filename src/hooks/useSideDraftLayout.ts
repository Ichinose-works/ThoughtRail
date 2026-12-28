import { useState, useSyncExternalStore } from "react";
import { MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH } from "../utils/sidebarWidthPreferences";

const subscribeViewport = (update: () => void) => {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
};
const viewportWidth = () => window.innerWidth;
export const DEFAULT_SIDE_DRAFT_WIDTH = 350;
const MIN_MAIN_WIDTH = 340;

export function useSideDraftLayout(visible: boolean, leftHidden: boolean, leftWidth: number) {
  const [preferredWidth, setWidth] = useState(DEFAULT_SIDE_DRAFT_WIDTH);
  const viewport = useSyncExternalStore(subscribeViewport, viewportWidth);

  // Below the usual desktop width, keep both writing areas usable before
  // allowing the directory to grow. These limits do not change the saved width.
  const minLeftWidth = visible ? Math.min(MIN_SIDEBAR_WIDTH, Math.floor(viewport / 3)) : MIN_SIDEBAR_WIDTH;
  const maxLeftWidth = visible
    ? Math.max(minLeftWidth, Math.min(MAX_SIDEBAR_WIDTH, viewport - 2 * MIN_SIDEBAR_WIDTH))
    : MAX_SIDEBAR_WIDTH;
  const directoryWidth = Math.min(leftWidth, maxLeftWidth);
  const available = viewport - (leftHidden ? 0 : directoryWidth);
  const minWidth = Math.min(MIN_SIDEBAR_WIDTH, Math.floor(available / 2));
  const maxWidth = Math.max(minWidth, available - MIN_MAIN_WIDTH);
  const width = Math.min(maxWidth, Math.max(minWidth, preferredWidth));

  const className = [leftHidden && "app-shell--sidebar-hidden", visible && "app-shell--side-drafts"]
    .filter(Boolean).join(" ");
  return { width, minWidth, maxWidth, setWidth, leftWidth: directoryWidth, minLeftWidth, maxLeftWidth, className };
}
