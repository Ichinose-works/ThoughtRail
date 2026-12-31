import type { InvokeArgs, InvokeOptions } from "@tauri-apps/api/core";
import { invoke as tauriInvoke } from "./ipc";
import { WINDOW_CONCEALED_EVENT, watchWindowConcealment, windowConcealed } from "./windowVisibility";

const measured = new Set([
  "open_backup_directory",
  "probe_vault_sync",
  "register_open_documents",
  "close_document_tab",
  "list_known_libraries",
  "inspect_library_path",
  "inspect_library_creation_path",
  "get_library_startup_state",
  "rename_library_in_window",
  "delete_ai_queue_history",
  "recover_interrupted_ai_jobs",
  "delete_embedding_index",
  "create_folder",
  "rename_folder",
  "delete_folder",
  "move_document",
  "set_folder_sort_mode",
  "reorder_documents",
  "reorder_folders",
  "move_library_tree_item",
  "undo_library_tree_scopes",
  "undo_folder_rename",
  "undo_document_title",
  "undo_created_folder",
  "redo_created_folder",
  "create_collection",
  "rename_collection",
  "delete_collection",
  "set_collection_sort_mode",
  "reorder_collection_documents",
  "create_aggregate_folder",
  "rename_aggregate_folder",
  "delete_aggregate_folder",
  "set_aggregate_capacity",
  "set_aggregate_sort_mode",
  "reorder_aggregate_documents",
  "move_aggregate_tree_item",
  "assign_document_to_aggregate",
  "auto_assign_document_to_aggregate",
  "remove_document_from_aggregate",
  "list_document_relations",
  "create_document_relation",
  "delete_document_relation",
  "save_folder_flow_view_state",
  "replace_documents_atomically",
  "apply_ai_title",
  "apply_manual_title",
  "update_manual_organization",
  "add_manual_tags",
  "prepare_ai_organization",
  "apply_ai_organization",
  "list_organization_revisions",
  "restore_organization_revision",
  "list_tags",
  "rename_tag",
  "add_tag_alias",
  "remove_tag_alias",
  "merge_tags",
  "list_tag_merge_revisions",
  "undo_tag_merge",
  "apply_ai_polish",
  "acknowledge_polish_candidate",
  "save_polish_candidate",
  "get_pending_polish_candidate",
  "get_latest_applied_polish_candidate",
  "reapply_polish_candidate",
  "discard_polish_candidate",
  "save_document_view_state",
  "trash_document",
  "retain_document",
  "restore_trashed_document",
  "restore_trashed_documents_checked",
  "retrash_documents_checked",
  "permanently_delete_trashed_document",
  "list_revisions",
  "restore_revision",
  "list_title_revisions",
  "restore_title_revision",
  "get_folder_creation_defaults",
  "set_folder_creation_defaults",
  "move_documents",
  "undo_document_move",
  "merge_aggregate_folders",
  "undo_aggregate_merge",
  "list_image_assets",
  "import_image_asset",
  "read_image_asset",
  "remember_copied_image",
  "copied_image_for_paste",
  "list_ai_queue",
  "enqueue_ai_jobs",
  "set_ai_queue_paused",
  "release_ai_batch",
  "claim_next_ai_job",
  "complete_ai_job",
  "fail_ai_job",
  "retry_ai_job",
  "skip_ai_job",
  "resolve_ai_job",
  "apply_ai_title_job",
  "get_file_snapshot",
  "import_text_files",
  "import_text_folder",
  "import_docx_files",
  "resolve_startup_folder",
  "save_document_checked",
  "create_document",
  "get_active_document",
  "list_documents",
  "list_folders",
  "list_collections",
  "list_trashed_documents",
  "list_folder_flow_view_states",
  "get_aggregate_snapshot",
  "initialize_vault",
  "open_library_in_window",
  "resume_bound_library_in_window",
  "run_scheduled_backup",
  "create_manual_backup",
  "get_embedding_index_status",
  "rebuild_embedding_index",
  "run_daily_embedding_maintenance",
]);

type Trace = { requestId: string; sentAtMs: number; documentId?: string };
const receipts = new WeakMap<object, Trace>();
const documentCommands = new Set(["save_document_checked", "get_active_document"]);
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i;
/** Explicit metadata allowlist only: never body, body hash, title or arbitrary args/results. */
export async function measuredInvoke<T>(...parameters: [command: string, args?: InvokeArgs, options?: InvokeOptions]): Promise<T> {
  const [command] = parameters;
  if (!measured.has(command)) return tauriInvoke<T>(...parameters);
  const start = performance.now();
  const input = (parameters[1] as { input?: { id?: unknown } } | undefined)?.input;
  const diagnostic: Trace = { requestId: crypto.randomUUID(), sentAtMs: Date.now(),
    ...(documentCommands.has(command) && typeof input?.id === "string" && uuid.test(input.id) ? { documentId: input.id } : {}) };
  let failed = false; let updatedAt: number | undefined;
  try {
    const result = await tauriInvoke<T>(command, { ...parameters[1], diagnostic }, parameters[2]);
    if (documentCommands.has(command) && result && typeof result === "object") {
      const at = (result as { updatedAt?: unknown }).updatedAt;
      if (typeof at === "number" && Number.isSafeInteger(at)) updatedAt = at;
      receipts.set(result, diagnostic);
    }
    return result;
  } catch (error) { failed = true; throw error; }
  finally {
    const elapsedMs = Math.round(performance.now() - start);
    if (failed || elapsedMs >= 100 || documentCommands.has(command)) {
      // Fast document receipts enter bounded context, never independent success event files.
      void tauriInvoke("record_frontend_timing", { input: { operation: command, elapsedMs, failed, trace: diagnostic, updatedAt } }).catch(() => undefined);
    }
  }
}
export function carryDiagnosticReceipt<T extends object>(source: object, target: T): T {
  const trace = receipts.get(source); if (trace) receipts.set(target, trace); return target;
}
export function recordDocumentSync(document: { updatedAt?: number }, observation: "sync_applied" | "sync_preserved_dirty" | "sync_conflict"): void {
  const trace = receipts.get(document);
  if (!trace || !Number.isSafeInteger(document.updatedAt)) return; // No fabricated parent request for snapshots we did not observe.
  void tauriInvoke("record_frontend_timing", { input: { operation: "document.sync", elapsedMs: 0, failed: false, trace, updatedAt: document.updatedAt, observation } }).catch(() => undefined);
}

export interface DiagnosticEvent { id: string; sessionId: string; appVersion: string; build: string; firstMs: number; lastMs: number; count: number; kind: string; grade?: string; peakMs?: number; problemCount?: number; note?: string | null; operation: string; libraryKey: string; windowKey: string; omittedSamples: number }
/** Counts shared by the list and the report; nothing in them identifies a library, window or document. */
export interface IncidentFacts { grade: "problem" | "marker" | "light"; stallMs?: number | null; slowestMs?: number | null; slowRequests: number; failures: number; crashes: number; markers: number; windows: number; openWindows?: number | null; notes: string[]; operations: string[] }
export interface DiagnosticIncident extends IncidentFacts { id: string; sessionId: string; appVersion: string; build: string; firstMs: number; lastMs: number; eventIds: string[]; libraries: number }
export interface DiagnosticDistribution { fromMs: number | null; stallBoundsMs: number[]; requestBoundsMs: number[]; stalls: number[]; requests: number[] }
export interface DiagnosticIndex {
  currentSession: { appVersion: string; sessionId: string; build: string; appIdentifier: string };
  directory: string; updatedAtMs: number; events: DiagnosticEvent[];
  incidents?: DiagnosticIncident[]; lightIncidents?: DiagnosticIncident[]; distribution?: DiagnosticDistribution;
  detailedUntilMs?: number | null; thresholds?: { stallMs: number; requestMs: number; incidentGapMs: number; reportContextMs: number; markerWindowMs: number };
  health: Record<string, number>; measurement: Record<string, string | number>;
}
export interface DiagnosticReport {
  format: "thoughtrail-diagnostic-report"; schema: number; generatedAtMs: number;
  environment: Record<string, unknown>;
  selection: { mode: "incidents" | "range"; fromMs?: number | null; toMs?: number | null; incidents: number; omittedIncidents: number };
  incidents: Array<IncidentFacts & { number: number; firstMs: number; lastMs: number; durationMs: number; appVersion: string; build: string; contextMs: number; events: unknown[]; records: unknown[]; omittedRecords: number }>;
}
export function readDiagnostics(): Promise<DiagnosticIndex> { return tauriInvoke("diagnostics_index"); }
export function readDiagnosticEvent(eventId: string): Promise<unknown> { return tauriInvoke("diagnostics_event", { eventId }); }
export function openDiagnosticsDirectory(): Promise<void> { return tauriInvoke("open_diagnostics_directory"); }
/** Takes the moment first; the reporter's sentence follows with annotateDiagnosticMoment. */
export function markDiagnosticMoment(): Promise<string> { return tauriInvoke("mark_diagnostic_moment"); }
export function annotateDiagnosticMoment(eventId: string, note: string): Promise<void> { return tauriInvoke("annotate_diagnostic_moment", { eventId, note }); }
/** Returns when detailed recording ends, or null once it is off. */
export function setDiagnosticDetailMode(enabled: boolean): Promise<number | null> { return tauriInvoke("set_diagnostic_detail_mode", { enabled }); }
let librarySize: number | null = null;
/** The bound library's size, reported only as a coarse tier. */
export function setDiagnosticLibrarySize(documents: number | null): void { librarySize = documents; }
export function prepareDiagnosticReport(input: { incidentIds?: string[]; fromMs?: number; toMs?: number }): Promise<DiagnosticReport> {
  return tauriInvoke("prepare_diagnostic_report", { input, documentCount: librarySize });
}
export function localDate(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
/** Saves exactly the previewed text; null when the author cancels the dialog. */
export function saveDiagnosticReport(contents: string): Promise<string | null> {
  return tauriInvoke("save_diagnostic_report", { contents, localDate: localDate() });
}

/** A file name with line and column: the last URL segment only, never a message or a full address. */
export function scriptLocation(source: string | undefined, line?: number, column?: number): string {
  const file = (source ?? "").split(/[?#]/)[0].split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  if (!file) return "unknown";
  return [file, line, column].filter(part => part !== undefined && part !== 0).join(":");
}
function rejectionLocation(reason: unknown): string {
  const stack = reason instanceof Error ? reason.stack ?? "" : "";
  for (const line of stack.split("\n").slice(1)) {
    const frame = /([^\s()]+):(\d+):(\d+)\)?\s*$/.exec(line.trim());
    if (frame) return scriptLocation(frame[1], Number(frame[2]), Number(frame[3]));
  }
  return "unknown";
}
const FRONTEND_ERROR_LIMIT = 10;
/** Uncaught script errors and rejections: category and code location only. */
export function startErrorCapture(): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => undefined;
  let sent = 0;
  const report = (category: "script_error" | "unhandled_rejection", location: string) => {
    if (sent >= FRONTEND_ERROR_LIMIT) return;
    sent++;
    void tauriInvoke("record_frontend_error", { input: { category, location } }).catch(() => undefined);
  };
  const onError = (event: ErrorEvent) => report("script_error", scriptLocation(event.filename, event.lineno, event.colno));
  const onRejection = (event: PromiseRejectionEvent) => report("unhandled_rejection", rejectionLocation(event.reason));
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => { window.removeEventListener("error", onError); window.removeEventListener("unhandledrejection", onRejection); };
}

/** Timer gaps are observations, never a deduction from database duration. */
export function startResponsivenessProbe(): () => void {
  if (!("__TAURI_INTERNALS__" in window)) return () => undefined;
  // WebView2 reports a minimized window as visible; only a window the author can see stalls for them.
  void watchWindowConcealment();
  let previous = performance.now(); let wasVisible = !windowConcealed();
  let visibleTicks = 0; let maximumGap = 0;
  const timer = window.setInterval(() => {
    const current = performance.now(); const elapsedMs = Math.max(0, Math.round(current - previous - 1000));
    const visible = !windowConcealed();
    if (visible && elapsedMs >= 250) {
      // Hidden/resumed samples cannot prove a freeze. Very long gaps may include suspension;
      // the native probe tells a frozen page from a sleeping process.
      const observation = !wasVisible ? "not_sampled_resume" : elapsedMs < 15000 ? "visible_gap" : "visible_long_gap";
      void tauriInvoke("record_frontend_timing", { input: { operation: "ui.heartbeat", elapsedMs: Math.min(elapsedMs, 3600000), failed: false, observation, trace: { requestId: crypto.randomUUID() } } }).catch(() => undefined);
    }
    if (visible && wasVisible && elapsedMs < 15000) {
      visibleTicks++; maximumGap = Math.max(maximumGap, elapsedMs);
      if (visibleTicks >= 60) {
        void tauriInvoke("record_frontend_timing", { input: { operation: "ui.heartbeat", elapsedMs: maximumGap, failed: false, observation: "visible_60_ticks" } }).catch(() => undefined);
        visibleTicks = 0; maximumGap = 0;
      }
    } else { visibleTicks = 0; maximumGap = 0; }
    previous = current; wasVisible = visible;
  }, 1000);
  const changed = () => { wasVisible = false; };
  document.addEventListener("visibilitychange", changed);
  document.addEventListener(WINDOW_CONCEALED_EVENT, changed);
  return () => { clearInterval(timer); document.removeEventListener("visibilitychange", changed); document.removeEventListener(WINDOW_CONCEALED_EVENT, changed); };
}
