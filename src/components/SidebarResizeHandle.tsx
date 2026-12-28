import { useEffect, useRef } from "react";
import {
  DEFAULT_SIDEBAR_WIDTH,
  MAX_SIDEBAR_WIDTH,
  MIN_SIDEBAR_WIDTH
} from "../utils/sidebarWidthPreferences";

interface SidebarResizeHandleProps {
  side?: "left" | "right";
  defaultWidth?: number;
  minWidth?: number;
  maxWidth?: number;
  width: number;
  onChange: (width: number) => void;
  onCommit?: (width: number) => void;
}

export function SidebarResizeHandle({
  side = "left",
  defaultWidth = DEFAULT_SIDEBAR_WIDTH,
  minWidth = MIN_SIDEBAR_WIDTH,
  maxWidth = MAX_SIDEBAR_WIDTH,
  width,
  onChange,
  onCommit
}: SidebarResizeHandleProps) {
  const direction = side === "right" ? -1 : 1;
  const clamp = (value: number) => Math.min(maxWidth, Math.max(minWidth, Math.round(value)));
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    latestWidth: number;
  } | null>(null);

  useEffect(() => () => {
    if (dragRef.current) document.body.classList.remove("is-resizing-sidebar");
  }, []);

  function applyWidth(nextWidth: number) {
    const normalized = clamp(nextWidth);
    if (normalized === width) return;
    onChange(normalized);
    onCommit?.(normalized);
  }

  return (
    <div
      className={`sidebar-resize-handle sidebar-resize-handle--${side}`}
      role="separator"
      aria-label={side === "right" ? "调整侧稿宽度" : "调整侧栏宽度"}
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      title={side === "right" ? "拖动调整侧稿宽度；双击恢复默认" : "拖动调整侧栏宽度；双击恢复默认"}
      onDoubleClick={() => applyWidth(defaultWidth)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const step = direction * (event.key === "ArrowLeft" ? -8 : 8);
        applyWidth(width + step);
      }}
      onPointerDown={(event) => {
        if (event.button !== 0 || minWidth === maxWidth) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        dragRef.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          startWidth: width,
          latestWidth: width
        };
        document.body.classList.add("is-resizing-sidebar");
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        const nextWidth = clamp(
          drag.startWidth + direction * (event.clientX - drag.startX)
        );
        if (nextWidth === drag.latestWidth) return;
        drag.latestWidth = nextWidth;
        onChange(drag.latestWidth);
      }}
      onPointerUp={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        document.body.classList.remove("is-resizing-sidebar");
        event.currentTarget.releasePointerCapture(event.pointerId);
        if (drag.latestWidth !== drag.startWidth) onCommit?.(clamp(drag.latestWidth));
      }}
      onPointerCancel={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        dragRef.current = null;
        document.body.classList.remove("is-resizing-sidebar");
        if (drag.latestWidth !== drag.startWidth) onCommit?.(clamp(drag.latestWidth));
      }}
    />
  );
}
