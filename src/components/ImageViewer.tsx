import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ImagePresentation } from "../services/vault";
import { onDocumentHidden, resourceEditorOwner } from "../services/privatePanel";
import { Icon } from "./Icon";

export const OPEN_IMAGE_VIEWER = "thoughtrail-open-image";
interface ViewerImage extends ImagePresentation { alt: string }

/** Owned by the current webview. It never creates a native window or changes the document. */
export function ImageViewer() {
  const [image, setImage] = useState<ViewerImage | null>(null);
  const [host, setHost] = useState<Element | null>(null);
  const [scale, setScale] = useState<number | null>(null);
  const [area, setArea] = useState({ width: 1, height: 1 });
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const stageRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const drag = useRef<{ id: number; x: number; y: number; panX: number; panY: number } | null>(null);
  const zoom = image ? scale ?? Math.min(1, area.width / image.width, area.height / image.height) : 1;
  const clampPan = (next: { x: number; y: number }) => {
    const dx = image ? Math.max(0, (image.width * zoom - area.width) / 2) : 0;
    const dy = image ? Math.max(0, (image.height * zoom - area.height) / 2) : 0;
    return { x: Math.max(-dx, Math.min(dx, next.x)), y: Math.max(-dy, Math.min(dy, next.y)) };
  };
  const close = () => {
    setImage(null); drag.current = null;
    if (returnFocus.current?.isConnected) returnFocus.current.focus({ preventScroll: true });
  };
  useEffect(() => {
    let owner: string | undefined;
    const stop = onDocumentHidden(id => {
      if (!owner || owner === id) { setImage(null); drag.current = null; }
    });
    const open = (event: Event) => {
      const detail = (event as CustomEvent<ViewerImage>).detail;
      if (!detail?.url.startsWith("blob:") || !Number.isFinite(detail.width) || !Number.isFinite(detail.height) ||
          detail.width <= 0 || detail.height <= 0) return;
      returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      owner = resourceEditorOwner(event.target);
      setHost(event.target instanceof Element ? event.target.closest(".app-shell") ?? document.body : document.body);
      setScale(null); setPan({ x: 0, y: 0 }); setImage(detail);
    };
    window.addEventListener(OPEN_IMAGE_VIEWER, open);
    return () => { stop(); window.removeEventListener(OPEN_IMAGE_VIEWER, open); };
  }, []);
  useLayoutEffect(() => {
    if (!image || !stageRef.current) return;
    const stage = stageRef.current;
    const measure = () => setArea({ width: stage.clientWidth, height: stage.clientHeight });
    measure(); closeRef.current?.focus({ preventScroll: true });
    const observer = new ResizeObserver(measure); observer.observe(stage);
    return () => observer.disconnect();
  }, [image]);
  useEffect(() => { setPan(clampPan); }, [zoom, area.width, area.height]);
  useEffect(() => {
    if (!image) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); close(); }
      else if (event.key === "Tab") {
        const buttons = [...(dialogRef.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        event.preventDefault(); buttons[(current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    };
    const wheel = (event: WheelEvent) => { event.preventDefault(); setScale(Math.max(.05, Math.min(8, zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15)))); };
    window.addEventListener("keydown", key, true);
    const stage = stageRef.current; stage?.addEventListener("wheel", wheel, { passive: false });
    return () => { window.removeEventListener("keydown", key, true); stage?.removeEventListener("wheel", wheel); };
  }, [image, zoom]);
  if (!image || !host) return null;
  return createPortal(<div className="image-viewer-backdrop" onMouseDown={event => event.stopPropagation()}>
    <section ref={dialogRef} className="image-viewer" role="dialog" aria-modal="true" aria-label={`查看图片：${image.alt || "图片"}`}>
      <header><strong>{image.alt || "图片"}</strong><span>{Math.round(zoom * 100)}%</span>
        <button onClick={() => { setScale(null); setPan({ x: 0, y: 0 }); }}>适应窗口</button>
        <button onClick={() => setScale(1)}>原始尺寸</button>
        <button aria-label="缩小图片" onClick={() => setScale(Math.max(.05, zoom / 1.25))}>−</button>
        <button aria-label="放大图片" onClick={() => setScale(Math.min(8, zoom * 1.25))}>+</button>
        <button ref={closeRef} aria-label="关闭图片查看器" onClick={close}><Icon name="close" size={16} /></button>
      </header>
      <div ref={stageRef} className="image-viewer__stage"
        onPointerDown={event => { if (event.button !== 0) return; event.preventDefault();
          drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, panX: pan.x, panY: pan.y };
          event.currentTarget.setPointerCapture(event.pointerId); }}
        onPointerMove={event => { const start = drag.current; if (start?.id === event.pointerId)
          setPan(clampPan({ x: start.panX + event.clientX - start.x, y: start.panY + event.clientY - start.y })); }}
        onPointerUp={() => { drag.current = null; }} onPointerCancel={() => { drag.current = null; }}>
        <img src={image.url} alt={image.alt} draggable={false} style={{ width: image.width * zoom, height: image.height * zoom,
          transform: `translate(calc(-50% + ${pan.x}px), calc(-50% + ${pan.y}px))` }} />
      </div>
      <footer>滚轮缩放，拖动平移 · Esc 关闭</footer>
    </section>
  </div>, host);
}
