//! Bounded diagnostics, independent of the business database.
mod connection;
mod crash;
mod environment;
mod journal;
pub(crate) use connection::{open_file, open_tracked, DatabaseConnection};

use journal::{Journal, Metadata, Record};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cell::RefCell,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicU32, AtomicU64, Ordering},
        mpsc, Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};
const SLOW_MS: u128 = 50;
static LOGGER: OnceLock<Logger> = OnceLock::new();
/// Windows open at the last probe, recorded with each problem.
static OPEN_WINDOWS: AtomicU32 = AtomicU32::new(0);
pub(super) fn open_windows() -> u32 {
    OPEN_WINDOWS.load(Ordering::Relaxed)
}
/// The native probe's latest tick, and when it last woke from a suspension of the process.
static NATIVE_TICK_MS: AtomicU64 = AtomicU64::new(0);
static RESUMED_AT_MS: AtomicU64 = AtomicU64::new(0);
/// A long visible timer gap is a real stall only when the native probe kept running
/// through it; a probe that is late or has just woken means the whole process was suspended.
fn suspended_during(gap_start_ms: u64, now_ms: u64, tick_ms: u64, resumed_at_ms: u64) -> bool {
    tick_ms == 0 || now_ms.saturating_sub(tick_ms) > 4000 || resumed_at_ms >= gap_start_ms
}
struct Logger {
    sender: mpsc::SyncSender<Record>,
    journal: Arc<Mutex<Journal>>,
    dropped: Arc<AtomicU64>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Context {
    request_id: String,
    parent_id: Option<String>,
    span_id: String,
    library_key: String,
    window_key: String,
    operation: String,
    role: String,
    connection_id: Option<String>,
    #[serde(default)]
    caller: Option<String>,
    #[serde(default)]
    database_key: Option<String>,
    #[serde(default)]
    database_role: Option<String>,
    #[serde(default)]
    document_key: Option<String>,
}
thread_local! {static CONTEXT:RefCell<Context>=RefCell::new(Context::default());}
struct Scope(Context);
impl Scope {
    fn enter(context: Context) -> Self {
        Self(CONTEXT.with(|v| v.replace(context)))
    }
}
impl Drop for Scope {
    fn drop(&mut self) {
        CONTEXT.with(|v| v.replace(self.0.clone()));
    }
}
fn id() -> String {
    uuid::Uuid::now_v7().to_string()
}
pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn opaque(value: &str) -> String {
    format!("{:x}", Sha256::digest(value.as_bytes()))[..16].to_string()
}
/// Codes that already name their cause pass through unchanged.
const KNOWN_ERRORS: [&str; 10] = [
    "sqlite_protocol",
    "sqlite_busy",
    "timeout",
    "conflict",
    "access",
    "disk_io",
    "operation_failed",
    "panic",
    "script_error",
    "webview_process_failed",
];
fn error_code(error: &str) -> &'static str {
    if let Some(known) = KNOWN_ERRORS.iter().find(|code| **code == error) {
        return known;
    }
    let e = error.to_ascii_lowercase();
    if e.contains("locking protocol") {
        "sqlite_protocol"
    } else if e.contains("locked") || e.contains("busy") {
        "sqlite_busy"
    } else if e.contains("timeout") || error.contains("超时") {
        "timeout"
    } else if e.contains("conflict") || error.contains("冲突") {
        "conflict"
    } else if e.contains("access") || error.contains("权限") {
        "access"
    } else if e.contains("disk") || error.contains("磁盘") {
        "disk_io"
    } else {
        "operation_failed"
    }
}
fn record(
    stage: &str,
    phase: &str,
    elapsed: Duration,
    error: Option<&str>,
    sqlite: Option<(i32, i32)>,
    kind: &str,
) {
    record_with_facts(stage, phase, elapsed, error, sqlite, kind, None);
}
fn record_with_facts(
    stage: &str,
    phase: &str,
    elapsed: Duration,
    error: Option<&str>,
    sqlite: Option<(i32, i32)>,
    kind: &str,
    facts: Option<serde_json::Value>,
) {
    let Some(logger) = LOGGER.get() else {
        return;
    };
    let mut context = CONTEXT.with(|v| v.borrow().clone());
    if context.request_id.is_empty() {
        context.request_id = id();
        context.operation = stage.into();
        context.role = "unscoped".into();
    }
    let row = Record {
        at_ms: now(),
        context,
        thread_key: format!("{:?}", std::thread::current().id()),
        stage: stage.into(),
        phase: phase.into(),
        elapsed_ms: elapsed.as_millis() as u64,
        error: error.map(error_code).map(str::to_owned),
        sqlite_primary: sqlite.map(|v| v.0),
        sqlite_extended: sqlite.map(|v| v.1),
        kind: kind.into(),
        facts,
    };
    if logger.sender.try_send(row).is_err() {
        logger.dropped.fetch_add(1, Ordering::Relaxed);
    }
}
fn outcome(stage: &str, phase: &str, elapsed: Duration, error: Option<&str>) {
    record(
        stage,
        phase,
        elapsed,
        error,
        None,
        if error.is_some() {
            "failure"
        } else if elapsed.as_millis() >= SLOW_MS {
            "slow"
        } else {
            "context"
        },
    );
}
pub(crate) fn measure<T>(
    stage: &'static str,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let mut context = CONTEXT.with(|v| v.borrow().clone());
    if context.request_id.is_empty() {
        context.request_id = id();
        context.operation = stage.into();
        context.role = "unscoped".into();
    }
    context.parent_id = Some(context.span_id.clone()).filter(|s| !s.is_empty());
    context.span_id = id();
    let _scope = Scope::enter(context);
    record(stage, "begin", Duration::ZERO, None, None, "context");
    let start = Instant::now();
    let result = action();
    outcome(
        stage,
        "execute",
        start.elapsed(),
        result.as_ref().err().map(String::as_str),
    );
    result
}
pub(crate) fn sql<T>(
    stage: &'static str,
    action: impl FnOnce() -> rusqlite::Result<T>,
) -> rusqlite::Result<T> {
    let mut ctx = CONTEXT.with(|v| v.borrow().clone());
    if ctx.request_id.is_empty() {
        ctx.request_id = id();
        ctx.operation = stage.into();
        ctx.role = "unscoped".into();
    }
    ctx.parent_id = Some(ctx.span_id.clone()).filter(|s| !s.is_empty());
    ctx.span_id = id();
    let _scope = Scope::enter(ctx);
    record(stage, "begin", Duration::ZERO, None, None, "context");
    let start = Instant::now();
    let result = action();
    if let Err(error) = &result {
        sqlite_error(stage, error);
    }
    outcome(
        stage,
        "execute",
        start.elapsed(),
        result.as_ref().err().map(|e| e.to_string()).as_deref(),
    );
    result
}

// Re-enter thread-local context for each poll, never hold it across an await.
// This keeps unrelated async jobs on the same runtime thread correctly separated.
async fn poll_scoped<T>(
    ctx: Context,
    operation: &'static str,
    future: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let start = Instant::now();
    let mut future = std::pin::pin!(future);
    {
        let _scope = Scope::enter(ctx.clone());
        record(operation, "begin", Duration::ZERO, None, None, "context");
    }
    let result = std::future::poll_fn(|task| {
        let _scope = Scope::enter(ctx.clone());
        future.as_mut().poll(task)
    })
    .await;
    let _scope = Scope::enter(ctx);
    outcome(
        operation,
        "complete",
        start.elapsed(),
        result.as_ref().err().map(String::as_str),
    );
    result
}
pub(crate) async fn asynchronous<T>(
    path: &Path,
    operation: &'static str,
    future: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let mut ctx = CONTEXT.with(|v| v.borrow().clone());
    if ctx.request_id.is_empty() {
        ctx.request_id = id();
        ctx.span_id = ctx.request_id.clone();
        ctx.operation = operation.into();
    }
    ctx.library_key = opaque(&path.to_string_lossy());
    ctx.role = "async_worker".into();
    poll_scoped(ctx, operation, future).await
}
pub(crate) async fn async_request<T>(
    window: &WebviewWindow,
    path: &Path,
    operation: &'static str,
    trace: Option<RequestTrace>,
    future: impl std::future::Future<Output = Result<T, String>>,
) -> Result<T, String> {
    let sent = trace.as_ref().and_then(|t| t.sent_at_ms);
    let mut ctx = context(window, Some(path), operation, trace);
    remember_request(&ctx);
    ctx.role = "async_worker".into();
    {
        let _scope = Scope::enter(ctx.clone());
        if let Some(sent) = sent.filter(|t| *t <= now() && now() - *t < 3_600_000) {
            outcome(
                operation,
                "dispatch_observed",
                Duration::from_millis(now() - sent),
                None,
            );
        }
    }
    poll_scoped(ctx, operation, future).await
}
pub(crate) fn sqlite_error(stage: &'static str, error: &rusqlite::Error) {
    let codes = match error {
        rusqlite::Error::SqliteFailure(code, _) => {
            Some((code.extended_code & 255, code.extended_code))
        }
        _ => None,
    };
    record(
        stage,
        "sqlite_error",
        Duration::ZERO,
        Some(&error.to_string()),
        codes,
        "failure",
    );
}
/// UUID only; never a title, body digest or business parameter.
pub(crate) fn document(document_id: &str) {
    if let Ok(uuid) = uuid::Uuid::parse_str(document_id) {
        CONTEXT.with(|v| {
            let mut current = v.borrow_mut();
            if !current.request_id.is_empty() {
                current.document_key = Some(opaque(&uuid.to_string()));
            }
        });
    }
}
pub(crate) fn document_result(stage: &str, phase: &str, updated_at: i64) {
    record_with_facts(
        stage,
        phase,
        Duration::ZERO,
        None,
        None,
        "context",
        Some(serde_json::json!({"updatedAt":updated_at})),
    );
}
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestTrace {
    request_id: String,
    parent_id: Option<String>,
    sent_at_ms: Option<u64>,
    #[serde(default)]
    document_id: Option<String>,
}
fn context(
    window: &WebviewWindow,
    path: Option<&Path>,
    operation: &str,
    trace: Option<RequestTrace>,
) -> Context {
    let trace = trace.unwrap_or_default();
    let request_id = uuid::Uuid::parse_str(&trace.request_id)
        .map(|v| v.to_string())
        .unwrap_or_else(|_| id());
    Context {
        span_id: request_id.clone(),
        request_id,
        parent_id: trace.parent_id.filter(|v| uuid::Uuid::parse_str(v).is_ok()),
        library_key: path
            .map(|p| opaque(&p.to_string_lossy()))
            .unwrap_or_default(),
        window_key: opaque(window.label()),
        operation: operation.into(),
        role: "command_dispatch".into(),
        connection_id: None,
        caller: None,
        document_key: trace
            .document_id
            .and_then(|v| uuid::Uuid::parse_str(&v).ok())
            .map(|v| opaque(&v.to_string())),
        ..Default::default()
    }
}
// Short-lived association cache keeps delayed frontend receipts bound to the original
// library even if that window rebinds. Expired/missing association is marked unknown.
static REQUEST_CONTEXTS: OnceLock<Mutex<std::collections::VecDeque<(u64, Context)>>> =
    OnceLock::new();
fn remember_request(ctx: &Context) {
    if let Ok(mut entries) = REQUEST_CONTEXTS.get_or_init(Default::default).lock() {
        entries.push_back((now(), ctx.clone()));
        while entries.len() > 512
            || entries
                .front()
                .is_some_and(|(at, _)| now().saturating_sub(*at) > 120000)
        {
            entries.pop_front();
        }
    }
}
fn receipt_context(request: &str, window: &str) -> Option<Context> {
    REQUEST_CONTEXTS
        .get()?
        .lock()
        .ok()?
        .iter()
        .rev()
        .find(|(at, c)| {
            c.request_id == request && c.window_key == window && now().saturating_sub(*at) <= 120000
        })
        .map(|(_, c)| c.clone())
}
async fn execute<T: Send + 'static>(
    window: WebviewWindow,
    path: Option<PathBuf>,
    operation: &'static str,
    trace: Option<RequestTrace>,
    action: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let received = now();
    let sent = trace.as_ref().and_then(|t| t.sent_at_ms);
    let mut ctx = context(&window, path.as_deref(), operation, trace);
    remember_request(&ctx);
    {
        let _scope = Scope::enter(ctx.clone());
        if let Some(sent) = sent.filter(|s| *s <= received && received - *s < 3_600_000) {
            outcome(
                operation,
                "dispatch_observed",
                Duration::from_millis(received - sent),
                None,
            );
        }
        record(operation, "received", Duration::ZERO, None, None, "context");
    }
    let queued = Instant::now();
    ctx.role = "blocking_worker".into();
    tauri::async_runtime::spawn_blocking(move || {
        let _scope = Scope::enter(ctx);
        outcome(operation, "queue", queued.elapsed(), None);
        let start = Instant::now();
        let result = action();
        if result.as_ref().err().is_some_and(|e| {
            e.contains("数据库")
                || matches!(error_code(e), "sqlite_protocol" | "sqlite_busy" | "disk_io")
        }) {
            if let Some(path) = path.as_deref() {
                crate::storage::invalidate_vault_readiness(path);
            }
        }
        outcome(
            operation,
            "complete",
            start.elapsed(),
            result.as_ref().err().map(String::as_str),
        );
        result
    })
    .await
    .map_err(|_| "后台操作异常结束；未报告保存成功".to_string())?
}
pub(crate) async fn blocking_request<T: Send + 'static>(
    window: WebviewWindow,
    operation: &'static str,
    trace: Option<RequestTrace>,
    action: impl FnOnce(PathBuf) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let path = {
        let _scope = Scope::enter(context(&window, None, operation, trace.clone()));
        measure("request.bind_library", || {
            crate::storage::bound_vault_path(&window)
        })?
    };
    let bound = path.clone();
    execute(window, Some(path), operation, trace, move || action(bound)).await
}
pub(crate) async fn blocking<T: Send + 'static>(
    window: WebviewWindow,
    operation: &'static str,
    action: impl FnOnce(PathBuf) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    blocking_request(window, operation, None, action).await
}
pub(crate) async fn unbound_request<T: Send + 'static>(
    window: WebviewWindow,
    operation: &'static str,
    trace: Option<RequestTrace>,
    action: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    execute(window, None, operation, trace, action).await
}
pub(crate) async fn unbound<T: Send + 'static>(
    window: WebviewWindow,
    operation: &'static str,
    action: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    unbound_request(window, operation, None, action).await
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendTiming {
    operation: String,
    elapsed_ms: u64,
    failed: bool,
    #[serde(default)]
    trace: Option<RequestTrace>,
    #[serde(default)]
    observation: Option<String>,
    #[serde(default)]
    updated_at: Option<i64>,
}
#[tauri::command]
pub async fn record_frontend_timing(window: WebviewWindow, input: FrontendTiming) {
    if !allowed(&input.operation) || input.elapsed_ms > 3_600_000 {
        return;
    }
    let path = crate::storage::bound_vault_path(&window).ok();
    let mut ctx = context(&window, path.as_deref(), &input.operation, input.trace);
    if input.operation != "ui.heartbeat" {
        if let Some(original) = receipt_context(&ctx.request_id, &ctx.window_key) {
            ctx.library_key = original.library_key;
            ctx.document_key = original.document_key;
        } else {
            ctx.library_key.clear();
        }
    }
    ctx.role = "frontend_report".into();
    let _scope = Scope::enter(ctx);
    if input.operation == "document.sync" {
        if let Some(phase) = input.observation.as_deref().filter(|p| {
            matches!(
                *p,
                "sync_applied" | "sync_preserved_dirty" | "sync_conflict"
            )
        }) {
            if let Some(at) = input.updated_at {
                document_result("document.sync", phase, at);
            }
        }
        return;
    }
    if !input.failed
        && matches!(
            input.operation.as_str(),
            "save_document_checked" | "get_active_document"
        )
    {
        if let Some(at) = input.updated_at {
            document_result(&input.operation, "receipt_revision", at);
        }
    }
    if input.operation == "ui.heartbeat" {
        if input.observation.as_deref() == Some("visible_60_ticks") {
            record(
                "ui.heartbeat",
                "visible_60_ticks",
                Duration::from_millis(input.elapsed_ms),
                None,
                None,
                "context",
            );
            return;
        }
        let (phase, kind) = match input.observation.as_deref() {
            Some("visible_gap") => ("responsiveness", "responsiveness"),
            Some("visible_long_gap") => {
                let at = now();
                let start = at.saturating_sub(input.elapsed_ms.saturating_add(1000));
                let suspended = suspended_during(
                    start,
                    at,
                    NATIVE_TICK_MS.load(Ordering::Relaxed),
                    RESUMED_AT_MS.load(Ordering::Relaxed),
                );
                ("visible_long_gap", if suspended { "unsampled" } else { "responsiveness" })
            }
            _ => ("unsampled", "unsampled"),
        };
        record(
            "ui.heartbeat",
            phase,
            Duration::from_millis(input.elapsed_ms),
            None,
            None,
            kind,
        );
    } else {
        outcome(
            &input.operation,
            "ipc_total",
            Duration::from_millis(input.elapsed_ms),
            input.failed.then_some("request failed"),
        );
    }
}
fn allowed(op: &str) -> bool {
    matches!(
        op,
        "ui.heartbeat"
            | "probe_vault_sync"
            | "open_backup_directory"
            | "rebuild_embedding_index"
            | "run_daily_embedding_maintenance"
            | "create_folder"
            | "rename_folder"
            | "delete_folder"
            | "move_document"
            | "set_folder_sort_mode"
            | "reorder_documents"
            | "reorder_folders"
            | "move_library_tree_item"
            | "undo_library_tree_scopes"
            | "undo_folder_rename"
            | "undo_document_title"
            | "undo_created_folder"
            | "redo_created_folder"
            | "create_collection"
            | "rename_collection"
            | "delete_collection"
            | "set_collection_sort_mode"
            | "reorder_collection_documents"
            | "create_aggregate_folder"
            | "rename_aggregate_folder"
            | "delete_aggregate_folder"
            | "set_aggregate_capacity"
            | "set_aggregate_sort_mode"
            | "reorder_aggregate_documents"
            | "move_aggregate_tree_item"
            | "assign_document_to_aggregate"
            | "auto_assign_document_to_aggregate"
            | "remove_document_from_aggregate"
            | "list_document_relations"
            | "create_document_relation"
            | "delete_document_relation"
            | "save_folder_flow_view_state"
            | "replace_documents_atomically"
            | "apply_ai_title"
            | "apply_manual_title"
            | "update_manual_organization"
            | "add_manual_tags"
            | "prepare_ai_organization"
            | "apply_ai_organization"
            | "list_organization_revisions"
            | "restore_organization_revision"
            | "list_tags"
            | "rename_tag"
            | "add_tag_alias"
            | "remove_tag_alias"
            | "merge_tags"
            | "list_tag_merge_revisions"
            | "undo_tag_merge"
            | "apply_ai_polish"
            | "acknowledge_polish_candidate"
            | "save_polish_candidate"
            | "get_pending_polish_candidate"
            | "get_latest_applied_polish_candidate"
            | "reapply_polish_candidate"
            | "discard_polish_candidate"
            | "save_document_view_state"
            | "trash_document"
            | "retain_document"
            | "restore_trashed_document"
            | "restore_trashed_documents_checked"
            | "retrash_documents_checked"
            | "permanently_delete_trashed_document"
            | "list_revisions"
            | "restore_revision"
            | "list_title_revisions"
            | "restore_title_revision"
            | "get_folder_creation_defaults"
            | "set_folder_creation_defaults"
            | "move_documents"
            | "undo_document_move"
            | "merge_aggregate_folders"
            | "undo_aggregate_merge"
            | "list_image_assets"
            | "import_image_asset"
            | "read_image_asset"
            | "remember_copied_image"
            | "copied_image_for_paste"
            | "list_ai_queue"
            | "enqueue_ai_jobs"
            | "set_ai_queue_paused"
            | "release_ai_batch"
            | "claim_next_ai_job"
            | "complete_ai_job"
            | "fail_ai_job"
            | "retry_ai_job"
            | "skip_ai_job"
            | "resolve_ai_job"
            | "apply_ai_title_job"
            | "get_file_snapshot"
            | "import_text_files"
            | "import_text_folder"
            | "import_docx_files"
            | "resolve_startup_folder"
            | "list_known_libraries"
            | "inspect_library_path"
            | "inspect_library_creation_path"
            | "get_library_startup_state"
            | "rename_library_in_window"
            | "delete_ai_queue_history"
            | "recover_interrupted_ai_jobs"
            | "delete_embedding_index"
            | "register_open_documents"
            | "close_document_tab"
            | "document.sync"
            | "save_document_checked"
            | "create_document"
            | "get_active_document"
            | "list_documents"
            | "list_folders"
            | "list_collections"
            | "list_trashed_documents"
            | "list_folder_flow_view_states"
            | "get_aggregate_snapshot"
            | "initialize_vault"
            | "open_library_in_window"
            | "resume_bound_library_in_window"
            | "run_scheduled_backup"
            | "create_manual_backup"
            | "get_embedding_index_status"
    )
}
pub(crate) fn library(path: &Path) {
    CONTEXT.with(|v| v.borrow_mut().library_key = opaque(&path.to_string_lossy()));
}
/// Background work for one library, recorded under its own maintenance request.
pub(crate) fn maintenance_at<T>(
    path: &Path,
    operation: &'static str,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let request_id = id();
    let _scope = Scope::enter(Context {
        span_id: request_id.clone(),
        request_id,
        library_key: opaque(&path.to_string_lossy()),
        operation: operation.into(),
        role: "maintenance".into(),
        ..Default::default()
    });
    measure(operation, action)
}
pub(crate) fn failure_at(path: &Path, operation: &'static str, error: &str) {
    let mut ctx = CONTEXT.with(|v| v.borrow().clone());
    if ctx.request_id.is_empty() {
        ctx.request_id = id();
        ctx.operation = operation.into();
        ctx.role = "maintenance".into();
    }
    ctx.library_key = opaque(&path.to_string_lossy());
    let _scope = Scope::enter(ctx);
    outcome(operation, "failure", Duration::ZERO, Some(error));
}
pub fn initialize_for_app(app: &tauri::AppHandle) {
    let Ok(root) = app.path().app_log_dir() else {
        return;
    };
    let metadata = Metadata::new(app.config().identifier.clone());
    crash::install(root.join("diagnostics"), metadata.clone());
    LOGGER.get_or_init(|| {
        // Loading retained evidence can involve tens of MiB. Keep it off the
        // window/setup thread, just like all subsequent diagnostic file writes.
        let journal = Arc::new(Mutex::new(Journal::empty(
            root.join("diagnostics"),
            metadata,
        )));
        let (sender, receiver) = mpsc::sync_channel(2048);
        let dropped = Arc::new(AtomicU64::new(0));
        let (files, drops) = (journal.clone(), dropped.clone());
        let _ = std::thread::Builder::new()
            .name("thoughtrail-diagnostics".into())
            .spawn(move || {
                if let Ok(mut file) = files.lock() {
                    file.load();
                }
                loop {
                    let deadline = Instant::now() + Duration::from_millis(500);
                    let mut rows = Vec::with_capacity(256);
                    loop {
                        let remaining = deadline.saturating_duration_since(Instant::now());
                        if remaining.is_zero() {
                            break;
                        }
                        match receiver.recv_timeout(remaining) {
                            Ok(row) => rows.push(row),
                            Err(mpsc::RecvTimeoutError::Disconnected) => return,
                            Err(_) => break,
                        }
                        if rows.len() >= 256 {
                            break;
                        }
                    }
                    if let Ok(mut file) = files.lock() {
                        file.ingest(rows, drops.swap(0, Ordering::Relaxed));
                    }
                }
            });
        Logger {
            sender,
            journal,
            dropped,
        }
    });
    start_native_probe(app.clone());
}
fn start_native_probe(app: tauri::AppHandle) {
    let _ = std::thread::Builder::new()
        .name("thoughtrail-ui-probe".into())
        .spawn(move || {
            let pending = Arc::new(AtomicU64::new(0));
            let mut last = now();
            let mut probe = Context::default();
            let mut reported = false;
            loop {
                std::thread::sleep(Duration::from_secs(2));
                OPEN_WINDOWS.store(app.webview_windows().len() as u32, Ordering::Relaxed);
                let current = now();
                let paused = current.saturating_sub(last) > 6000;
                last = current;
                if paused {
                    RESUMED_AT_MS.store(current, Ordering::Relaxed);
                }
                NATIVE_TICK_MS.store(current, Ordering::Relaxed);
                if paused {
                    pending.store(0, Ordering::Relaxed);
                    let _scope = Scope::enter(Context {
                        request_id: id(),
                        operation: "ui.native_loop".into(),
                        role: "watchdog".into(),
                        ..Default::default()
                    });
                    record(
                        "ui.native_loop",
                        "scheduler_gap",
                        Duration::ZERO,
                        None,
                        None,
                        "unsampled",
                    );
                }
                let since = pending.load(Ordering::Relaxed);
                if since != 0 {
                    if !reported && current.saturating_sub(since) >= 4000 {
                        let _scope = Scope::enter(probe.clone());
                        record(
                            "ui.native_loop",
                            "dispatch_pending_lower_bound",
                            Duration::from_millis(current - since),
                            None,
                            None,
                            "responsiveness",
                        );
                        reported = true;
                    }
                    continue;
                }
                reported = false;
                probe = Context {
                    request_id: id(),
                    operation: "ui.native_loop".into(),
                    role: "watchdog".into(),
                    ..Default::default()
                };
                pending.store(current, Ordering::Relaxed);
                let ack = pending.clone();
                let mut ctx = probe.clone();
                ctx.role = "main_thread".into();
                if app
                    .run_on_main_thread(move || {
                        if ack
                            .compare_exchange(current, 0, Ordering::Relaxed, Ordering::Relaxed)
                            .is_ok()
                        {
                            let delay = now().saturating_sub(current);
                            let _scope = Scope::enter(ctx);
                            record(
                                "ui.native_loop",
                                "probe_ack",
                                Duration::from_millis(delay),
                                None,
                                None,
                                if delay >= 250 {
                                    "responsiveness"
                                } else {
                                    "context"
                                },
                            );
                        }
                    })
                    .is_err()
                {
                    break;
                }
            }
        });
}

#[tauri::command]
pub async fn diagnostics_index() -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let journal = LOGGER
            .get()
            .ok_or("诊断尚未初始化")?
            .journal
            .lock()
            .map_err(|_| "诊断索引不可用")?;
        Ok(journal.index())
    })
    .await
    .map_err(|_| "读取诊断失败".to_string())?
}
#[tauri::command]
pub async fn diagnostics_event(event_id: String) -> Result<serde_json::Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let journal = LOGGER
            .get()
            .ok_or("诊断尚未初始化")?
            .journal
            .lock()
            .map_err(|_| "诊断不可用")?;
        journal
            .read_event(&event_id)
            .map_err(|_| "事件已淘汰或不可读".into())
    })
    .await
    .map_err(|_| "读取事件失败".to_string())?
}
#[tauri::command]
pub async fn open_diagnostics_directory() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(|| {
        let root = LOGGER
            .get()
            .ok_or("诊断尚未初始化")?
            .journal
            .lock()
            .map_err(|_| "诊断不可用")?
            .root
            .clone();
        crate::file_snapshot::open_default(&root)
    })
    .await
    .map_err(|_| "打开日志目录失败".to_string())?
}
fn with_journal<T>(action: impl FnOnce(&mut Journal) -> Result<T, String>) -> Result<T, String> {
    let logger = LOGGER.get().ok_or("诊断尚未初始化")?;
    let mut journal = logger.journal.lock().map_err(|_| "诊断不可用")?;
    action(&mut journal)
}
/// "Something just went wrong": the moment is taken before anything else waits.
#[tauri::command]
pub async fn mark_diagnostic_moment(window: WebviewWindow) -> Result<String, String> {
    let at = now();
    let library_key = crate::storage::bound_vault_path(&window)
        .map(|p| opaque(&p.to_string_lossy()))
        .unwrap_or_default();
    let window_key = opaque(window.label());
    tauri::async_runtime::spawn_blocking(move || {
        with_journal(|journal| Ok(journal.mark(at, window_key, library_key, open_windows())))
    })
    .await
    .map_err(|_| "记下问题失败".to_string())?
}
#[tauri::command]
pub async fn annotate_diagnostic_moment(event_id: String, note: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_journal(|journal| {
            journal
                .annotate(&event_id, &note)
                .map_err(|_| "这条标记已不在记录中".to_string())
        })
    })
    .await
    .map_err(|_| "保存说明失败".to_string())?
}
#[tauri::command]
pub async fn set_diagnostic_detail_mode(enabled: bool) -> Result<Option<u64>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        with_journal(|journal| {
            journal
                .set_detailed(enabled)
                .map_err(|e| format!("无法切换详细记录：{e}"))
        })
    })
    .await
    .map_err(|_| "切换详细记录失败".to_string())?
}
#[tauri::command]
pub async fn prepare_diagnostic_report(
    window: WebviewWindow,
    input: journal::ReportInput,
    document_count: Option<u64>,
) -> Result<serde_json::Value, String> {
    let environment = environment::summary(&window, document_count);
    tauri::async_runtime::spawn_blocking(move || {
        with_journal(|journal| journal.report(&input, environment))
    })
    .await
    .map_err(|_| "生成诊断报告失败".to_string())?
}
/// Saves exactly the report the author previewed.
#[tauri::command]
pub async fn save_diagnostic_report(
    window: WebviewWindow,
    contents: String,
    local_date: Option<String>,
) -> Result<Option<String>, String> {
    if contents.len() > 16 * 1024 * 1024 {
        return Err("报告过大".into());
    }
    serde_json::from_str::<serde_json::Value>(&contents)
        .ok()
        .filter(|v| v["format"] == "thoughtrail-diagnostic-report")
        .ok_or("报告内容无效")?;
    let date = local_date
        .filter(|d| d.len() == 10 && d.chars().all(|c| c.is_ascii_digit() || c == '-'))
        .unwrap_or_else(|| "report".into());
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(crate::language::pick("保存诊断详情", "Save diagnostic details"))
            .set_file_name(format!("ThoughtRail-{}-{date}.json", crate::language::pick("诊断", "diagnostics")))
            .add_filter("JSON", &["json"])
            .save_file()
        else {
            return Ok(None);
        };
        std::fs::write(&path, contents).map_err(|e| format!("保存失败：{e}"))?;
        Ok(Some(path.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|_| "保存诊断详情未完成".to_string())?
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrontendError {
    category: String,
    location: String,
}
/// Script errors per session; a broken page could otherwise report forever.
static FRONTEND_ERRORS: AtomicU32 = AtomicU32::new(0);
const FRONTEND_ERROR_LIMIT: u32 = 20;
/// A file name with line and column, never a message or a full URL.
fn script_location(location: &str) -> String {
    let kept: String = location
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ':'))
        .take(80)
        .collect();
    if kept.is_empty() {
        "unknown".into()
    } else {
        kept
    }
}
#[tauri::command]
pub fn record_frontend_error(window: WebviewWindow, input: FrontendError) {
    if !matches!(
        input.category.as_str(),
        "script_error" | "unhandled_rejection"
    ) || FRONTEND_ERRORS.fetch_add(1, Ordering::Relaxed) >= FRONTEND_ERROR_LIMIT
    {
        return;
    }
    let path = crate::storage::bound_vault_path(&window).ok();
    let mut ctx = context(&window, path.as_deref(), "ui.script_error", None);
    ctx.role = "frontend_report".into();
    let _scope = Scope::enter(ctx);
    record_with_facts(
        "ui.script_error",
        "complete",
        Duration::ZERO,
        Some("script_error"),
        None,
        "failure",
        Some(
            serde_json::json!({"category":input.category,"location":script_location(&input.location)}),
        ),
    );
}

/// Native callbacks have no IPC envelope. Preserve their own named request scope.
pub(crate) fn webview_failure(label: &str, facts: serde_json::Value) {
    let request_id = id();
    let _scope = Scope::enter(Context {
        span_id: request_id.clone(),
        request_id,
        window_key: opaque(label),
        operation: "webview.process_failed".into(),
        role: "native_webview_event".into(),
        ..Context::default()
    });
    // Failure facts are fixed native codes, never page text or process arguments.
    record_with_facts(
        "webview.process_failed",
        "complete",
        Duration::ZERO,
        Some("webview_process_failed"),
        None,
        "failure",
        Some(facts),
    );
}

pub(crate) fn window_event<T>(
    label: &str,
    operation: &'static str,
    action: impl FnOnce() -> Result<T, String>,
) -> Result<T, String> {
    let request_id = id();
    let _scope = Scope::enter(Context {
        span_id: request_id.clone(),
        request_id,
        window_key: opaque(label),
        operation: operation.into(),
        role: "blocking_window_event".into(),
        ..Context::default()
    });
    measure(operation, action)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn async_context_is_restored_between_interleaved_polls() {
        async fn job(name: &str) {
            let ctx = Context {
                request_id: name.into(),
                operation: "test".into(),
                ..Default::default()
            };
            poll_scoped(ctx, "test", async {
                assert_eq!(CONTEXT.with(|v| v.borrow().request_id.clone()), name);
                tokio::task::yield_now().await;
                assert_eq!(CONTEXT.with(|v| v.borrow().request_id.clone()), name);
                Ok(())
            })
            .await
            .unwrap();
        }
        tokio::join!(job("first"), job("second"));
        assert!(CONTEXT.with(|v| v.borrow().request_id.is_empty()));
    }
    #[test]
    fn long_visible_gap_is_a_stall_only_while_the_native_probe_kept_running() {
        let (start, at) = (100_000, 120_000);
        // The probe ticked a second ago and never woke from a suspension: the page froze.
        assert!(!suspended_during(start, at, 119_000, 0));
        assert!(!suspended_during(start, at, 119_000, 90_000));
        // It woke inside the gap, has not ticked since, or never started: the process slept.
        assert!(suspended_during(start, at, 119_000, 118_000));
        assert!(suspended_during(start, at, 101_000, 0));
        assert!(suspended_during(start, at, 0, 0));
    }
}

#[cfg(test)]
mod evidence_tests;

#[cfg(test)]
mod receipt_tests {
    use super::*;
    #[test]
    fn receipt_uses_frozen_library_and_rejects_other_window_or_missing_context() {
        let _outer = Scope::enter(Context::default());
        document("00000000-0000-4000-8000-000000000123");
        assert!(CONTEXT.with(|v| v.borrow().document_key.is_none()));
        let request = id();
        let ctx = Context {
            request_id: request.clone(),
            library_key: "old-binding".into(),
            window_key: "window-a".into(),
            ..Default::default()
        };
        remember_request(&ctx);
        assert_eq!(
            receipt_context(&request, "window-a").unwrap().library_key,
            "old-binding"
        );
        assert!(receipt_context(&request, "window-b").is_none());
        assert!(receipt_context("unknown", "window-a").is_none());
    }
}
