import { invoke } from "./services/ipc";
import { signalSettingChange } from "./services/settingsSync";
import { sideScopeKey, trackSideOperation } from "./services/sideDrafts";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { shownTitle } from "./utils/documentDisplayTitle";

const markerPattern = /\[\[tr-ref:([a-fA-F\d]{8}-[a-fA-F\d]{4}-[a-fA-F\d]{4}-[a-fA-F\d]{4}-[a-fA-F\d]{12})\]\]/g;
const clipboardPattern = new RegExp(`^${markerPattern.source}$`);
const refreshEvent = "thoughtrail:paragraph-references-changed";
const privacyEvent = "thoughtrail:privacy-changed";
const scopeEvent = "thoughtrail:paragraph-library-changed";

type Reference = {
  id: string; state: "available" | "missing" | "private" | "unknown";
  documentId: string | null; sideId: string | null; title: string | null;
  excerpt: string | null; from: number | null; to: number | null; sourceBody?: string | null;
};
type Receipt = { id: string; documentId: string; sideId: string | null; noteEnd: number | null };
export type ParagraphLocation = { documentId: string; sideId: string | null; from: number; to: number; sourceBody?: string };
type Workspace = {
  libraryId: string; generation: number;
  flush(): Promise<boolean>; reveal(location: ParagraphLocation, stillVisible: () => boolean): Promise<boolean>;
  notice(message: string): void; error(message: string): void;
};
let workspace: Workspace | null = null;
let privacyRevision = 0;
const invalidateVisibility = () => { ++privacyRevision; };

function sameScope(a: Workspace | null, b: Workspace | null) {
  return a?.libraryId === b?.libraryId && a?.generation === b?.generation;
}

export function registerParagraphWorkspace(next: Workspace) {
  const changed = !sameScope(workspace, next);
  window.addEventListener(privacyEvent, invalidateVisibility);
  workspace = next;
  if (changed) window.dispatchEvent(new Event(scopeEvent));
  return () => queueMicrotask(() => {
    if (workspace !== next) return;
    workspace = null;
    window.removeEventListener(privacyEvent, invalidateVisibility);
    window.dispatchEvent(new Event(scopeEvent));
  });
}

function checkScope(scope: Workspace, revision: number) {
  if (!sameScope(scope, workspace)) throw new Error("当前窗口已经切换想法库。");
  if (revision !== privacyRevision) throw new Error("来源的可见性已变化，请重试。");
}
function marker(id: string) { return `[[tr-ref:${id}]]`; }
function read(scope: Workspace, ids: string[], forNavigation = false) {
  return invoke<Reference[]>("read_paragraph_references", { libraryId: scope.libraryId, ids, forNavigation });
}
function targetId(view: EditorView) {
  const side = view.dom.closest<HTMLElement>("[data-side-draft-id]");
  return side?.dataset.sideDraftId ?? view.dom.dataset.editorDocumentId;
}

const copying = new WeakSet<EditorView>();
const windowClipboard = new Map<string, string>();
const clipboardKey = (libraryId: string) => `thoughtrail.paragraph-reference.${libraryId}`;

export async function runParagraphMenuAction(action: "copy" | "annotate" | "insert", view: EditorView) {
  const scope = workspace;
  const revision = privacyRevision;
  const sourceId = targetId(view);
  if (!scope || !sourceId || !view.dom.isConnected) throw new Error("编辑器已经关闭。");
  if (view.composing) throw new Error("请先完成当前输入。");
  if (copying.has(view)) return;
  const { doc, selection } = view.state;
  const { from, to } = selection.main;
  // With several selected passages, references use the main (last) one.
  if (action !== "insert" && (from === to || !doc.sliceString(from, to).trim())) {
    throw new Error("请选择一段连续文字。");
  }
  if (action === "insert" && view.state.readOnly) throw new Error("当前编辑器只读。");
  copying.add(view);
  try {
    if (action === "insert") {
      let text: string | undefined;
      try { text = await navigator.clipboard.readText(); } catch { /* WebView may deny clipboard reads. */ }
      const copied = text?.trim().match(clipboardPattern)?.[1].toLowerCase();
      let saved = windowClipboard.get(scope.libraryId);
      try { saved = localStorage.getItem(clipboardKey(scope.libraryId)) ?? saved; } catch { /* Per-window fallback. */ }
      const id = copied ?? saved;
      if (!id) throw new Error("请先在原文中选择文字并复制段落引用。");
      const [reference] = await read(scope, [id]);
      checkScope(scope, revision);
      if (!reference || reference.state === "unknown" || reference.state === "private") {
        throw new Error("此段落引用在当前想法库不可用。");
      }
      if (!view.dom.isConnected || view.state.doc !== doc || !selection.eq(view.state.selection)) {
        throw new Error("目标光标或文字已变化，请重新插入。");
      }
      const inserted = marker(id), target = view.state.selection.main;
      view.dispatch({ changes: { from: target.from, to: target.to, insert: inserted },
        selection: { anchor: target.from + inserted.length } });
      view.focus();
      return;
    }
    if (!(await scope.flush())) throw new Error("请先处理未保存的内容。");
    checkScope(scope, revision);
    if (!view.dom.isConnected || view.state.doc !== doc) throw new Error("原文已变化，请重新选择。");
    const capture = invoke<Receipt>("capture_paragraph_reference", {
      libraryId: scope.libraryId, input: { sourceId, expectedBody: doc.toString(), from, to, annotate: action === "annotate" }
    });
    const result = await (action === "annotate" ? trackSideOperation(capture) : capture);
    checkScope(scope, revision);
    if (action === "annotate") {
      if (!result.sideId || result.noteEnd === null) throw new Error("无法定位段落备注侧稿。");
      signalSettingChange(sideScopeKey({ libraryId: scope.libraryId, documentId: result.documentId }));
      if (!(await scope.reveal({ documentId: result.documentId, sideId: result.sideId, from: result.noteEnd, to: result.noteEnd },
        () => sameScope(scope, workspace) && revision === privacyRevision))) {
        throw new Error("备注已保存，可从本篇的侧稿中打开。");
      }
      return;
    }
    windowClipboard.set(scope.libraryId, result.id);
    try { localStorage.setItem(clipboardKey(scope.libraryId), result.id); } catch { /* Memory remains usable. */ }
    try {
      await navigator.clipboard.writeText(marker(result.id));
      scope.notice("已复制段落引用，可在目标文档粘贴。");
    } catch {
      scope.notice("已记住段落引用，在目标文档右键选择“插入段落引用”。");
    }
  } finally {
    copying.delete(view);
  }
}

export function noteParagraphShortcut(view: EditorView) {
  if (!workspace || view.composing || view.state.selection.main.empty) return false;
  void runParagraphMenuAction("annotate", view).catch(error => workspace?.error(String(error)));
  return true;
}

async function jump(id: string) {
  const scope = workspace;
  const revision = privacyRevision;
  if (!scope || !(await scope.flush())) return;
  checkScope(scope, revision);
  const [reference] = await read(scope, [id], true);
  checkScope(scope, revision);
  if (reference?.state !== "available" || !reference.documentId || reference.from === null || reference.to === null) {
    window.dispatchEvent(new Event(refreshEvent));
    throw new Error(reference?.state === "missing" ? "原段已无法定位，引用保留了当时的摘录。" : "来源目前不可用。");
  }
  if (!(await scope.reveal({ documentId: reference.documentId, sideId: reference.sideId,
    from: reference.from, to: reference.to, sourceBody: reference.sourceBody ?? undefined },
    () => sameScope(scope, workspace) && revision === privacyRevision))) {
    throw new Error("未能打开引用来源。");
  }
}

// Batch visible chips across editors, without caching excerpts after the batch.
type Request = { id: string; scope: Workspace; done(value: Reference | undefined): void };
let pending: Request[] = [];
function preview(id: string): Promise<Reference | undefined> {
  const scope = workspace;
  if (!scope) return Promise.resolve(undefined);
  return new Promise(done => {
    if (!pending.length) queueMicrotask(() => {
      const requests = pending;
      pending = [];
      const current = requests.filter(request => sameScope(request.scope, workspace));
      for (const request of requests) if (!sameScope(request.scope, workspace)) request.done(undefined);
      if (!current.length) return;
      const ids = [...new Set(current.map(request => request.id))];
      for (let start = 0; start < ids.length; start += 256) {
        const part = ids.slice(start, start + 256);
        const included = new Set(part);
        const batch = current.filter(request => included.has(request.id));
        void read(batch[0].scope, part).then(values => {
          const byId = new Map(values.map(ref => [ref.id, ref]));
          for (const request of batch) request.done(sameScope(request.scope, workspace) ? byId.get(request.id) : undefined);
        }).catch(() => { for (const request of batch) request.done(undefined); });
      }
    });
    pending.push({ id, scope, done });
  });
}

const cleanups = new WeakMap<HTMLElement, () => void>();
class ReferenceWidget extends WidgetType {
  constructor(readonly id: string) { super(); }
  eq(other: ReferenceWidget) { return this.id === other.id; }
  toDOM(view: EditorView) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "tr-paragraph-reference";
    let version = 0;
    const show = (text: string, title: string, available: boolean) => {
      button.textContent = text;
      button.title = title;
      button.disabled = !available;
    };
    const refresh = () => {
      const revision = ++version;
      void preview(this.id).then(ref => {
        if (version !== revision || !button.isConnected) return;
        if (ref?.state === "available") show(`“${ref.excerpt}”`, `${shownTitle(ref.title ?? "")} · 跳到原段`, true);
        else if (ref?.state === "missing") show(`“${ref.excerpt}”〔原段失联〕`, "引用保留了当时的摘录", false);
        else if (ref?.state === "private") show("〔私密引用〕", "", false);
        else show("〔引用来源不可用〕", "", false);
        view.requestMeasure();
      });
    };
    const clear = () => { show("〔段落引用〕", "", false); refresh(); };
    const sideChanged = (event: StorageEvent) => {
      if (workspace && event.key?.startsWith(`thoughtrail.side-drafts.${workspace.libraryId}.`)) refresh();
    };
    clear();
    button.addEventListener("mousedown", event => event.preventDefault());
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      void jump(this.id).catch(error => workspace?.error(String(error)));
    });
    window.addEventListener(privacyEvent, clear);
    window.addEventListener(scopeEvent, clear);
    window.addEventListener(refreshEvent, refresh);
    window.addEventListener("storage", sideChanged);
    window.addEventListener("focus", clear);
    cleanups.set(button, () => {
      ++version;
      window.removeEventListener(privacyEvent, clear);
      window.removeEventListener(scopeEvent, clear);
      window.removeEventListener(refreshEvent, refresh);
      window.removeEventListener("storage", sideChanged);
      window.removeEventListener("focus", clear);
    });
    return button;
  }
  destroy(dom: HTMLElement) { cleanups.get(dom)?.(); }
  ignoreEvent() { return true; }
}

const matcher = new MatchDecorator({
  regexp: markerPattern,
  decoration: match => Decoration.replace({ widget: new ReferenceWidget(match[1].toLowerCase()) })
});
const chips = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = matcher.createDeco(view); }
  update(update: ViewUpdate) { this.decorations = matcher.updateDeco(update, this.decorations); }
}, {
  decorations: plugin => plugin.decorations,
  provide: plugin => EditorView.atomicRanges.of(view => view.plugin(plugin)?.decorations ?? Decoration.none)
});

export const paragraphReferenceExtension = [chips, EditorView.baseTheme({
  ".tr-paragraph-reference": {
    font: "inherit", color: "var(--accent, #965523)", background: "transparent",
    border: "none", padding: "0 0.12em", textAlign: "start", overflowWrap: "anywhere",
    textDecoration: "underline dotted", cursor: "pointer", maxWidth: "100%"
  },
  ".tr-paragraph-reference:disabled": { color: "inherit", opacity: "0.76", textDecoration: "none", cursor: "default" }
})];
