import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { DocumentTitleDisplayPreference } from "../hooks/useDocumentTitleDisplay";
import { registerPrivateEditor, settlePrivateEditor, type PrivateChange } from "../services/privatePanel";
import { documentDisplayTitle } from "../utils/documentDisplayTitle";
import { loadFolderMoveShortcutBindings, loadShortcutPreferences, SHORTCUT_DEFINITIONS, shortcutFromKeyboardEvent } from "../utils/shortcutPreferences";
import { PrivateTitleAction } from "./PrivateTitleAction";
import "./PrivateVaultPanel.css";

type Entry = { id: string; title: string; proposedTitle?: string | null };
type PrivateDocument = Entry & { body: string };
type EditingDocument = PrivateDocument & { editedTitle?: string };
type Keys = { depositKey: string; openKey: string };
type Prepare = { libraryId: string; documentId: string; requestId: string };
type Props = {
  libraryId: string;
  activeId: string | null;
  prepare(id: string): Promise<boolean>;
  visibility(change: PrivateChange): void;
  onError(message: string): void;
};
const defaultKeys: Keys = { depositKey: "Ctrl+Alt+Shift+H", openKey: "Ctrl+Alt+Shift+J" };

export function PrivateVaultPanel(props: Props) {
  const live = useRef(props);
  live.current = props;
  const [opened, setOpened] = useState(false);
  const [preparations, setPreparations] = useState<string[]>([]);
  const [keys, setKeys] = useState<Keys>(defaultKeys);
  const [token, setToken] = useState("");
  const [phrase, setPhrase] = useState("");
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const depositing = useRef(false);
  const gate = useRef(0);

  const refreshKeys = useCallback(async () => {
    const saved = await invoke<Keys>("private_shortcuts", { libraryId: props.libraryId });
    if (saved?.depositKey && saved.openKey) setKeys(saved);
  }, [props.libraryId]);

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let alive = true;
    let composing = false;
    const stops: Array<() => void> = [];
    const compositionStart = () => { composing = true; };
    const compositionEnd = () => { composing = false; };
    const holdInput = (event: Event) => {
      if (!document.body.dataset.privatePreparing) return;
      event.preventDefault(); event.stopImmediatePropagation();
    };
    const editEvents = ["beforeinput", "paste", "cut", "drop", "keydown", "pointerdown"];
    window.addEventListener("compositionstart", compositionStart, true);
    window.addEventListener("compositionend", compositionEnd, true);
    for (const name of editEvents) window.addEventListener(name, holdInput, true);
    const stopLater = (work: Promise<() => void>) => void work.then(stop => {
      if (alive) stops.push(stop); else stop();
    }).catch(() => {});
    void refreshKeys().catch(() => {});
    stopLater(listen<string>("thoughtrail-private-shortcuts", ({ payload }) => {
      if (payload === props.libraryId) void refreshKeys().catch(() => {});
    }));
    stopLater(listen<Prepare>("thoughtrail-private-prepare", ({ payload }) => {
      if (!alive || payload.libraryId !== props.libraryId) return;
      if (composing) {
        void invoke("acknowledge_private_deposit", { requestId: payload.requestId, saved: false }).catch(() => {});
        return;
      }
      document.body.dataset.privatePreparing = "true";
      setPreparations(ids => [...ids, payload.requestId]);
      void live.current.prepare(payload.documentId).catch(() => false).then(saved =>
        invoke("acknowledge_private_deposit", { requestId: payload.requestId, saved })
      ).catch(() => {});
    }));
    stopLater(listen<Prepare>("thoughtrail-private-finished", ({ payload }) => {
      if (alive && payload.libraryId === props.libraryId) setPreparations(ids => ids.filter(id => id !== payload.requestId));
    }));
    stopLater(listen<PrivateChange>("thoughtrail-private-change", ({ payload }) => {
      if (!alive || payload.libraryId !== props.libraryId) return;
      window.dispatchEvent(new CustomEvent("thoughtrail:privacy-changed", { detail: payload }));
      live.current.visibility(payload);
    }));
    return () => {
      alive = false; gate.current++; delete document.body.dataset.privatePreparing;
      window.removeEventListener("compositionstart", compositionStart, true);
      window.removeEventListener("compositionend", compositionEnd, true);
      for (const name of editEvents) window.removeEventListener(name, holdInput, true);
      for (const stop of stops) stop();
    };
  }, [props.libraryId, refreshKeys]);

  useEffect(() => {
    if (!preparations.length) delete document.body.dataset.privatePreparing;
  }, [preparations]);
  useEffect(() => {
    if (opened || preparations.length) {
      if (!dialog.current?.open) dialog.current?.showModal?.();
    } else dialog.current?.close?.();
  }, [opened, preparations.length]);

  const close = useCallback(async () => {
    if (!(await settlePrivateEditor())) return;
    gate.current++;
    setOpened(false); setPhrase(""); setError(""); setToken("");
  }, []);
  useEffect(() => () => {
    if (token) void invoke("lock_private_panel", { token }).catch(() => {});
  }, [token]);

  useEffect(() => {
    const hotkey = (event: KeyboardEvent) => {
      const key = shortcutFromKeyboardEvent(event);
      if (key !== keys.openKey && key !== keys.depositKey) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.repeat || depositing.current || document.body.dataset.privatePreparing) return;
      if (key === keys.openKey) {
        if (opened) void close(); else { setOpened(true); setError(""); }
      } else if (!opened && live.current.activeId) {
        depositing.current = true;
        void invoke("deposit_private_document", { libraryId: props.libraryId, documentId: live.current.activeId })
          .catch(reason => live.current.onError(String(reason))).finally(() => { depositing.current = false; });
      }
    };
    window.addEventListener("keydown", hotkey, true);
    return () => window.removeEventListener("keydown", hotkey, true);
  }, [keys, opened, props.libraryId, close]);
  const unlock = async () => {
    const request = ++gate.current;
    try {
      const next = await invoke<string>("unlock_private_panel", { libraryId: props.libraryId, phrase });
      if (gate.current !== request) { void invoke("lock_private_panel", { token: next }).catch(() => {}); return; }
      setPhrase(""); setError(""); setToken(next);
    } catch (reason) { if (gate.current === request) setError(String(reason)); }
  };

  if (!opened && !preparations.length) return null;
  return <dialog ref={dialog} role="dialog" aria-modal="true" className="private-vault-dialog" data-private-editor="" aria-label={token ? "黑洞文件夹" : "独立面板"}
    onCancel={event => { event.preventDefault(); if (!preparations.length) void close(); }}
    onContextMenu={event => event.stopPropagation()}>
    {preparations.length > 0 && <p role="status">正在保存各窗口中的编辑…</p>}
    {opened && <div inert={preparations.length > 0} hidden={preparations.length > 0}>
    {token ? <PrivateWorkspace token={token} libraryId={props.libraryId} keys={keys} onClose={() => void close()} />
      : <form onSubmit={event => { event.preventDefault(); void unlock(); }}>
          <label>输入确认词<input autoFocus autoComplete="off" type="password" value={phrase} onChange={event => setPhrase(event.target.value)} /></label>
          {error && <p role="alert">{error}</p>}
          <div className="private-vault-actions"><button type="button" onClick={() => void close()}>取消</button><button type="submit">进入</button></div>
        </form>}</div>}
  </dialog>;
}

function PrivateWorkspace({ token, libraryId, keys, onClose }: { token: string; libraryId: string; keys: Keys; onClose(): void }) {
  const showDraftTitles = useContext(DocumentTitleDisplayPreference);
  const [query, setQuery] = useState("");
  const [searchBody, setSearchBody] = useState(false);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [version, setVersion] = useState(0);
  const [original, setOriginal] = useState<PrivateDocument | null>(null);
  const [draft, setDraft] = useState<EditingDocument | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmExport, setConfirmExport] = useState(false);
  const [discardChanges, setDiscardChanges] = useState(false);
  const [config, setConfig] = useState<Keys | null>(null);
  const edits = useRef({ draft, original }); edits.current = { draft, original };
  const pending = useRef<Promise<boolean> | null>(null);
  const reading = useRef(0);
  const save = useCallback((): Promise<boolean> => {
    if (pending.current) return pending.current;
    const operation = async () => {
      for (;;) {
        const { draft: input, original: before } = edits.current;
        if (!input || !before || (input.body === before.body && input.editedTitle === undefined)) return true;
        setSaving(true);
        const result = await invoke<PrivateDocument>("save_private_document", { token, edit: {
          id: input.id, title: input.editedTitle ?? before.title, body: input.body,
          expectedTitle: before.title, expectedBody: before.body,
          ...(input.editedTitle !== undefined && { promoteTitle: true })
        } });
        const current = edits.current.draft;
        if (current?.id !== result.id) return true;
        const merged = {
          ...result, body: current.body,
          editedTitle: current.editedTitle === input.editedTitle ? undefined : current.editedTitle,
        };
        edits.current = { draft: merged, original: result };
        setOriginal(result); setDraft(merged); setVersion(v => v+1); setError(""); setDiscardChanges(false);
      }
    };
    pending.current = operation().catch(reason => { setError(String(reason)); return false; })
      .finally(() => { pending.current = null; setSaving(false); });
    return pending.current;
  }, [token]);
  useEffect(() => registerPrivateEditor(id => id && edits.current.draft?.id !== id
    ? Promise.resolve(true) : save()), [save]);
  useEffect(() => {
    let live = true;
    void invoke<Entry[]>("search_private_documents", { token, query, searchBody, showDraftTitles }).then(rows => {
      if (live) setEntries(rows);
    }, reason => { if (live) setError(String(reason)); });
    return () => { live = false; };
  }, [query, searchBody, showDraftTitles, token, version]);
  useEffect(() => {
    const changed = ({ detail }: CustomEvent<PrivateChange>) => {
      if (detail.libraryId !== libraryId) return;
      if (!detail.hidden && edits.current.draft?.id === detail.documentId) {
        ++reading.current; edits.current = { draft: null, original: null };
        setOriginal(null); setDraft(null); setConfirmExport(false);
      }
      setVersion(v => v+1);
    };
    window.addEventListener("thoughtrail:privacy-changed", changed as EventListener);
    return () => window.removeEventListener("thoughtrail:privacy-changed", changed as EventListener);
  }, [libraryId]);
  const select = async (id: string, discard = false) => {
    const request = ++reading.current;
    if (!discard && !(await save())) return;
    try {
      const doc = await invoke<PrivateDocument>("read_private_document", { token, documentId: id });
      if (request !== reading.current) return;
      edits.current = { draft: doc, original: doc }; setOriginal(doc); setDraft(doc); setError(""); setConfirmExport(false); setDiscardChanges(false);
    } catch (reason) { if (request === reading.current) setError(String(reason)); }
  };
  const update = (values: Partial<EditingDocument>) => {
    if (!edits.current.draft) return;
    const updated = { ...edits.current.draft, ...values };
    edits.current.draft = updated; setDraft(updated);
  };
  // A displayed proposal remains separate from the stored name until the user edits the title.
  const displayBase = draft && original && draft.body === original.body
    ? documentDisplayTitle(original, showDraftTitles) : draft?.title ?? "";
  const editTitle = (title: string) => update({
    editedTitle: title === displayBase && !pending.current ? undefined : title,
  });
  const act = async (command: string) => {
    if (!draft || !(await save())) return;
    try {
      await invoke(command, { token, libraryId, documentId: draft.id });
      setError(""); setConfirmExport(false);
      if (command === "restore_private_document") {
        edits.current = { original: null, draft: null }; setOriginal(null); setDraft(null); setVersion(v => v+1);
      }
    } catch (reason) { setError(String(reason)); }
  };
  const changeKeys = async () => {
    if (!config) return;
    const normal = loadShortcutPreferences();
    const used = new Set([
      ...SHORTCUT_DEFINITIONS.map(definition => normal[definition.id]),
      ...(normal.linePrefixes ?? []).map(prefix => prefix.shortcut),
      ...loadFolderMoveShortcutBindings(libraryId).map(binding => binding.shortcut)
    ]);
    if (used.has(config.depositKey) || used.has(config.openKey)) {
      setError("这个组合已用于普通命令或移动到文件夹，请换一个字母。"); return;
    }
    try { await invoke("set_private_shortcuts", { token, libraryId, ...config }); setConfig(null); setError(""); }
    catch (reason) { setError(String(reason)); }
  };
  return <>
    <header><h2>黑洞文件夹</h2><button type="button" onClick={onClose}>关闭并锁上</button></header>
    <p>这里的文档在应用内避见。库文件和灾备副本仍包含原文。</p>
    <div className="private-vault-actions"><input type="search" aria-label="查找私密文档" placeholder="查找私密文档" value={query} onChange={e => setQuery(e.target.value)} />
      <label><input type="checkbox" checked={searchBody} onChange={e => setSearchBody(e.target.checked)} /> 搜索正文</label>
      <button type="button" onClick={() => setConfig(config ? null : keys)}>快捷键</button></div>
    {config && <fieldset><legend>私密快捷键</legend>
      {(["depositKey","openKey"] as const).map(field => <label key={field}>{field === "depositKey" ? "投递" : "打开面板"}
        <select value={config[field]} onChange={e => setConfig({ ...config, [field]: e.target.value })}>
          {Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", key => <option key={key}>Ctrl+Alt+Shift+{key}</option>)}
        </select></label>)}
      <button type="button" onClick={() => void changeKeys()}>保存快捷键</button></fieldset>}
    <div className="private-workspace"><nav aria-label="私密文档">
      {entries.map(entry => <button key={entry.id} type="button"
        aria-current={draft?.id === entry.id || undefined} onClick={() => void select(entry.id)}>
        {draft?.id === entry.id ? draft.editedTitle ?? displayBase : documentDisplayTitle(entry, showDraftTitles)}
      </button>)}
      {!entries.length && <p>没有匹配的文档</p>}
    </nav>
    {draft && <section className="private-editor"><label>标题<input aria-label="标题" value={draft.editedTitle ?? displayBase} onChange={e => editTitle(e.target.value)} /></label>
      <label>正文<textarea aria-label="正文" value={draft.body} onChange={e => update({ body: e.target.value })} spellCheck={false} /></label>
      <div className="private-vault-actions"><button type="button" disabled={saving} onClick={() => void save()}>保存</button>
        <button type="button" onClick={() => void act("restore_private_document")}>移回普通目录</button>
        <button type="button" onClick={() => setConfirmExport(true)}>导出此文…</button></div>
      <PrivateTitleAction key={draft.id} token={token} documentId={draft.id} libraryId={libraryId} beforePreview={save} onTitle={title => update({ editedTitle: title })} />
      {confirmExport && <div className="private-vault-actions"><span>导出的 Markdown 文件及其附件可在库外直接读取。</span>
        <button type="button" onClick={() => void act("export_private_document_markdown")}>选择位置并导出</button>
        <button type="button" onClick={() => setConfirmExport(false)}>取消</button></div>}
    </section>}</div>
    {error && <p role="alert">{error}</p>}
    {error && draft && <div className="private-vault-actions">{discardChanges
      ? <><span>将丢弃当前未保存的改动。</span><button type="button" onClick={() => void select(draft.id, true)}>确认重新读取</button>
          <button type="button" onClick={() => setDiscardChanges(false)}>保留改动</button></>
      : <button type="button" onClick={() => setDiscardChanges(true)}>重新读取已保存版本…</button>}</div>}
  </>;
}
