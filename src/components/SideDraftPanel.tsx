import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { EditorView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { isolateHistory, redoDepth, undoDepth } from "@codemirror/commands";
import { EditorTabs } from "./DocumentTabs";
import { SingleDocumentView } from "./SingleDocumentView";
import { command, ContextActionMenu } from "./ContextActionMenu";
import { useDismissibleToolbarMenu } from "./ToolbarMenus";
import { SideDraftHistoryDialog } from "./SideDraftHistoryDialog";
import { SideDraftAiMenu } from "./SideDraftAiMenu";
import { SideDraftArchiveMenu, SideDraftDeleteDialog } from "./SideDraftArchiveMenu";
import { titleFromFragments } from "../utils/selectionTitle";
import { PASSAGE_ACTION, PASSAGE_STEP, passagesField, placePassage, removePassage, type PassageAction, type PassageStep } from "../passageExtensions";
import { collapseSide, distrustPassages, expandSide, holdsPassage, observePassagesShown, passagesOf, passagesShown, rememberPassages, textChange } from "../services/passages";
import type { EditorDisplayPreferences } from "../utils/editorDisplayPreferences";
import { useScrolledEdge } from "../hooks/useScrolledEdge";
import { useSideDraftTabs } from "../hooks/useSideDraftTabs";
import { observeSettingChange } from "../services/settingsSync";
import { broadcastVaultChange } from "../services/windowing";
import { waitForFileReferenceOperations } from "../services/fileSnapshots";
import {
  displaySide, displacedSideWrites, editSide, flushSideDraftWrites, forgetCleanSideWrites, listSideDrafts, mutateSideDraft,
  observeSideWrites, saveSideConflictAsCopy, savedSideRevision, setSideOwnerHidden, sideSaveError, sideScopeKey, sideWriteVersion,
  excerptRanges, trackSideOperation, type ExcerptRange, type SideAction, type SideDraftEntry,
  type SideDrafts, type SideScope
} from "../services/sideDrafts";
import {
  captureDraftSession, giveDraftSession, resetMountedDraft,
  restoreDraftScroll, retainedDraftSession, sideEditorId, visibleDraftEditor
} from "../utils/sideDraftEditorSession";
import { shortcutMatchesEvent, type ShortcutPreferences } from "../utils/shortcutPreferences";
import type { DocumentViewState, EditorRevealRequest, ImageAsset, ThoughtDocument } from "../types";
import "./sideDrafts.css";
import { Icon } from "./Icon";
import { shownTitle } from "../utils/documentDisplayTitle";

interface Props {
  open: boolean;
  /** Closed, but still sliding out of sight. */
  leaving?: boolean;
  setOpen: (value: boolean) => void;
  initialQuickMode: boolean;
  /** Moves the whole manuscript into a new side draft. */
  onTransferAll?: () => void;
  /** The draft it belongs to is out of sight, so nothing may be moved to or from it. */
  covered?: boolean;
  displayPreferences: EditorDisplayPreferences;
  onTransferUndoChange: (documentId: string, available: boolean) => void;
  onTransferred: (documentId: string, sideName: string) => void;
  libraryId?: string;
  owner?: ThoughtDocument | null;
  ownerTitle?: string;
  onActivate: (id: string) => void;
  flushDocument: (id: string) => Promise<boolean>;
  applyDocument: (doc: ThoughtDocument) => unknown;
  /** The latest text of a draft here, ahead of what has been rendered or saved. */
  readBody: (id: string) => string | undefined;
  /** A passage was edited here while its manuscript has no editor on screen. */
  onOwnerChange: (id: string, body: string) => void;
  /** Reads a draft again without giving up unsaved text. */
  refreshDocument: (id: string) => Promise<unknown>;
  onToggleHiddenShown: () => void;
  onPosition: (id: string, state: Partial<DocumentViewState>) => void;
  notice: (message: string) => void;
  imageAssets: readonly ImageAsset[];
  onImportImage: (file: File) => Promise<ImageAsset>;
  shortcuts: ShortcutPreferences;
  highlightMatchingSelection?: boolean;
  autoCompletion?: boolean;
  onFontScaleStep?: (direction: -1 | 1) => void;
}
interface OpenSide {
  documentId: string; sideId: string; from?: number; to?: number; sourceBody?: string; libraryId?: string;
  /** Positions are then counted from the start of this passage. */
  passage?: string;
}
interface Excerpt { documentId: string; ranges: readonly ExcerptRange[]; body: string; move: boolean }
interface TransferUndo { id: string; revision: number; token: string; original: ReturnType<typeof captureDraftSession> }
type KeepBoth = Extract<SideAction,{kind:"restoreKeepingMain"}>;
interface RestorePreview {key:string; mainTitle:string; sideTitle:string; sideBody:string; action:KeepBoth}

export function SideDraftPanel(props: Props) {
  const { libraryId, owner, open, setOpen, shortcuts } = props;
  const ownerId = owner?.isDraft ? undefined : owner?.id;
  const scope = libraryId && ownerId ? {libraryId, documentId: ownerId} : null;
  const key = scope && sideScopeKey(scope);
  const current = useRef(props);
  current.current = props;
  const [loaded, setLoaded] = useState<{key: string; state: SideDrafts} | null>(null);
  const tabBook = useSideDraftTabs();
  const tabs = key ? tabBook.get(key) : null;
  const selected = tabs?.active;
  useScrolledEdge(".side-draft-panel", `${open}/${key}/${selected}`);
  const [quickMode, setQuickMode] = useState<boolean | null>(null);
  const quick = quickMode ?? props.initialQuickMode;
  const more = useDismissibleToolbarMenu();
  const [tabMenu, setTabMenu] = useState<{ draft: SideDraftEntry; opener: HTMLButtonElement; x:number; y:number } | null>(null);
  const [deletion, setDeletion] = useState<{ key: string; draft: SideDraftEntry } | null>(null);
  const deletionOpener = useRef<HTMLButtonElement | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [history, setHistory] = useState<{key: string; sideId: string} | null>(null);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [rename, setRename] = useState<{id: string; value: string; revision: number} | null>(null);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const renaming = useRef<{ key: string; sideId: string; task: ReturnType<typeof perform> } | null>(null);
  const knownRevisions = useRef(new Map<string,Map<string,number>>());
  const rememberRevisions = (key: string, data: SideDrafts) =>
    knownRevisions.current.set(key,new Map(data.drafts.map(draft=>[draft.id,draft.revision])));
  const undo = useRef(new Map<string,TransferUndo>());
  /** Undo steps still on their way to the side draft, in order. */
  const steps = useRef(0), followed = useRef<Promise<void>>(Promise.resolve());
  const pendingOpen = useRef<OpenSide | null>(null);
  const requestNumber = useRef(0);
  const [refresh, setRefresh] = useState(0);
  const [reveal, setReveal] = useState<EditorRevealRequest | null>(null);
  const mounted = useRef(true);
  const requestEpoch = useRef(0);
  const [selection, setSelection] = useState<{id:string; anchor:number; head:number} | null>(null);
  useSyncExternalStore(observeSideWrites, sideWriteVersion);
  const hiddenShown = useSyncExternalStore(observePassagesShown, passagesShown, passagesShown);
  const state = loaded && loaded.key === key ? loaded.state : null;
  const draftsRef = useRef<readonly SideDraftEntry[]>([]);
  draftsRef.current = state?.drafts ?? [];
  const raw = state?.drafts.find(d => d.id === selected);
  const side = raw && scope ? displaySide(scope,raw) : null;
  const manuscript = (id: string) => (current.current.readBody(id) ?? "").replace(/\r\n?/g,"\n");
  const readable = (sideId: string, body: string) => ownerId ? expandSide(sideId,body,{id:ownerId,body:manuscript(ownerId)}) : {text:body,passages:[]};
  // The passages are read where they are, so a change on either side shows on both at once.
  const live = side && readable(side.id,side.body.replace(/\r\n?/g,"\n"));
  if (side && live) rememberPassages(sideEditorId(side.id),live.text,live.passages);
  const saveError = scope && raw && sideSaveError(scope,raw.id);
  const pendingTransfer = key && undo.current.get(key);
  const canUndoTransfer = !!pendingTransfer && (!state || state.drafts.some(draft => draft.id === pendingTransfer.id));
  useEffect(() => {
    if (ownerId) current.current.onTransferUndoChange(ownerId, canUndoTransfer);
  }, [ownerId, key, canUndoTransfer]);
  useEffect(() => {
    if (open && quickMode === null) setQuickMode(props.initialQuickMode);
  }, [open, quickMode, props.initialQuickMode]);
  useEffect(() => {
    setTabMenu(null);
    setDeletion(null);
    more.setOpen(false);
    setHistory(null);
    setRename(null);
  }, [key,open]);

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  // Closed while writing here, the caret goes back to the manuscript. Anywhere else it stays.
  const panel = useRef<HTMLElement>(null);
  const focusInside = useRef(false);
  useEffect(() => {
    const track = (event: FocusEvent) => { focusInside.current = event.target instanceof Node && !!panel.current?.contains(event.target); };
    window.addEventListener("focusin",track);
    return () => window.removeEventListener("focusin",track);
  }, []);
  useEffect(() => {
    if (open || !ownerId || !focusInside.current) return;
    focusInside.current = false;
    const frame = requestAnimationFrame(() => {
      if (current.current.owner?.id === ownerId && !current.current.open) visibleDraftEditor(ownerId)?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // What is on its way out keeps its text until it is gone. Another draft in front, or one just hidden, has nothing to keep.
  const present = open || !!props.leaving && loaded?.key === key;
  useEffect(() => {
    if (!scope || !key || !present) return;
    let cancelled = false;
    setError("");
    setPreview(null);
    const read = async () => {
      const epoch = ++requestEpoch.current;
      const req = pendingOpen.current?.documentId === scope.documentId &&
        (!pendingOpen.current.libraryId || pendingOpen.current.libraryId === scope.libraryId) ? pendingOpen.current : null;
      try {
        let result = await listSideDrafts(scope);
        if (cancelled || epoch !== requestEpoch.current) return;
        const archived = req && result.archived.find(draft => draft.id === req.sideId);
        if (archived) {
          // Following an explicit paragraph reference brings its archived side draft back into the tab strip.
          result = (await trackSideOperation(mutateSideDraft(scope,{kind:"reopen", sideId:archived.id, expectedRevision:archived.revision}))).state;
          if (cancelled || epoch !== requestEpoch.current) return;
        }
        rememberRevisions(key,result);
        // A version was restored or another window moved a passage: the manuscript is read again as well.
        const held = passagesOf(scope.documentId,manuscript(scope.documentId));
        if (!steps.current && !running.current && result.drafts.some(draft => held.some(passage => passage.sideId === draft.id && !holdsPassage(draft.body,passage.id)) ||
            readable(draft.id,draft.body).passages.some(passage => !passage.sideId))) void current.current.refreshDocument(scope.documentId);
        const row = result.drafts.find(d => d.id === req?.sideId);
        tabBook.reconcile(key,result);
        setLoaded({key,state:result});
        if (req) {
          pendingOpen.current = null;
          if (row) {
            tabBook.open(key,row.id);
            const shown = readable(row.id,displaySide(scope,row).body.replace(/\r\n?/g,"\n"));
            const start = shown.passages.find(passage => passage.id === req.passage)?.from ?? 0;
            const end = req.from === undefined ? shown.text.length : start + req.from;
            setReveal({ documentId:sideEditorId(row.id), anchor:end, head:req.to === undefined ? end : start + req.to,
              sourceBody:req.sourceBody, requestId:++requestNumber.current,
              onStale:()=>setError("侧稿文字已变化，无法确认原段位置") });
          } else setError("这份侧稿已发生变化，当前主篇中找不到它");
        }
      } catch (e) {
        if (!cancelled && epoch === requestEpoch.current) {
          if (pendingOpen.current === req) pendingOpen.current = null;
          setError(String(e));
        }
      }
    };
    void read();
    const unobserve = observeSettingChange(key, () => { void read(); });
    const applied = (event: Event) => {
      const target = (event as CustomEvent<SideScope>).detail;
      if (target?.libraryId === scope.libraryId && target.documentId === scope.documentId) void read();
    };
    window.addEventListener("thoughtrail:side-ai-applied",applied);
    return () => {
      cancelled = true;
      window.removeEventListener("thoughtrail:side-ai-applied",applied);
      unobserve(); forgetCleanSideWrites(scope);
    };
  }, [key,present,refresh]);

  function visibleSideEditor() {
    const host = document.activeElement?.closest<HTMLElement>(".side-draft-panel .cm-editor");
    return host ? EditorView.findFromDOM(host) : null;
  }
  function focusSide(id: string) {
    requestAnimationFrame(() => {
      if (current.current.open) visibleDraftEditor(sideEditorId(id))?.focus();
    });
  }
  function choose(id: string, focusEditor = true) {
    if (!key) return;
    setReveal(null);
    setRename(null);
    tabBook.open(key,id);
    if (focusEditor) focusSide(id);
  }
  const isHere = (s: SideScope) => mounted.current && current.current.libraryId === s.libraryId &&
    current.current.owner?.id === s.documentId;
  function showFailure(message: string, target: SideScope) {
    if (!mounted.current || current.current.libraryId !== target.libraryId) return;
    if (current.current.open && isHere(target)) setError(message);
    else current.current.notice(message);
  }

  async function perform(target: SideScope, action: SideAction, selectAffected = true) {
    if (running.current) { showFailure("上一项侧稿操作正在保存，请稍后再试",target); return; }
    // What is about to change must be in view, not under an old version of it.
    setHistory(null);
    const targetKey = sideScopeKey(target);
    const initialExcerptTarget = tabBook.last(targetKey);
    const sourceView = visibleDraftEditor(target.documentId);
    const removingTab = action.kind === "close" || action.kind === "delete";
    const affectedEditor = removingTab ? visibleDraftEditor(sideEditorId(action.sideId)) : null;
    if (affectedEditor?.composing) { showFailure("请先完成输入法组字",target); return; }
    const restoring = action.kind === "undoTransfer" || action.kind === "restoreKeepingMain";
    const movingMain = action.kind === "transfer" || action.kind === "restoreKeepingMain";
    const held = passagesOf(target.documentId,manuscript(target.documentId));
    const givingBack = action.kind === "release" || action.kind === "erase" || action.kind === "delete" && held.some(passage => passage.sideId === action.sideId);
    const structural = movingMain || restoring || givingBack || action.kind === "excerpt";
    const returnFocus = givingBack && !sourceView?.hasFocus ? visibleSideEditor() : null;
    const frozenRoot = (movingMain || restoring || givingBack || (action.kind === "excerpt" && action.moveText))
      ? sourceView?.dom.closest<HTMLElement>(".app-shell") : affectedEditor?.dom.closest<HTMLElement>(".side-draft-content");
    const wasInert = frozenRoot?.inert ?? false;
    const wasFocused = sourceView?.hasFocus;
    if (frozenRoot) frozenRoot.inert = true;
    running.current = true;
    let completedHandoff = false;
    setBusy(true);
    setError("");
    try {
      if (!(await waitForFileReferenceOperations())) throw new Error("附件尚未就绪，请核对后重试");
      if (!(await flushSideDraftWrites(target))) throw new Error("请先处理侧稿的保存提示");
      if (structural && !(await current.current.flushDocument(target.documentId))) throw new Error("正文尚未保存，请先处理保存提示");
      const original = movingMain ? captureDraftSession(target.documentId) : null;
      if (movingMain && !original) throw new Error("请先打开正文，再转为侧稿");
      if ((action.kind === "transfer" || action.kind === "excerpt") &&
          sourceView?.state.doc.toString() !== action.expectedBody) throw new Error("正文已变化，请重新确认");
      let returning = restoring
        ? retainedDraftSession(sideEditorId(action.sideId)) ?? undo.current.get(targetKey)?.original ?? null : null;
      if (action.kind === "undoTransfer" && sourceView && (undoDepth(sourceView.state) || redoDepth(sourceView.state))) {
        throw new Error("SIDE_RESTORE_CHANGED");
      }
      if (action.kind === "restoreKeepingMain" && sourceView?.state.doc.toString() !== action.expectedBody.replace(/\r\n?/g,"\n")) {
        throw new Error("SIDE_RESTORE_CHANGED");
      }
      let guardedAction = action;
      if (action.kind === "excerpt" && action.moveText && action.sideId) {
        const observed = knownRevisions.current.get(targetKey)?.get(action.sideId);
        guardedAction = {...action,expectedSideRevision:savedSideRevision(target,action.sideId,observed)};
      }
      if (action.kind === "rename" || removingTab) {
        const saved = savedSideRevision(target,action.sideId,action.expectedRevision);
        guardedAction = {...action,expectedRevision:saved ?? action.expectedRevision};
      }
      const receipt = await mutateSideDraft(target,guardedAction);
      if (current.current.libraryId !== target.libraryId) return;
      rememberRevisions(targetKey,receipt.state);
      if (returning && returning.history.documentText !== receipt.main?.body.replace(/\r\n?/g,"\n")) returning = null;
      completedHandoff = movingMain || restoring;
      if (isHere(target)) requestEpoch.current++;
      const affected = receipt.state.drafts.find(d => d.id === receipt.affectedId);
      if (action.kind === "transfer" && affected && receipt.transferToken) {
        giveDraftSession(sideEditorId(affected.id),original);
        undo.current.set(targetKey,{id:affected.id, token:receipt.transferToken, revision:affected.revision, original});
        if (undo.current.size > 64) undo.current.delete(undo.current.keys().next().value!);
        giveDraftSession(target.documentId,null);
      }
      if (action.kind === "restoreKeepingMain" && affected) giveDraftSession(sideEditorId(affected.id),original);
      if (restoring) {
        undo.current.delete(targetKey);
        giveDraftSession(target.documentId,returning);
      }
      if (action.kind === "delete" && undo.current.get(targetKey)?.id === action.sideId) undo.current.delete(targetKey);
      if (receipt.main) {
        const body = receipt.main.body.replace(/\r\n?/g,"\n");
        if ((action.kind === "excerpt" && action.moveText || givingBack) && sourceView?.state.doc.toString() === body) {
          // Its own undo step, so Ctrl+Z takes back exactly this and the side draft can follow it.
          const now = passagesOf(target.documentId,body), before = sourceView.state.field(passagesField);
          sourceView.dispatch({ annotations:isolateHistory.of("full"), effects:[
            ...now.filter(passage => !before.some(other => other.id === passage.id)).map(passage => placePassage.of(passage)),
            ...before.filter(passage => !now.some(other => other.id === passage.id)).map(passage => removePassage.of(passage.id))] });
        }
        else if (movingMain || restoring) resetMountedDraft(target.documentId,receipt.main.body);
        current.current.applyDocument(receipt.main);
        if (movingMain || restoring) {
          const cursor = sourceView?.state.selection.main;
          current.current.onPosition(target.documentId,{anchor:cursor?.anchor ?? 0, head:cursor?.head ?? 0,
            scrollTop:returning?.reading?.top ?? 0, scrollAnchor:returning?.reading?.anchor});
        }
        const kind = action.kind === "create" || (action.kind === "excerpt" && !action.moveText) ? "library" : "body";
        void broadcastVaultChange(target.documentId,kind).catch(e => current.current.notice(String(e)));
      } else if (action.kind === "create" || action.kind === "excerpt") {
        // Creating a side draft also retains even a completely blank owner.
        void broadcastVaultChange(target.documentId,"library").catch(e => current.current.notice(String(e)));
      }
      const removedActive = removingTab && tabBook.get(targetKey).active === action.sideId;
      tabBook.reconcile(targetKey,receipt.state,restoring || removingTab ? action.sideId : undefined);
      if (affected) {
        if (action.kind === "excerpt") {
          const last = tabBook.last(targetKey);
          if (!last || last === initialExcerptTarget || last === affected.id) tabBook.remember(targetKey,affected.id);
          current.current.notice(`${action.ranges.length > 1 ? `${action.ranges.length} 段` : ""}选中文字已${action.moveText ? "收进" : "复制到"}《${affected.name}》`);
        } else if (action.kind === "rename") {
          if (tabBook.get(targetKey).active === affected.id) tabBook.remember(targetKey,affected.id);
        }
        else if (selectAffected) {
          tabBook.open(targetKey,affected.id);
          if ((action.kind === "create" || action.kind === "reopen") && isHere(target)) focusSide(affected.id);
          if (action.kind === "transfer") current.current.onTransferred(target.documentId,affected.name);
        }
      }
      if (action.kind === "release") current.current.notice("已放回正文");
      if (action.kind === "erase") current.current.notice("已从原文删除，在正文按 Ctrl+Z 可以恢复");
      if (isHere(target)) {
        // Rendered before the text can be written in again, whose next edit starts from this version.
        flushSync(() => setLoaded({key:targetKey,state:receipt.state}));
        if (action.kind === "rename") setRename(old => old?.id === action.sideId ? null : old);
        setReveal(null);
        setPreview(null);
        if (removedActive) {
          const next = tabBook.get(targetKey).active;
          if (next) focusSide(next);
          else requestAnimationFrame(() => { if (isHere(target)) addButton.current?.focus(); });
        } else if (action.kind === "delete") {
          const opener = deletionOpener.current;
          requestAnimationFrame(() => {
            if (!isHere(target) || !current.current.open) return;
            if (opener?.isConnected) opener.focus({preventScroll:true});
            else {
              const active = tabBook.get(targetKey).active;
              if (active) visibleDraftEditor(sideEditorId(active))?.focus();
              else addButton.current?.focus();
            }
          });
        }
      }
      return receipt;
    } catch (e) {
      if (restoring && String(e).includes("SIDE_RESTORE_CHANGED")) {
        try {
          const snapshot = await mutateSideDraft(target,{kind:"previewRestore",sideId:action.sideId,token:action.token});
          if (!isHere(target)) return;
          const draft = snapshot.state.drafts.find(d=>d.id===action.sideId);
          if (!snapshot.main || !draft || snapshot.main.updatedAt === undefined) throw new Error("找不到这次整稿转移");
          current.current.applyDocument(snapshot.main);
          setLoaded({key:targetKey,state:snapshot.state});
          setPreview({key:targetKey, mainTitle:current.current.ownerTitle ?? shownTitle(snapshot.main.title),
            sideTitle:draft.name, sideBody:draft.body, action:{kind:"restoreKeepingMain",sideId:draft.id,
              token:action.token, expectedRevision:draft.revision, expectedBody:snapshot.main.body, expectedMainVersion:snapshot.main.updatedAt}});
          setError(action.kind === "restoreKeepingMain" ? "这两份稿件刚有变化，请核对更新后的预览" : "");
        } catch (reason) { showFailure(String(reason),target); }
      } else {
        showFailure(String(e),target);
        if (action.kind === "excerpt" && action.sideId) {
          // The failed cut kept the selection. Refresh a vanished target for the next explicit attempt.
          const latest = await listSideDrafts(target).catch(()=>null);
          if (latest && current.current.libraryId === target.libraryId &&
              !latest.drafts.some(draft=>draft.id===action.sideId)) {
            tabBook.reconcile(targetKey,latest,action.sideId);
            rememberRevisions(targetKey,latest);
            if (isHere(target)) setLoaded({key:targetKey,state:latest});
          }
        }
      }
    }
    finally {
      if (frozenRoot) frozenRoot.inert = wasInert;
      running.current = false;
      if (mounted.current) setBusy(false);
      if (returnFocus?.dom.isConnected) returnFocus.focus();
      else if (isHere(target) && (completedHandoff || (frozenRoot && !restoring && !removingTab && wasFocused))) {
        requestAnimationFrame(() => {
          if (!isHere(target)) return;
          visibleDraftEditor(target.documentId)?.focus();
          if (completedHandoff) restoreDraftScroll(target.documentId);
        });
      }
    }
  }
  /** Brings the side draft in line with an undo or redo in the manuscript that showed or hid passages. */
  async function followStep(target: SideScope, step: PassageStep) {
    const props = current.current;
    if (props.libraryId !== target.libraryId) return;
    try {
      if (!(await flushSideDraftWrites(target)) || !(await props.flushDocument(target.documentId))) throw new Error("请先处理保存提示");
      const actions: SideAction[] = step.released.length ? [{kind:"release",ids:step.released}] : [];
      const body = manuscript(target.documentId), held = passagesOf(target.documentId,body);
      for (const sideId of new Set(step.hidden.map(passage => passage.sideId))) {
        const again = held.filter(passage => passage.sideId === sideId && step.hidden.some(other => other.id === passage.id));
        if (again.length) actions.push({kind:"excerpt", sideId, expectedBody:body, moveText:true, ids:again.map(passage => passage.id),
          ranges:again.map(({from,to}) => ({from,to}))});
      }
      for (const action of actions) {
        const receipt = await mutateSideDraft(target,action);
        if (current.current.libraryId !== target.libraryId) return;
        const targetKey = sideScopeKey(target);
        rememberRevisions(targetKey,receipt.state);
        tabBook.reconcile(targetKey,receipt.state);
        // On screen before the side draft can be written in again: its next edit starts from this version.
        flushSync(() => {
          if (isHere(target)) { requestEpoch.current++; setLoaded({key:targetKey,state:receipt.state}); }
          // Quick undos wait for the last one, so that none of them shows an older state again.
          if (receipt.main && steps.current === 1) props.applyDocument(receipt.main);
        });
        void broadcastVaultChange(target.documentId,"body").catch(e => props.notice(String(e)));
        const name = receipt.state.drafts.find(draft => draft.id === receipt.affectedId)?.name;
        props.notice(action.kind === "release" ? "已放回正文" : `已重新收进《${name}》`);
      }
    } catch (e) {
      if (current.current.libraryId !== target.libraryId) return;
      props.notice(`${step.released.length ? "没能放回正文" : "没能收进侧稿"}：${String(e)}`);
      distrustPassages(target.documentId);
      void props.refreshDocument(target.documentId);
    }
  }
  /** Writes a passage edited in the side draft where it stands in the manuscript. */
  function writePassage(ownerId: string, id: string, text: string) {
    const view = visibleDraftEditor(ownerId), body = view ? view.state.doc.toString() : manuscript(ownerId);
    const held = view ? view.state.field(passagesField) : passagesOf(ownerId,body);
    const passage = held.find(passage => passage.id === id);
    if (!passage) return;
    const change = textChange(body.slice(passage.from,passage.to),text), grown = text.length - (passage.to - passage.from);
    if (!grown && !change.insert) return;
    const edit = {from:passage.from + change.from, to:passage.from + change.to, insert:change.insert}, next = {...passage, to:passage.to + grown};
    if (view) view.dispatch({changes:edit, effects:placePassage.of(next), filter:false, annotations:Transaction.addToHistory.of(false)});
    else {
      const written = body.slice(0,edit.from) + edit.insert + body.slice(edit.to);
      rememberPassages(ownerId,written,held.map(other => other.id === id ? next :
        other.from >= passage.to ? {...other, from:other.from + grown, to:other.to + grown} : other));
      current.current.onOwnerChange(ownerId,written);
    }
  }
  const actionRef = useRef(perform);
  actionRef.current = perform;
  const stepRef = useRef(followStep);
  stepRef.current = followStep;
  const run = (action: SideAction, selectAffected?: boolean) =>
    scope && void trackSideOperation(perform(scope,action,selectAffected));

  useEffect(() => {
    function requestSide(event: Event) {
      const req = (event as CustomEvent<OpenSide>).detail;
      if (!req?.documentId || !req.sideId || !current.current.libraryId) return;
      if (req.libraryId && req.libraryId !== current.current.libraryId) return;
      pendingOpen.current = req;
      if (current.current.owner?.id !== req.documentId) current.current.onActivate(req.documentId);
      current.current.setOpen(true);
      setRefresh(n => n+1);
    }
    function excerpt(detail: Excerpt) {
      const lib = current.current.libraryId;
      const ranges = excerptRanges(detail?.ranges ?? []);
      if (!lib || !detail?.documentId || detail.documentId.startsWith("side:") || !ranges.length) return;
      void trackSideOperation(actionRef.current({libraryId:lib,documentId:detail.documentId},{
        kind:"excerpt", expectedBody:detail.body, ranges, moveText:detail.move,
        sideId:tabBook.last(sideScopeKey({libraryId:lib,documentId:detail.documentId})) ?? undefined
      }));
    }
    // Menus name the draft an excerpt will land in, when it is known here.
    function nameTarget(event: Event) {
      const detail = (event as CustomEvent<{ documentId: string; name?: string }>).detail, lib = current.current.libraryId;
      if (!lib || current.current.owner?.id !== detail.documentId) return;
      const last = tabBook.last(sideScopeKey({libraryId:lib,documentId:detail.documentId}));
      detail.name = draftsRef.current.find(draft => draft.id === last)?.name;
    }
    function receiveExcerpt(event: Event) { excerpt((event as CustomEvent<Excerpt>).detail); }
    function transfer(event: Event) {
      const target = (event as CustomEvent<SideScope & {undo: boolean}>).detail;
      if (!target || target.libraryId !== current.current.libraryId || target.documentId !== current.current.owner?.id ||
          current.current.owner?.isDraft || running.current) return;
      const previous = undo.current.get(sideScopeKey(target));
      const view = visibleDraftEditor(target.documentId);
      if (target.undo && !previous || !target.undo && !view?.state.doc.length) return;
      current.current.setOpen(true);
      const action: SideAction = target.undo && previous
        ? {kind:"undoTransfer", sideId:previous.id, token:previous.token, expectedRevision:previous.revision}
        : {kind:"transfer", expectedBody:view!.state.doc.toString()};
      void trackSideOperation(actionRef.current(target, action));
    }
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented || event.repeat || !current.current.shortcuts.collectSideExcerpt ||
          !shortcutMatchesEvent(current.current.shortcuts.collectSideExcerpt,event)) return;
      const element = event.target instanceof HTMLElement && event.target.closest<HTMLElement>(".cm-editor");
      if (!element || element.closest("[data-side-draft-id], [data-private-editor], [inert]")) return;
      const view = EditorView.findFromDOM(element), id = element.dataset.editorDocumentId;
      if (!view || !id || id.startsWith("draft-") || !current.current.libraryId) return;
      const ranges = excerptRanges(view.state.selection.ranges);
      event.preventDefault();
      // Several selected passages go together in document order.
      if (!ranges.length) { current.current.notice("请先选择要摘录的文字"); return; }
      excerpt({ documentId:id, ranges, body:view.state.doc.toString(), move:true });
    }
    function historyStep(event: Event) {
      const step = (event as CustomEvent<PassageStep>).detail, libraryId = current.current.libraryId;
      if (!step?.documentId || !libraryId) return;
      setHistory(null);
      steps.current++;
      // Words typed there meanwhile would be based on the text before this step and could not be saved.
      const content = panel.current?.querySelector<HTMLElement>(".side-draft-content");
      if (content) content.inert = true;
      const run = followed.current.then(() => stepRef.current({libraryId,documentId:step.documentId},step)).finally(() => {
        steps.current--;
        if (content) requestAnimationFrame(() => { if (!steps.current) content.inert = false; });
      });
      followed.current = run;
      void trackSideOperation(run);
    }
    function passageAction(event: Event) {
      const { documentId, action, ids, from, to } = (event as CustomEvent<PassageAction>).detail;
      const { libraryId, owner } = current.current;
      if (!libraryId) return;
      if (action === "open") {
        const passage = passagesOf(documentId,manuscript(documentId)).find(passage => ids.includes(passage.id));
        if (passage) window.dispatchEvent(new CustomEvent<OpenSide>("thoughtrail:open-side-draft",
          {detail:{documentId, libraryId, sideId:passage.sideId, passage:passage.id, from:from ?? 0, to}}));
        return;
      }
      if (!owner) return;
      if (action !== "locate") { void trackSideOperation(actionRef.current({libraryId,documentId:owner.id},{kind:action,ids})); return; }
      const view = visibleDraftEditor(owner.id), passage = view?.state.field(passagesField).find(passage => ids.includes(passage.id));
      if (!view || !passage) return;
      view.dispatch({selection:{anchor:passage.from}, effects:EditorView.scrollIntoView(passage.from,{y:"center"}), userEvent:"select.pointer"});
      view.focus();
    }
    function privacy(event: Event) {
      const d = (event as CustomEvent<SideScope & {hidden:boolean}>).detail;
      if (d.libraryId !== current.current.libraryId) return;
      setSideOwnerHidden(d,d.hidden);
      if (d.hidden) {
        undo.current.delete(sideScopeKey(d));
        knownRevisions.current.delete(sideScopeKey(d));
        tabBook.forget(sideScopeKey(d));
        if (current.current.owner?.id === d.documentId) {
          requestEpoch.current++;
          pendingOpen.current = null;
          setLoaded(null);
          current.current.setOpen(false);
        }
      }
    }
    window.addEventListener("thoughtrail:open-side-draft",requestSide);
    window.addEventListener("thoughtrail:side-transfer",transfer);
    window.addEventListener("thoughtrail:side-excerpt",receiveExcerpt);
    window.addEventListener("thoughtrail:side-target",nameTarget);
    window.addEventListener("thoughtrail:privacy-changed",privacy);
    window.addEventListener(PASSAGE_STEP,historyStep);
    window.addEventListener(PASSAGE_ACTION,passageAction);
    window.addEventListener("keydown",shortcut,true);
    return () => {
      window.removeEventListener("thoughtrail:open-side-draft",requestSide);
      window.removeEventListener("thoughtrail:side-transfer",transfer);
      window.removeEventListener("thoughtrail:side-excerpt",receiveExcerpt);
      window.removeEventListener("thoughtrail:side-target",nameTarget);
      window.removeEventListener("thoughtrail:privacy-changed",privacy);
      window.removeEventListener(PASSAGE_STEP,historyStep);
      window.removeEventListener(PASSAGE_ACTION,passageAction);
      window.removeEventListener("keydown",shortcut,true);
    };
  }, []);

  if (!present || !scope || !key) return null;
  function recoverCopy(target: SideScope, id: string) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    void trackSideOperation(saveSideConflictAsCopy(target,id,body => readable(id,body).text).then(result => {
      if (!isHere(target)) return;
      const ownerKey = sideScopeKey(target);
      tabBook.reconcile(ownerKey,result.state,id);
      rememberRevisions(ownerKey,result.state);
      setLoaded({key:ownerKey,state:result.state});
      if (result.affectedId) choose(result.affectedId);
    }).catch(e => showFailure(String(e),target)).finally(() => { running.current = false; if (mounted.current) setBusy(false); }));
  }
  const drafts = state?.drafts ?? [];
  const editorId = side && sideEditorId(side.id);
  function startRename(id: string, value?: string) {
    const draft = drafts.find(row => row.id === id);
    if (!draft) return;
    if (id !== selected) choose(id, false);
    setRename({id, value:value ?? draft.name, revision:draft.revision});
    setTabMenu(null);
  }
  function saveName(name: string) {
    if (!scope || !key || !side || !rename || rename.id !== side.id || running.current) return;
    const clean = name.trim();
    if (!clean) { setError("侧稿名不能为空"); return; }
    if (clean === side.name) { setRename(null); return; }
    const task = trackSideOperation(perform(scope, {kind:"rename",sideId:side.id, name:clean, expectedRevision:rename.revision}));
    renaming.current = {key, sideId:side.id, task};
    void task.finally(() => { if (renaming.current?.task === task) renaming.current = null; });
    return task;
  }
  function closeTab(id: string) {
    const target = scope;
    const draft = drafts.find(row => row.id === id);
    if (!target || !draft) return;
    // A click on × can blur the title input and start saving its new name before the click arrives.
    let renameTask = renaming.current?.key === key && renaming.current.sideId === id ? renaming.current.task : undefined;
    if (!renameTask && rename?.id === id && rename.value.trim() !== draft.name) {
      renameTask = saveName(rename.value);
      if (!renameTask) return;
    }
    if (!renameTask) { run({kind:"close",sideId:id,expectedRevision:draft.revision},false); return; }
    void trackSideOperation(renameTask.then(receipt => {
      const saved = receipt?.state.drafts.find(row => row.id === id);
      if (saved && isHere(target)) return perform(target,{kind:"close",sideId:id,expectedRevision:saved.revision},false);
    }));
  }
  function requestDelete(draft: SideDraftEntry, opener: HTMLButtonElement) {
    if (!key || running.current) return;
    deletionOpener.current = opener;
    setDeletion({key,draft});
  }
  function cancelDelete() {
    setDeletion(null);
    requestAnimationFrame(() => deletionOpener.current?.focus({preventScroll:true}));
  }
  const activeRename = rename?.id === side?.id ? rename : null;
  const shownSide = side && {...side,body:readable(side.id,side.body).text};
  const selectedRange = selection?.id === editorId ? selection : null;
  const reading = history?.key === key;
  // The menu it was opened from is gone by now, so the way back is named here.
  function closeHistory() {
    setHistory(null);
    requestAnimationFrame(() => more.ref.current?.querySelector("button")?.focus({preventScroll:true}));
  }
  return <aside ref={panel} className="side-draft-panel" aria-label="侧稿" inert={props.covered || !open} onKeyDownCapture={event => {
    const keyEvent = event.nativeEvent;
    if (event.defaultPrevented || keyEvent.isComposing || event.key === "Process" ||
        (event.target as HTMLElement).closest('[role="dialog"]')) return;
    const matches = (id: Exclude<keyof ShortcutPreferences, "linePrefixes">) =>
      shortcutMatchesEvent(shortcuts[id],keyEvent);
    const close = matches("closeDocumentTab");
    const direction = matches("nextDocumentTab") ? 1 : matches("previousDocumentTab") ? -1 : 0;
    if (close || direction) {
      event.preventDefault(); event.stopPropagation();
      if (busy || event.repeat) return;
      if (close) { if (selected) closeTab(selected); }
      else if (drafts.length > 1) {
        const index = drafts.findIndex(d => d.id === selected);
        choose(drafts[(index + direction + drafts.length) % drafts.length].id);
      }
      return;
    }
    if (!side || (event.target as HTMLElement).closest("input,textarea,select,[role=menu]")) return;
    const editTitle = matches("editTitle"), title = matches("generateTitle"), polish = matches("polish");
    if (!editTitle && !title && !polish && !matches("organize") && !matches("nameByDate") && !matches("nameByNumber")) return;
    event.preventDefault(); event.stopPropagation();
    if (event.repeat || busy) return;
    if (editTitle) {
      const view = visibleDraftEditor(sideEditorId(side.id));
      const fragment = view && titleFromFragments(view.state.doc,view.state.selection.ranges);
      startRename(side.id,fragment || undefined);
    } else if (title || polish) {
      window.dispatchEvent(new CustomEvent("thoughtrail:side-ai-shortcut", {detail:{scope,side:shownSide,kind:title ? "title" : "polish"}}));
    }
  }}>
    {/* While its history covers the side draft, nothing underneath can be typed into. */}
    <div className="side-draft-live" inert={reading}>
    <header className="side-draft-toolbar" aria-label="侧稿工具栏" onWheel={event => {
      if (!event.ctrlKey && !event.shiftKey && !event.deltaX) event.currentTarget.querySelector(".tabs")?.scrollBy({left:event.deltaY});
    }}>
      <EditorTabs label="侧稿标签" tabs={drafts.map(d=>({id:d.id,title:d.name}))} previewId={null}
        activeId={selected ?? null} onActivate={choose} onClose={closeTab} onTabMenu={(id, position, opener)=>{
          const draft = drafts.find(row=>row.id===id);
          if (draft && !busy) setTabMenu({draft,opener,...position});
        }}/>
      <button ref={addButton} className="icon-button side-draft-new" type="button" title="新建侧稿" aria-label="新建侧稿"
        disabled={busy || !state} onClick={()=>run({kind:"create"})}><Icon name="plus" size={16} /></button>
      <div className="toolbar-spacer" />
      {quick && <button type="button" className="icon-button single-view-toggle--return" aria-label="退出专注" title="退出专注"
        onClick={() => setQuickMode(false)}><Icon name="exitQuick" size={18} /></button>}
      <SideDraftArchiveMenu key={key} ready={!!state && !busy} archived={state?.archived ?? []}
        onDelete={requestDelete}
        onReopen={draft=>run({kind:"reopen",sideId:draft.id,expectedRevision:draft.revision})}/>
      <div ref={more.ref} className="toolbar-menu side-draft-more" onKeyDown={e => {
        if (e.key === "Escape" && !e.defaultPrevented) more.ref.current?.querySelector("button")?.focus();
      }}>
        <button type="button" className="icon-button quick-tools-trigger" aria-label="侧稿更多" title="侧稿的更多操作"
          aria-haspopup="menu" aria-expanded={more.open} onClick={() => more.setOpen(!more.open)}><Icon name="more" size={18} /></button>
        <div role={more.open ? "menu" : undefined} hidden={!more.open} className="toolbar-menu__popover side-draft-more__commands" aria-label="侧稿更多选项">
          <button type="button" role="menuitem" disabled={!side || busy} onClick={()=>{
            if (side) setHistory({key,sideId:side.id});
            more.setOpen(false);
          }}>历史</button>
          <button type="button" role="menuitemcheckbox" aria-checked={quick} onClick={() => { setQuickMode(!quick); more.setOpen(false); }}>
            专注 {quick && <Icon name="check" size={14} />}</button>
          {props.onTransferAll && <button type="button" role="menuitem" disabled={busy} title="原正文会清空，可以撤回" onClick={() => { more.setOpen(false); props.onTransferAll!(); }}>把正文全部移过来</button>}
          {side && shownSide && <SideDraftAiMenu scope={scope} side={shownSide} stored={side.body} flushOwner={() => props.flushDocument(scope.documentId)} renderMenu={more.open} />}
          <button type="button" role="menuitemcheckbox" aria-checked={hiddenShown} title="以半透明显示，位置和文字都不变"
            onClick={() => { props.onToggleHiddenShown(); more.setOpen(false); }}>在正文里显示收起的段落 {hiddenShown && <Icon name="check" size={14} />}</button>
          <button type="button" role="menuitemcheckbox" disabled={!state || busy} aria-checked={state?.separators ?? false}
            onClick={()=>{
              if (state) run({kind:"separators",enabled:!state.separators},false);
              more.setOpen(false);
            }}>
            复制时插入分隔线 {state?.separators && <Icon name="check" size={14} />}
          </button>
        </div>
      </div>
    </header>
    {tabMenu && <ContextActionMenu label="侧稿页签操作" position={tabMenu} onClose={()=>setTabMenu(null)}
      actions={[command("改名",()=>startRename(tabMenu.draft.id)),command("删除…",()=>requestDelete(tabMenu.draft,tabMenu.opener),{danger:true})]}/>}
    {deletion?.key === key && <SideDraftDeleteDialog draft={deletion.draft} passages={passagesOf(scope.documentId,manuscript(scope.documentId)).filter(passage => passage.sideId === deletion.draft.id).length} onCancel={cancelDelete} onDelete={()=>{
      setDeletion(null);
      run({kind:"delete",sideId:deletion.draft.id,expectedRevision:deletion.draft.revision},false);
    }}/>}
    {error && <div role="alert" className="side-draft-warning">{error}
      {!state && <button onClick={() => setRefresh(n=>n+1)}>重试</button>}</div>}
    {state && displacedSideWrites(scope,state).map(d => <div key={d.id} role="alert" className="side-draft-warning">
      《{d.name}》已移出打开的侧稿，本窗口的输入可以另存。
      <button disabled={busy} onClick={()=>recoverCopy(scope,d.id)}>另存为新侧稿</button>
    </div>)}
    {preview?.key === key && <section className="side-draft-restore" aria-label="恢复两份稿件预览">
      <strong>保留两份稿件</strong>
      <p>《{preview.mainTitle}》当前正文将移入新侧稿。{preview.action.expectedBody.length ? preview.action.expectedBody.slice(0,64) : "当前正文为空"}</p>
      <p>《{preview.sideTitle}》现在的内容将回到正文。{preview.sideBody.slice(0,64) || "当前侧稿为空"}</p>
      <small>初次转移前的正文可在「历史」查看。</small>
      <div><button type="button" disabled={busy} onClick={()=>run(preview.action)}>保留当前正文为新侧稿并恢复</button>
        <button type="button" onClick={()=>setPreview(null)}>取消</button></div>
    </section>}
    {saveError && side && <div className="side-draft-warning" role="alert">{saveError}
      <button onClick={()=>void flushSideDraftWrites(scope)}>重试保存</button>
      <button disabled={busy} onClick={()=>recoverCopy(scope,side.id)}>另存为新侧稿</button></div>}
    {side && raw && live && editorId ? <SingleDocumentView key={editorId} persistent
      document={{id:editorId, title:side.name, body:live.text, kind:"侧稿", tags:[], createdAt:side.createdAt,
        updatedAt:side.updatedAt, updatedLabel:"", viewState:{documentId:editorId,anchor:selectedRange?.anchor ?? 0,
          head:selectedRange?.head ?? 0, scrollTop:0, updatedAt:0}}}
      sideDraft={{id:side.id, ownerId:scope.documentId, onFocus:()=>tabBook.remember(key,side.id)}}
      saveStatus={saveError ? {state:"error",message:saveError} : undefined}
      quickMode={quick} quickTitleVisible={props.displayPreferences.quickIdeaTitleVisible}
      wordCountVisible={props.displayPreferences.wordCountVisible !== false}
      onViewStateChange={(id, patch)=>{
        if (patch.anchor !== undefined && patch.head !== undefined) setSelection({id,anchor:patch.anchor,head:patch.head});
      }}
      titleEditor={{editing:!!activeRename, saving:busy, draftValue:activeRename?.value, maxLength:160, inputLabel:"侧稿名称",
        onDraftChange:value=>setRename(current=>current && {...current,value}),
        onCancel:()=>setRename(null), onSave:saveName}}
      onEditTitle={()=>startRename(side.id)}
      onChange={(_id, body)=>{
        if (tabBook.last(key) !== side.id) tabBook.remember(key,side.id);
        // The manuscript first: once React reads both, they already agree.
        const shown = passagesOf(editorId,body);
        for (const passage of shown) if (passage.sideId) writePassage(scope.documentId,passage.id,body.slice(passage.from,passage.to));
        const stored = collapseSide(body,shown);
        if (stored !== displaySide(scope,raw).body.replace(/\r\n?/g,"\n")) editSide(scope,raw,stored);
      }}
      shortcuts={shortcuts} imageAssets={props.imageAssets} revealRequest={reveal}
      onImportImage={props.onImportImage} onFontScaleStep={props.onFontScaleStep}
      highlightMatchingSelection={props.highlightMatchingSelection} autoCompletion={props.autoCompletion} />
      : !error && (state ? <button type="button" className="side-draft-empty--create" disabled={busy} onClick={() => run({ kind: "create" })}>在旁边写一份侧稿</button>
        : <p className="side-draft-empty">正在读取侧稿…</p>)}
    </div>
    {reading && <SideDraftHistoryDialog scope={scope} sideId={history.sideId} onClose={closeHistory}
      flushOwner={() => props.flushDocument(scope.documentId)} onRestored={()=>{
        setRefresh(value=>value+1);
        // Passages the earlier version did not have are back in the manuscript, in every window.
        void broadcastVaultChange(scope.documentId,"body").catch(e => props.notice(String(e)));
      }}/>}
  </aside>;
}
