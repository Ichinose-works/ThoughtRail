import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { EditorView } from "@codemirror/view";
import type { EditorSelection, Text } from "@codemirror/state";
import { excerptRanges } from "../services/sideDrafts";

interface Passage { view: EditorView; id: string; doc: Text; selection: EditorSelection; top: number; left: number; edge: number; name?: string }

/** The passage selected in the manuscript, where it ends, and how far right there is room. */
function selectedPassage(): Passage | null {
  const panel = document.querySelector(".side-draft-panel")?.getBoundingClientRect();
  const host = document.activeElement?.closest<HTMLElement>(".side-draft-primary .cm-editor[data-editor-document-id]");
  const view = host && EditorView.findFromDOM(host);
  if (!panel?.width || !view || view.composing) return null;
  const { doc, selection } = view.state;
  if (!excerptRanges(selection.ranges).some(range => doc.sliceString(range.from, range.to).trim())) return null;
  const end = view.coordsAtPos(selection.main.to, -1), frame = view.dom.closest(".single-view, .flow-scroll")?.getBoundingClientRect();
  if (!end || !frame || end.bottom < frame.top || end.top > frame.bottom - 48) return null;
  const target: { documentId: string; name?: string } = { documentId: host.dataset.editorDocumentId! };
  window.dispatchEvent(new CustomEvent("thoughtrail:side-target", { detail: target }));
  return { view, id: target.documentId, doc, selection, name: target.name, top: end.bottom + 6, left: end.right, edge: panel.left - 10 };
}

/** With a side draft open beside the text, a selection offers to go there; without one nothing shows. */
export function ExcerptHandle({ shortcut }: { shortcut?: string }) {
  const [passage, setPassage] = useState<Passage | null>(null);
  // A passage already sent is not offered again while it stays selected.
  const sent = useRef<Passage | null>(null);
  useEffect(() => {
    let frame = 0, pressed = false;
    const update = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => {
      const next = pressed ? null : selectedPassage(), last = sent.current;
      if (!next || !last || next.view !== last.view || !next.selection.eq(last.selection)) sent.current = null;
      setPassage(sent.current ? null : next);
    }); };
    const down = (event: PointerEvent) => { if (event.target instanceof Element && event.target.closest(".excerpt-handle")) return; pressed = true; update(); };
    const up = () => { pressed = false; update(); };
    document.addEventListener("selectionchange", update);
    document.addEventListener("compositionstart", update);
    document.addEventListener("compositionend", update);
    window.addEventListener("pointerdown", down, true);
    window.addEventListener("pointerup", up, true);
    window.addEventListener("pointercancel", up, true);
    window.addEventListener("resize", update);
    document.addEventListener("scroll", update, true);
    // The text wraps anew while either column slides or is dragged.
    const page = document.querySelector(".side-draft-primary"), observer = page && typeof ResizeObserver === "function" ? new ResizeObserver(update) : null;
    if (page) observer?.observe(page);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("compositionstart", update);
      document.removeEventListener("compositionend", update);
      window.removeEventListener("pointerdown", down, true);
      window.removeEventListener("pointerup", up, true);
      window.removeEventListener("pointercancel", up, true);
      window.removeEventListener("resize", update);
      document.removeEventListener("scroll", update, true);
    };
  }, []);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (passage && bar.current) bar.current.style.left = `${Math.max(8, Math.min(passage.left - 24, passage.edge - bar.current.offsetWidth))}px`;
  }, [passage]);
  if (!passage) return null;
  const send = (move: boolean) => {
    const { view, id, doc, selection } = passage;
    sent.current = passage;
    setPassage(null);
    // Only the text that was on offer goes; anything typed since cancels it.
    if (!view.dom.isConnected || view.state.doc !== doc || !view.state.selection.eq(selection) || view.dom.dataset.editorDocumentId !== id) return;
    window.dispatchEvent(new CustomEvent("thoughtrail:side-excerpt", { detail: { documentId: id, ranges: excerptRanges(selection.ranges), body: doc.toString(), move } }));
  };
  return <div ref={bar} className="excerpt-handle" role="toolbar" aria-label="摘录到侧稿" style={{ top: passage.top }} onMouseDown={event => event.preventDefault()}>
    <button type="button" title={`在正文里隐藏，位置不变，随时可以放回${shortcut ? `（${shortcut}）` : ""}`} onClick={() => send(true)}>收进{passage.name ? `《${passage.name}》` : "侧稿"}</button>
    <button type="button" title="正文不变，侧稿里多一份" onClick={() => send(false)}>复制到侧稿</button>
  </div>;
}
