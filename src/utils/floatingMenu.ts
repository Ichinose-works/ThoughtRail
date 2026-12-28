export interface FloatingMenuRect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface FloatingMenuSize {
  width: number;
  height: number;
}

export interface FloatingMenuViewport {
  width: number;
  height: number;
}

export interface FloatingMenuPlacement {
  left: number;
  top: number;
  horizontal: "left" | "right";
  vertical: "up" | "down";
}

export function placeViewportAwareSubmenu(
  anchor: FloatingMenuRect,
  menu: FloatingMenuSize,
  viewport: FloatingMenuViewport,
  gap = 4,
  padding = 8,
  preferredHorizontal?: FloatingMenuPlacement["horizontal"]
): FloatingMenuPlacement {
  const availableWidth = Math.max(0, viewport.width - padding * 2);
  const availableHeight = Math.max(0, viewport.height - padding * 2);
  const menuWidth = Math.min(Math.max(0, menu.width), availableWidth);
  const menuHeight = Math.min(Math.max(0, menu.height), availableHeight);
  const rightLeft = anchor.right + gap;
  const leftLeft = anchor.left - gap - menuWidth;
  const fitsRight = rightLeft + menuWidth <= viewport.width - padding;
  const fitsLeft = leftLeft >= padding;
  const horizontal = preferredHorizontal ?? (fitsRight || (!fitsLeft && viewport.width - anchor.right >= anchor.left)
    ? "right"
    : "left");
  const unclampedLeft = horizontal === "right" ? rightLeft : leftLeft;
  const left = Math.max(
    padding,
    Math.min(unclampedLeft, Math.max(padding, viewport.width - padding - menuWidth))
  );

  const fitsDown = anchor.top + menuHeight <= viewport.height - padding;
  const vertical = fitsDown ? "down" : "up";
  const unclampedTop = vertical === "down" ? anchor.top : anchor.bottom - menuHeight;
  const top = Math.max(
    padding,
    Math.min(unclampedTop, Math.max(padding, viewport.height - padding - menuHeight))
  );

  return { left, top, horizontal, vertical };
}

/** Leave a clickable strip of the parent when two panels cannot fit side by side. */
export function maxSubmenuWidth(
  parent: FloatingMenuRect,
  horizontal: FloatingMenuPlacement["horizontal"],
  viewportWidth: number,
  padding = 8
) {
  const parentStrip = Math.min(44, (parent.right - parent.left) / 3);
  const available = horizontal === "right"
    ? viewportWidth - padding - parent.left - parentStrip
    : parent.right - parentStrip - padding;
  return Math.max(1, Math.floor(available));
}
