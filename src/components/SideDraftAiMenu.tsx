import { createContext, useContext, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useAiModelMenus } from "../hooks/useAiModelMenus";
import type { useAiJobQueue } from "../hooks/useAiJobQueue";
import type { useLocalAi } from "../hooks/useLocalAi";
import { TaskModelButton } from "./AiModelPicker";
import type { AiJob, AiProvider } from "../types";
import { buildAiJobTasks, titleCandidateFromAiJob } from "../utils/aiQueue";
import { bodyHash } from "../utils/aiToolbarQueue";
import { storedOffsetFromEditor } from "../utils/library";
import { sideEditorId, visibleDraftEditor } from "../utils/sideDraftEditorSession";
import { flushSideDraftWrite, listSideDrafts, savedSideRevision, sideScopeKey, type SideDraft, type SideScope } from "../services/sideDrafts";
import { signalSettingChange } from "../services/settingsSync";
import { broadcastVaultChange } from "../services/windowing";
import { Icon } from "./Icon";

type SideKind = "title" | "polish";
type Queue = ReturnType<typeof useAiJobQueue>;
interface Target { id: string; libraryId: string; name: string; revision: number }
export function sideAiTarget(job: AiJob): Target | null {
  const value = job.options?.sideDraft;
  if (!value || typeof value !== "object" || !("id" in value) || !("revision" in value) ||
      !("libraryId" in value) || !("name" in value)) return null;
  const {id,revision,libraryId,name} = value;
  return typeof id === "string" && typeof libraryId === "string" && typeof name === "string" &&
    typeof revision === "number" ? {id,libraryId,name,revision} : null;
}

export const SideAiContext = createContext<{
  ai: ReturnType<typeof useLocalAi>;
  queue: Queue;
  openQueue: (jobId?: string) => void;
  review: (job: AiJob) => void;
  flushDocument: (id: string) => Promise<boolean>;
  refreshDocument: (id: string) => Promise<unknown>;
  manage: (provider: AiProvider) => void;
  report: (message: string) => void;
} | null>(null);

interface MenuProps {
  scope: SideScope;
  /** The side draft as it reads, with the text of the passages it shows. */
  side: SideDraft;
  /** Its body as it is stored. */
  stored: string;
  flushOwner: () => Promise<boolean>;
}
export function SideDraftAiMenu({ renderMenu, ...props }: MenuProps & { renderMenu: boolean }) {
  const context = useContext(SideAiContext);
  return context && <Menu {...props} visible={renderMenu} context={context}/>;
}

function Menu({scope,side,stored,flushOwner,visible,context}: MenuProps & {
  visible: boolean; context: NonNullable<React.ContextType<typeof SideAiContext>>
}) {
  const {ai,queue,openQueue,review,manage,report} = context;
  const scopeKey = sideScopeKey(scope) + "." + side.id;
  const models = useAiModelMenus(ai, {toolbar:scopeKey, manual:null, import:null, settings:null}, manage);
  const [open,setOpen] = useState(false);
  const submitting = useRef(false);
  useEffect(() => { setOpen(false); }, [scopeKey,visible]);

  async function request(kind: SideKind) {
    if (submitting.current) return;
    submitting.current = true;
    try {
      const view = visibleDraftEditor(sideEditorId(side.id));
      if (view?.composing) throw new Error("请先完成输入法组字");
      const range = view?.state.selection.main;
      const selectionStart = range && !range.empty ? storedOffsetFromEditor(side.body,range.from) : 0;
      const selectionEnd = range && !range.empty ? storedOffsetFromEditor(side.body,range.to) : side.body.length;
      if (view && view.state.doc.toString() !== side.body.replace(/\r\n?/g,"\n")) throw new Error("侧稿正在更新，请重新选择");
      const {jobs} = await queue.refresh();
      const previous = jobs.find(job => job.documentId===scope.documentId && job.kind===kind &&
        sideAiTarget(job)?.id===side.id && ["queued","running","awaiting_review"].includes(job.status));
      if (previous) {
        if (previous.status==="awaiting_review") review(previous);
        else openQueue(previous.id);
        return;
      }
      const selection = models.menu("toolbar").getSelection(kind);
      const chooser = document.querySelector<HTMLElement>(`.side-draft-more__commands [data-model-kind="${kind}"]`);
      if (!selection.model.trim() && chooser) { models.menu("toolbar").open(kind,chooser); return; }
      const configurationError = ai.taskConfigurationError(kind,selection);
      if (configurationError) { report(configurationError); manage(selection.provider); return; }
      if (!(await flushSideDraftWrite(scope,side.id))) throw new Error("请先处理侧稿的保存提示");
      if (!(await flushOwner())) throw new Error("请先处理正文的保存提示");
      const revision = savedSideRevision(scope,side.id,side.revision);
      const latest = (await listSideDrafts(scope)).drafts.find(d => d.id===side.id);
      if (!latest || latest.revision!==revision || latest.body!==stored || latest.name!==side.name) {
        throw new Error("侧稿已经变化，请按当前内容重新发起任务");
      }
      const [task] = buildAiJobTasks({title:kind==="title", polish:kind==="polish", organization:false, executionMode:"continuous"},
        ai.settings, {[kind]:selection});
      task.options.sideDraft = {id:side.id,name:side.name,revision,libraryId:scope.libraryId};
      if (kind==="polish") task.options.selection = {selectionStart,selectionEnd,bodyHash:await bodyHash(side.body)};
      const receipt = await queue.enqueue([scope.documentId],[task],"manual","continuous");
      if (receipt.createdJobCount) models.toolbar.consume([kind]);
      const latestJobs = await queue.refresh();
      openQueue(latestJobs.jobs.find(job=>job.batchId===receipt.batchId)?.id);
    } catch (e) { report(String(e)); }
    finally { submitting.current = false; }
  }
  useEffect(() => {
    function shortcut(event: Event) {
      const detail = (event as CustomEvent<{scope:SideScope;side:SideDraft;kind:SideKind}>).detail;
      if (detail.scope.libraryId===scope.libraryId && detail.scope.documentId===scope.documentId && detail.side.id===side.id)
        void request(detail.kind);
    }
    window.addEventListener("thoughtrail:side-ai-shortcut",shortcut);
    return () => window.removeEventListener("thoughtrail:side-ai-shortcut",shortcut);
  });
  return visible && <>
    <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={open} onClick={()=>setOpen(value=>!value)}>AI<Icon name="chevronRight" size={14} /></button>
    {open && <div role="menu" aria-label="侧稿 AI" className="ai-task-menu__tasks" onKeyDown={event=>{
      if (event.key==="Escape") {event.stopPropagation(); setOpen(false); }
    }}>
      {(["title","polish"] as const).map(kind => <div key={kind} className="ai-task-menu-row">
        <button type="button" role="menuitem" disabled={!side.body.trim()} onClick={()=>void request(kind)}>{kind==="title"?"拟题":"润色"}</button>
        <TaskModelButton kind={kind} menu={models.menu("toolbar")} menuItem/>
      </div>)}
      <button type="button" role="menuitem" onClick={()=>openQueue()}>AI 处理队列</button>
      {models.picker}
    </div>}
  </>;
}

export function SideAiReview({job,close}: {job:AiJob;close:()=>void}) {
  const context = useContext(SideAiContext)!;
  const target = sideAiTarget(job)!;
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [currentRevision,setCurrentRevision] = useState<number | null>(null);
  const scope = {libraryId:target.libraryId,documentId:job.documentId};
  const key = sideScopeKey(scope);
  useEffect(() => {
    let active = true;
    const refresh = () => void listSideDrafts(scope).then(state => {
      if (active) setCurrentRevision(state.drafts.find(d=>d.id===target.id)?.revision ?? -1);
    }).catch(e => { if (active) setError(String(e)); });
    const storage = (event: StorageEvent) => { if (event.key===key) refresh(); };
    refresh();
    window.addEventListener("storage",storage);
    return () => { active=false; window.removeEventListener("storage",storage); };
  },[key,target.id]);
  useEffect(() => {
    const escape = (event:KeyboardEvent) => { if (!busy && event.key==="Escape") {event.preventDefault();close();} };
    window.addEventListener("keydown",escape);
    return ()=>window.removeEventListener("keydown",escape);
  },[busy,close]);
  async function finish(apply:boolean) {
    setBusy(true);
    try {
      if (apply) {
        if (!(await flushSideDraftWrite(scope,target.id))) throw new Error("请先处理侧稿的保存提示");
        if (!(await context.flushDocument(job.documentId))) throw new Error("请先处理正文的保存提示");
        await invoke("apply_side_ai_job",{libraryId:scope.libraryId,jobId:job.id});
        signalSettingChange(key);
        window.dispatchEvent(new CustomEvent("thoughtrail:side-ai-applied",{detail:scope}));
        window.dispatchEvent(new Event("thoughtrail:paragraph-references-changed"));
        await context.queue.refresh();
        await broadcastVaultChange(null,"aiQueue");
        if (job.kind==="polish") {
          // A passage may be back in the manuscript; a window does not hear its own notice.
          await context.refreshDocument(job.documentId);
          await broadcastVaultChange(job.documentId,"body");
        }
      } else { await context.queue.resolve(job.id,"rejected"); }
      close();
    } catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  const candidate = titleCandidateFromAiJob(job);
  const proposed = job.result?.proposal as {revisedText?:string;summary?:string} | undefined;
  const result = job.kind==="title"?candidate?.title:proposed?.revisedText;
  const pending = job.status==="awaiting_review";
  const changed = currentRevision!==null && currentRevision!==target.revision;
  return <div className="dialog-backdrop" onMouseDown={event=>{if (!busy && event.target===event.currentTarget) close();}}>
    <section className="vault-dialog" role="dialog" aria-modal="true" aria-label="侧稿 AI 结果">
      <header className="vault-dialog__header"><div><small>侧稿 · {job.model}</small><h2>{job.documentTitle}</h2></div>
        <button type="button" className="dialog-close" aria-label="关闭侧稿 AI 结果" disabled={busy} onClick={close}><Icon name="close" size={18} /></button></header>
      <div className="vault-dialog__body title-suggestion-body" style={{whiteSpace:"pre-wrap"}}>
        <h3>{job.kind==="title"?"原稿名":"原文"}</h3><p>{job.kind==="title"?target.name:String(job.result?.originalText??"")}</p>
        <h3>{job.kind==="title"?"建议稿名":"润色结果"}</h3><p>{result}</p>
        {pending && changed && <p role="status">这份侧稿已变动或移走。请先放弃这份结果，再打开要处理的侧稿重新生成。</p>}
        {error && <p role="alert">{error}</p>}
      </div>
      {pending && <footer className="vault-dialog__footer">
        <button type="button" disabled={busy} onClick={()=>void finish(false)}>放弃结果</button>
        <button type="button" disabled={busy || currentRevision===null || changed || !result} onClick={()=>void finish(true)}>应用到《{target.name}》</button>
      </footer>}
    </section>
  </div>;
}
