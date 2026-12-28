import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { useSelectionTitleShortcut } from "../hooks/useSelectionTitleShortcut";
import type { TitleDraftController } from "../hooks/useTitleDrafts";
import type { ThoughtDocument } from "../types";
import { documentDisplayTitle } from "../utils/documentDisplayTitle";
import type { ShortcutPreferences } from "../utils/shortcutPreferences";
import { validateInlineTitle } from "./InlineTitleEditor";
import "./TitleNamingTools.css";

interface CaretTarget {
  id: string;
  view: EditorView;
  /** An explicit preview is only valid for the exact body it was taken from. */
  source: Text | null;
}

function CaretTitleEditor({ target, value, saving, error, change, confirm, cancel }: {
  target: CaretTarget; value: string; saving: boolean; error: string | null;
  change: (value: string) => void; confirm: () => void; cancel: () => void;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const message = error ?? validateInlineTitle(value);
  useLayoutEffect(() => {
    const box = panel.current, field = input.current;
    if (!box || !field) return;
    const view = target.view;
    const scroller = view.dom.closest(".single-view, .flow-scroll") ?? view.scrollDOM;
    const place = () => {
      if (!view.dom.isConnected) return;
      const rect = scroller.getBoundingClientRect();
      const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));
      const left = clamp(rect.left + 8, 8, window.innerWidth - box.offsetWidth - 8);
      const right = Math.min(window.innerWidth, rect.right) - box.offsetWidth - 8;
      const top = clamp(rect.top + 6, 6, window.innerHeight - box.offsetHeight - 6);
      const bottom = Math.min(window.innerHeight, rect.bottom) - box.offsetHeight - 6;
      const head = view.state.selection.main.head;
      const caret = view.coordsAtPos(head);
      const y = caret ? (caret.bottom + 6 <= bottom ? caret.bottom + 6 : caret.top - box.offsetHeight - 6)
        : (head > view.viewport.to ? bottom : top);
      box.style.left = clamp(caret?.left ?? left, left, right) + "px";
      box.style.top = clamp(y, top, bottom) + "px";
    };
    place();
    field.focus({ preventScroll: true });
    field.select();
    const resize = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    resize?.observe(box);
    resize?.observe(scroller);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      resize?.disconnect();
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [target]);
  return <div className="caret-title-editor" role="dialog" aria-label={target.source ? "预览选段标题" : "光标旁命名"} ref={panel}
    onKeyDown={event => {
      if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
      event.preventDefault(); event.stopPropagation();
      if (!saving) cancel();
    }}>
    <label>{target.source ? "预览选段标题" : "文档标题"}
      <input ref={input} value={value} readOnly={saving} aria-invalid={Boolean(message)}
        onChange={event => change(event.target.value)}
        onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          event.stopPropagation();
          if (!saving) confirm();
        }} />
    </label>
    {message && <span role="alert">{message}</span>}
    <div className="caret-title-editor__actions">
      <button type="button" disabled={saving} onClick={cancel}>取消</button>
      <button type="button" disabled={saving || Boolean(validateInlineTitle(value))} onClick={confirm}>保存标题</button>
    </div>
  </div>;
}

export function TitleNamingTools({ documents, activeId, shortcuts, blocked, showDraftTitles, titles, onError }: {
  documents: ReadonlyMap<string, ThoughtDocument>; activeId: string | null; shortcuts: ShortcutPreferences;
  blocked: () => boolean; showDraftTitles?: boolean; titles: TitleDraftController;
  onError: (message: string | null) => void;
}) {
  const [target, setTarget] = useState<CaretTarget | null>(null);
  const activeRef = useRef(activeId);
  activeRef.current = activeId;
  const { collection, preview, clear } = useSelectionTitleShortcut({
    shortcut: shortcuts.editTitle, addShortcut: shortcuts.addTitleFragment, activeId, blocked,
    available: id => documents.has(id) && !documents.get(id)?.isDraft,
    onEdit: (view, id, candidate) => {
      const doc = documents.get(id);
      if (!doc || doc.isDraft) return false;
      const initial = candidate === undefined ? documentDisplayTitle(doc, showDraftTitles) : doc.title;
      if (!titles.startAtCaret(id, initial, candidate)) {
        onError("请先保存或取消该文档已有的标题输入。");
        return false;
      }
      setTarget({ id, view, source: candidate === undefined ? null : view.state.doc });
      onError(null);
      return true;
    },
    onSave: async (id, value) => {
      const doc = documents.get(id);
      if (!doc || doc.isDraft) throw new Error("文档尚未准备完成，请稍后重试。");
      await titles.saveSelection(id, doc.title, value);
      onError(null);
    },
    onError
  });
  const draft = target && titles.drafts.get(target.id);
  const { cancel, start } = titles;
  useEffect(() => {
    if (!target) return;
    if (!draft || draft.inline) { setTarget(null); return; }
    const view = target.view;
    function releaseIfStale() {
      if (!target || !draft || draft.saving) return;
      const isPreview = draft.location === "selection-preview";
      if (target.id === activeId && documents.has(target.id) && view.dom.isConnected &&
          (!isPreview || view.state.doc === target.source)) return;
      if (isPreview || !documents.has(target.id)) cancel(target.id);
      setTarget(null);
    }
    releaseIfStale();
    // A virtualized flow can unmount the active card without a document switch.
    const owner = view.dom.closest(".flow-scroll, .single-view");
    const observer = owner ? new MutationObserver(releaseIfStale) : null;
    if (owner) observer?.observe(owner, { childList: true, subtree: true });
    return () => observer?.disconnect();
  }, [activeId, documents, target, draft, cancel]);

  function restoreFocus(origin: CaretTarget) {
    if (origin.view.dom.isConnected && activeRef.current === origin.id &&
        (document.activeElement === document.body || document.activeElement?.closest(".caret-title-editor"))) {
      origin.view.contentDOM.focus({ preventScroll: true });
    }
  }
  async function finish(save: boolean) {
    if (!target || !draft || draft.saving || blocked()) return;
    const isPreview = draft.location === "selection-preview";
    if (target.id !== activeRef.current || !target.view.dom.isConnected || !documents.has(target.id) ||
        (isPreview && target.view.state.doc !== target.source)) {
      if (isPreview) cancel(target.id);
      setTarget(null);
      return;
    }
    if (save && !await titles.commit(target.id)) return;
    if (!save) cancel(target.id);
    setTarget(null);
    restoreFocus(target);
  }
  const detached = !target && activeId ? titles.drafts.get(activeId) : null;
  return <>
    {detached?.location === "caret" && !detached.inline && activeId &&
      <button className="title-draft-notice" onClick={() => start(activeId, detached.initialTitle)}>继续编辑标题</button>}
    {collection && <div className="title-fragment-tray">
      <span role="status">已加入 {collection.ranges.length} 段</span>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={preview}>预览标题</button>
      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => clear()}>取消</button>
    </div>}
    {target && draft && !draft.inline && target.id === activeId &&
      <CaretTitleEditor target={target} value={draft.value} saving={draft.saving} error={draft.error}
        change={value => titles.change(target.id, value)} confirm={() => void finish(true)} cancel={() => void finish(false)} />}
  </>;
}
