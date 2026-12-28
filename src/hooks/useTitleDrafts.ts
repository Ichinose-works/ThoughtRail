import { useCallback, useRef, useState } from "react";
import { validateInlineTitle, type TitleEditorSessionProps } from "../components/InlineTitleEditor";

interface TitleDraft {
  initialTitle: string;
  value: string;
  saving: boolean;
  error: string | null;
  focusPending: boolean;
  inline: boolean;
  location?: string;
}

export interface TitleDraftSnapshot { id: string; initialTitle: string; value: string; inline: boolean; location?: string }

// Window-owned input only. Authority, title history and undo stay in the existing save command.
export function useTitleDrafts(onSave: (documentId: string, title: string) => Promise<void>,
  validate: (value: string, id: string) => string | null = validateInlineTitle,
  initial: TitleDraftSnapshot[] = []) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, TitleDraft>>(() => new Map(initial
    .filter(draft => draft && typeof draft.id === "string" && typeof draft.value === "string" && typeof draft.initialTitle === "string")
    .map(draft => [draft.id, { ...draft, inline: draft.inline || draft.location === "caret",
      saving: false, error: null, focusPending: false }])));
  const draftsRef = useRef(drafts);
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const validateRef = useRef(validate); validateRef.current = validate;
  const pendingRef = useRef(new Map<string, Promise<boolean>>());
  const automaticCommitPaused = useRef(false);
  const pauseAutomaticCommit = useCallback(() => { automaticCommitPaused.current = true; }, []);
  const resumeAutomaticCommit = useCallback(() => { automaticCommitPaused.current = false; }, []);
  const [revealRequest, setRevealRequest] = useState<{ documentId: string; requestId: number } | null>(null);

  const update = useCallback((id: string, draft: TitleDraft | null) => {
    const next = new Map(draftsRef.current);
    if (draft) next.set(id, draft);
    else next.delete(id);
    draftsRef.current = next;
    setDrafts(next);
  }, []);

  const start = useCallback((id: string, title: string, location?: string) => {
    const previous = draftsRef.current.get(id);
    // An unconfirmed collection must not turn into an auto-saving inline edit.
    const existing = previous?.location === "selection-preview" ? undefined : previous;
    update(id, existing ? { ...existing, location, inline: true, focusPending: true } : {
      initialTitle: title, value: title, saving: false, error: null, focusPending: true, inline: true, location
    });
    setRevealRequest((current) => ({ documentId: id, requestId: (current?.requestId ?? 0) + 1 }));
  }, [update]);

  const change = useCallback((id: string, value: string) => {
    const draft = draftsRef.current.get(id);
    if (draft && !draft.saving) update(id, { ...draft, value, error: null });
  }, [update]);

  const startAtCaret = useCallback((id: string, title: string, candidate?: string) => {
    const existing = draftsRef.current.get(id);
    if (existing?.inline || existing?.saving || existing?.location === "selection-preview" ||
        (existing && candidate !== undefined)) return false;
    update(id, {
      initialTitle: existing?.initialTitle ?? title, value: candidate ?? existing?.value ?? title,
      location: candidate === undefined ? "caret" : "selection-preview",
      saving: false, error: null, inline: false, focusPending: false
    });
    return true;
  }, [update]);

  const cancel = useCallback((id: string) => {
    if (!draftsRef.current.get(id)?.saving) update(id, null);
  }, [update]);

  const focusHandled = useCallback((id: string) => {
    const draft = draftsRef.current.get(id);
    if (draft?.focusPending) update(id, { ...draft, focusPending: false });
  }, [update]);

  const commit = useCallback((id: string): Promise<boolean> => {
    const pending = pendingRef.current.get(id);
    if (pending) return pending;
    const draft = draftsRef.current.get(id);
    if (!draft) return Promise.resolve(true);
    const error = validateRef.current(draft.value, id);
    if (error) {
      update(id, { ...draft, error });
      return Promise.resolve(false);
    }
    const title = draft.value.trim();
    if (title === draft.initialTitle) {
      update(id, null);
      return Promise.resolve(true);
    }
    const submitted = draft.location === "selection-preview" ? { ...draft, location: "caret" } : draft;
    update(id, { ...submitted, saving: true, error: null, focusPending: false });
    // Defer invoking the callback until the promise is registered: Enter, blur and close share it.
    const operation = Promise.resolve().then(() => saveRef.current(id, title)).then(() => {
      update(id, null);
      return true;
    }, (failure: unknown) => {
      update(id, { ...submitted, saving: false, error: String(failure), focusPending: false });
      return false;
    }).finally(() => pendingRef.current.delete(id));
    pendingRef.current.set(id, operation);
    return operation;
  }, [update]);

  const flush = useCallback(async () => {
    // Sequential commits also preserve the order of existing sidebar undo entries.
    for (const [id, draft] of [...draftsRef.current]) {
      if (draft.location === "selection-preview") continue;
      if (!(await commit(id))) return false;
    }
    return true;
  }, [commit]);

  const saveSelection = useCallback(async (id: string, currentTitle: string, title: string) => {
    const existing = draftsRef.current.get(id);
    if (existing?.inline || existing?.location === "caret" || existing?.location === "selection-preview") {
      throw new Error("请先保存或取消该文档已有的标题输入。");
    }
    if (!pendingRef.current.has(id)) update(id, {
      initialTitle: currentTitle, value: title, saving: false, error: null, focusPending: false, inline: false
    });
    // Register in the same pending map used by navigation, tab close and safe window close.
    if (!(await commit(id))) throw new Error(draftsRef.current.get(id)?.error ?? "标题未能保存。");
  }, [commit, update]);

  const editorProps = (id: string): TitleEditorSessionProps => {
    const draft = drafts.get(id);
    return {
      editing: draft?.inline ?? false, saving: draft?.saving ?? false,
      draftValue: draft?.value, error: draft?.error, focusRequested: draft?.focusPending ?? false,
      onDraftChange: (value) => change(id, value),
      onSave: () => { void commit(id); }, onCancel: () => cancel(id),
      onBlurSave: () => { if (!automaticCommitPaused.current) void commit(id); },
      onFocusHandled: () => focusHandled(id)
    };
  };

  const snapshot = () => [...draftsRef.current].filter(([, draft]) => draft.location !== "selection-preview").map(([id, draft]) => ({ id,
    initialTitle: draft.initialTitle, value: draft.value, inline: draft.inline, location: draft.location }));
  return { drafts, start, startAtCaret, change, cancel, commit, flush, saveSelection, revealRequest, editorProps, snapshot,
    pauseAutomaticCommit, resumeAutomaticCommit };
}

export type TitleDraftController = ReturnType<typeof useTitleDrafts>;
