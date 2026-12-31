//! Durable, app-identifier scoped window journal. Group exit and interruption keep
//! live records for automatic recovery. Individually closed and parked workspaces
//! move to separately restorable collections under their stable window IDs.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use uuid::Uuid;

pub(crate) mod workspaces;

const MAX_BYTES: u64 = 64 * 1024 * 1024;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowRecord {
    id: String,
    library_id: String,
    library_path: String,
    payload: Value,
}
#[derive(Clone, Default, Deserialize, Serialize)]
struct Journal {
    version: u8,
    windows: BTreeMap<String, WindowRecord>,
    #[serde(default)]
    organizer: workspaces::Organizer,
    /// Focus order of each recorded window, larger meaning used more recently.
    /// Startup stacks the restored windows in this order, the most recent on top (M37).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    focus: BTreeMap<String, u64>,
}
/// How a restored window asked to be shown once its saved bounds were applied.
#[derive(Clone, Copy, Default)]
struct PresentAs {
    show: bool,
    maximized: bool,
    fullscreen: bool,
}
/// Startup windows wait hidden until all of them are ready, then appear lowest
/// first so the last used ends on top, as when the app was closed.
#[derive(Default)]
struct Presentation {
    order: Vec<String>,
    ready: HashMap<String, PresentAs>,
    done: bool,
    deadline_scheduled: bool,
}
impl Presentation {
    fn take_if_complete(&mut self) -> Option<Vec<(String, PresentAs)>> {
        if self.done || !self.order.iter().all(|label| self.ready.contains_key(label)) {
            return None;
        }
        self.take_ready()
    }
    fn take_ready(&mut self) -> Option<Vec<(String, PresentAs)>> {
        if self.done {
            return None;
        }
        self.done = true;
        Some(
            self.order
                .iter()
                .filter_map(|label| self.ready.get(label).map(|how| (label.clone(), *how)))
                .collect(),
        )
    }
}
#[derive(Default)]
struct GroupClose {
    id: String,
    labels: HashSet<String>,
    ready: HashSet<String>,
    committed: bool,
}
#[derive(Default)]
struct Inner {
    journal: Journal,
    path: PathBuf,
    bindings: HashMap<String, String>,
    seeds: HashMap<String, WindowRecord>,
    restored: bool,
    successful_single: HashSet<String>,
    close_requests: HashMap<String, Instant>,
    group: Option<GroupClose>,
    organizer: workspaces::Runtime,
    /// Focus order of windows not yet bound to a record, by label.
    pending_focus: HashMap<String, u64>,
    focus_write_scheduled: bool,
    presentation: Option<Presentation>,
}
#[derive(Default)]
pub(crate) struct WindowSessions(Mutex<Inner>);
type DraftClaims = HashMap<(String, PathBuf), HashSet<String>>;
static RECOVERABLE_DRAFTS: OnceLock<Mutex<DraftClaims>> = OnceLock::new();
/// Focus order numbers are taken when focus changes, before the journal lock, so
/// a note that waits for the lock keeps its place; the clock plays no part.
static FOCUS_ORDER: AtomicU64 = AtomicU64::new(1);
fn next_focus_order(count: u64) -> u64 {
    FOCUS_ORDER.fetch_add(count, Ordering::Relaxed)
}

fn read_journal(path: &Path) -> Result<Journal, String> {
    if !path.exists() {
        return Ok(Journal {
            version: 1,
            ..Default::default()
        });
    }
    if path.metadata().map_err(|e| e.to_string())?.len() > MAX_BYTES {
        return Err("窗口恢复记录过大，原件已保留".into());
    }
    let mut journal: Journal = serde_json::from_slice(&std::fs::read(path).map_err(|e| e.to_string())?)
        .map_err(|e| format!("窗口恢复记录损坏，原件已保留：{e}"))?;
    // Focus times only order the windows still recorded; closed ones drop out.
    let windows = &journal.windows;
    journal.focus.retain(|id, _| windows.contains_key(id));
    if journal.version != 1 || journal.windows.len() > 256 {
        return Err("窗口恢复记录版本或数量无效，原件已保留".into());
    }
    for (id, record) in journal.windows.iter().chain(journal.organizer.parked.iter()) {
        if id != &record.id {
            return Err("窗口恢复记录身份无效，原件已保留".into());
        }
        validate_record(record)?;
    }
    workspaces::validate_organizer(&journal.organizer)?;
    Ok(journal)
}
fn validate_record(record: &WindowRecord) -> Result<(), String> {
    if Uuid::parse_str(&record.id).is_err()
        || Uuid::parse_str(&record.library_id).is_err()
        || !Path::new(&record.library_path).is_absolute()
    {
        return Err("窗口恢复记录身份无效，原件已保留".into());
    }
    validate_payload(&record.payload)
}
fn write_journal(inner: &Inner) -> Result<(), String> {
    if inner.journal.windows.len() > 256 {
        return Err("打开窗口数量已达到恢复记录上限".into());
    }
    let bytes = serde_json::to_vec(&inner.journal).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("窗口恢复记录已达到容量上限".into());
    }
    let parent = inner.path.parent().ok_or("窗口恢复目录无效")?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(|e| e.to_string())?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    temp.persist(&inner.path).map_err(|e| e.to_string())?;
    Ok(())
}
fn validate_payload(payload: &Value) -> Result<(), String> {
    if payload.get("version").and_then(Value::as_u64) != Some(1)
        || !payload.is_object()
        || serde_json::to_vec(payload)
            .map_err(|e| e.to_string())?
            .len()
            > 16 * 1024 * 1024
    {
        return Err("窗口恢复内容无效或过大".into());
    }
    Ok(())
}
pub(crate) fn initialize(app: &AppHandle) -> Result<(), String> {
    let path = app
        .path()
        .app_local_data_dir()
        .map_err(|e| e.to_string())?
        .join("window-session-v1.json");
    let journal = read_journal(&path)?;
    if let Some(last) = journal.focus.values().max() {
        FOCUS_ORDER.fetch_max(last.saturating_add(1), Ordering::Relaxed);
    }
    workspaces::load_parked_guards(&journal.organizer);
    let mut claims = DraftClaims::new();
    for record in journal.windows.values().chain(journal.organizer.parked.values()) {
        let Some(ids) = record.payload.get("temporaryIds").and_then(Value::as_array) else {
            continue;
        };
        let root = PathBuf::from(&record.library_path);
        if let Ok(canonical) = root.canonicalize() {
            claims
                .entry((record.library_id.clone(), canonical))
                .or_default()
                .extend(
                    ids.iter()
                        .filter_map(Value::as_str)
                        .filter(|id| Uuid::parse_str(id).is_ok())
                        .map(str::to_owned),
                );
        }
    }
    *RECOVERABLE_DRAFTS
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "无法读取临时文档恢复登记")? = claims;
    let state = app.state::<WindowSessions>();
    let mut inner = state.0.lock().map_err(|_| "无法初始化窗口恢复")?;
    inner.path = path;
    inner.journal = journal;
    Ok(())
}
pub(crate) fn adopt_drafts(
    connection: &rusqlite::Connection,
    root: &Path,
    library_id: &str,
    session: &str,
) -> Result<(), String> {
    let Some(claims) = RECOVERABLE_DRAFTS.get() else {
        return Ok(());
    };
    let canonical = root.canonicalize().map_err(|e| e.to_string())?;
    let claims = claims.lock().map_err(|_| "无法读取临时文档恢复登记")?;
    if let Some(ids) = claims.get(&(library_id.to_string(), canonical)) {
        for id in ids {
            connection.execute("UPDATE documents SET draft_session=?2 WHERE id=?1 AND draft_closed=0 AND blank_draft_recyclable=1 AND status!='trashed'",
                rusqlite::params![id,session]).map_err(|e|e.to_string())?;
        }
    }
    Ok(())
}

/// Wait for the WebView compositor to present its current content before Windows freezes the
/// window's thumbnail on minimize. The short-lived preview stream stays in process memory.
#[tauri::command]
pub(crate) async fn wait_for_restored_window_frame(window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        use webview2_com::{
            CapturePreviewCompletedHandler,
            Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
        };
        use windows::Win32::UI::Shell::SHCreateMemStream;
        let (finished, frame) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |webview| {
                let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
                    return;
                };
                let Some(stream) = (unsafe { SHCreateMemStream(None) }) else {
                    return;
                };
                let callback = CapturePreviewCompletedHandler::create(Box::new(move |result| {
                    let _ = finished.send(result.is_ok());
                    Ok(())
                }));
                let _ = unsafe {
                    core.CapturePreview(
                        COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                        &stream,
                        &callback,
                    )
                };
            })
            .map_err(|error| error.to_string())?;
        let preview = tokio::time::timeout(Duration::from_secs(3), frame).await;
        tauri::async_runtime::spawn_blocking(|| unsafe {
            windows_sys::Win32::Graphics::Dwm::DwmFlush()
        })
        .await
        .map_err(|error| error.to_string())?;
        if !matches!(preview, Ok(Ok(true))) {
            return Err("窗口预览未在时限内就绪".into());
        }
    }
    Ok(())
}

/// Sends a window restored as minimized to the taskbar once it has painted. A plain
/// minimize makes Windows activate another window and raise it above the one used last,
/// so a window that is not the active one goes without activating anything.
#[tauri::command]
pub(crate) async fn minimize_restored_window(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        let handle = window.hwnd().map_err(|error| error.to_string())?.0 as usize;
        let (done, minimized) = tokio::sync::oneshot::channel();
        app.run_on_main_thread(move || {
            minimize_without_activation(handle);
            let _ = done.send(());
        })
        .map_err(|error| error.to_string())?;
        let _ = minimized.await;
    }
    #[cfg(not(windows))]
    let _ = app;
    // Already minimized, this only brings the window's own state in step.
    window.minimize().map_err(|error| error.to_string())
}

/// On the thread that owns the windows. The active window is left to the plain
/// minimize, which hands focus on as usual.
#[cfg(windows)]
fn minimize_without_activation(handle: usize) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetActiveWindow;
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, ShowWindow, SW_SHOWMINNOACTIVE};
    let active = unsafe { GetActiveWindow() } as usize;
    let foreground = unsafe { GetForegroundWindow() } as usize;
    if active != handle && foreground != handle {
        unsafe { ShowWindow(handle as _, SW_SHOWMINNOACTIVE) };
    }
}

/// Called before startup selection. Seeds are retained for StrictMode/retry.
#[tauri::command]
pub(crate) async fn restore_window_session(
    app: AppHandle,
    window: WebviewWindow,
    renderer_id: Option<String>,
) -> Result<Option<WindowRecord>, String> {
    let state = app.state::<WindowSessions>();
    let mut children = Vec::new();
    {
        let mut inner = state.0.lock().map_err(|_| "无法读取窗口恢复")?;
        if let Some(token) = renderer_id {
            Uuid::parse_str(&token).map_err(|_| "窗口会话身份无效")?;
            inner.organizer.renderer.insert(window.label().to_owned(), token);
        }
        if inner.path.as_os_str().is_empty() {
            return Err("窗口恢复日志未初始化，已停止覆盖原有记录".into());
        }
        if window.label() == "main" && !inner.restored {
            inner.restored = true;
            let request = crate::library_catalog::parse_startup_request(std::env::args())?;
            let explicit = request.path.is_some()
                || request.library_id.is_some()
                || request.options != Default::default();
            let records: Vec<_> = inner.journal.windows.values().cloned().collect();
            if records.is_empty() && !explicit {
                if let Some(blank) = workspaces::landing_window(&inner.journal.organizer) {
                    inner.bindings.insert("main".into(), blank.id.clone());
                    inner.seeds.insert("main".into(), blank);
                    inner.organizer.explicit_restore.insert("main".into());
                }
            }
            let mut stack = Vec::new();
            for (index, record) in records.into_iter().enumerate() {
                let label = if index == 0 && !explicit {
                    "main".to_string()
                } else {
                    format!("workspace-{}", record.id)
                };
                stack.push((stacking_key(&inner.journal.focus, &record, index), label.clone()));
                inner.bindings.insert(label.clone(), record.id.clone());
                inner.seeds.insert(label.clone(), record.clone());
                if label != "main" {
                    children.push((label, record));
                }
            }
            stack.sort();
            let mut order: Vec<String> = stack.into_iter().map(|(_, label)| label).collect();
            // A window opened by this launch's own request stays on top.
            if explicit {
                order.push("main".into());
            }
            if order.len() > 1 {
                inner.presentation = Some(Presentation {
                    order,
                    ..Default::default()
                });
            }
        }
    }
    // Async command: WebView2 window construction must not block Tauri's event loop.
    for (label, record) in children {
        let child = WebviewWindowBuilder::new(
            &app,
            &label,
            WebviewUrl::App("index.html?window=workspace".into()),
        )
        .title(crate::language::pick("ThoughtRail — 恢复窗口", "ThoughtRail — Restoring window"))
        .inner_size(1400.0, 900.0)
        .min_inner_size(960.0, 640.0)
        .visible(false)
        .disable_drag_drop_handler()
        .build();
        match child {
            Ok(child) => {
                crate::webview_health::install(&child);
                let _ = crate::app_icon::apply_to_window(&child);
                // Frontend restores the normal bounds before showing/maximizing.
            }
            Err(error) => {
                eprintln!("窗口 {} 未能恢复，记录保留：{error}", record.id);
                let mut inner = state.0.lock().map_err(|_| "无法更新窗口恢复")?;
                inner.bindings.remove(&label);
                inner.seeds.remove(&label);
                if let Some(presentation) = inner.presentation.as_mut() {
                    presentation.order.retain(|other| other != &label);
                }
            }
        }
    }
    if window.label() == "main" {
        schedule_presentation_deadline(&app);
    }
    let (mut record, explicit_restore) = {
        let inner = state.0.lock().map_err(|_| "无法读取窗口恢复")?;
        (inner.seeds.get(window.label()).cloned(), inner.organizer.explicit_restore.contains(window.label()))
    };
    if let Some(record) = &mut record {
        if explicit_restore {
            record.payload["workspaceRestore"] = Value::Bool(true);
        }
        if Path::new(&record.library_path).join("vault.sqlite3").is_file() {
            workspaces::scrub_private(record)?;
        }
    }
    Ok(record)
}

/// Lowest first: windows that come back minimized, then by when each last had
/// focus, older records first when the journal has no focus time for them.
fn stacking_key(focus: &BTreeMap<String, u64>, record: &WindowRecord, index: usize) -> (bool, u64, usize) {
    let minimized = record
        .payload
        .pointer("/presentation/minimized")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    (!minimized, focus.get(&record.id).copied().unwrap_or(0), index)
}

/// A window that never becomes ready (it failed to load) must not keep the
/// others hidden: after the deadline the ready ones appear in order and any
/// later window shows itself.
const PRESENTATION_DEADLINE: Duration = Duration::from_secs(6);

fn schedule_presentation_deadline(app: &AppHandle) {
    {
        let state = app.state::<WindowSessions>();
        let Ok(mut inner) = state.0.lock() else { return };
        match inner.presentation.as_mut() {
            Some(presentation) if !presentation.done && !presentation.deadline_scheduled => {
                presentation.deadline_scheduled = true;
            }
            _ => return,
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(PRESENTATION_DEADLINE).await;
        let batch = app
            .state::<WindowSessions>()
            .0
            .lock()
            .ok()
            .and_then(|mut inner| inner.presentation.as_mut().and_then(Presentation::take_ready));
        if let Some(batch) = batch {
            present(&app, batch);
        }
    });
}

/// Shows the batch lowest first, then pins the exact stacking: a window that was
/// already visible (the first window, or one maximized early) moves to its place.
fn present(app: &AppHandle, batch: Vec<(String, PresentAs)>) {
    let windows: Vec<(WebviewWindow, PresentAs)> = batch
        .into_iter()
        .filter_map(|(label, how)| app.get_webview_window(&label).map(|window| (window, how)))
        .collect();
    for (window, how) in &windows {
        if !how.show {
            continue;
        }
        if how.fullscreen {
            let _ = window.set_fullscreen(true);
        }
        if how.maximized {
            let _ = window.maximize();
        }
        let _ = window.show();
    }
    let labels: Vec<String> = windows.iter().map(|(window, _)| window.label().to_owned()).collect();
    let app = app.clone();
    #[cfg(windows)]
    {
        let handles: Vec<usize> = windows
            .iter()
            .filter_map(|(window, _)| window.hwnd().ok().map(|handle| handle.0 as usize))
            .collect();
        // Queued after the show requests above, on the thread that owns the windows,
        // so the focus each show caused is already noted.
        let main = app.clone();
        let _ = main.run_on_main_thread(move || {
            restack(&handles);
            settle_focus_order(app, labels);
        });
    }
    #[cfg(not(windows))]
    settle_focus_order(app, labels);
}

/// Showing activated the windows one after another; what the next startup should
/// repeat is the stacking they were restored to, so that is noted last.
fn settle_focus_order(app: AppHandle, labels: Vec<String>) {
    let first = next_focus_order(labels.len() as u64);
    tauri::async_runtime::spawn_blocking(move || {
        let schedule = app
            .state::<WindowSessions>()
            .0
            .lock()
            .map(|mut inner| {
                let mut schedule = false;
                for (offset, label) in labels.iter().enumerate() {
                    schedule |= note_focus(&mut inner, label, first + offset as u64);
                }
                schedule
            })
            .unwrap_or(false);
        if schedule {
            schedule_focus_write(&app);
        }
    });
}

/// Keeps the larger order number, so a note that arrives late never moves a
/// window above one focused after it. True when a journal write is now due.
fn note_focus(inner: &mut Inner, label: &str, order: u64) -> bool {
    // Closing all windows activates each next one as the previous goes away;
    // the order they had when the exit began is what the next startup repeats.
    if inner.group.is_some() {
        return false;
    }
    let slot = match inner.bindings.get(label).cloned() {
        Some(id) => inner.journal.focus.entry(id).or_default(),
        None => inner.pending_focus.entry(label.to_owned()).or_default(),
    };
    *slot = (*slot).max(order);
    !std::mem::replace(&mut inner.focus_write_scheduled, true)
}

/// `handles` run from bottom to top. Each window goes directly below the next
/// one without activation; the top one takes focus when another of these windows
/// holds it, never from another program.
#[cfg(windows)]
fn restack(handles: &[usize]) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetForegroundWindow, SetForegroundWindow, SetWindowPos, SWP_NOACTIVATE, SWP_NOMOVE,
        SWP_NOOWNERZORDER, SWP_NOSIZE,
    };
    for pair in handles.windows(2).rev() {
        unsafe {
            SetWindowPos(
                pair[0] as _,
                pair[1] as _,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
        }
    }
    if let Some(&top) = handles.last() {
        let foreground = unsafe { GetForegroundWindow() } as usize;
        if foreground != top && handles.contains(&foreground) {
            unsafe { SetForegroundWindow(top as _) };
        }
    }
}

/// Called once a window has applied its saved bounds. True: the window waits
/// hidden and is shown with the other restored windows in their saved order.
/// False: it is not part of a startup restore, or already visible, and shows
/// itself now.
#[tauri::command]
pub(crate) async fn present_restored_window(
    app: AppHandle,
    window: WebviewWindow,
    maximized: bool,
    fullscreen: bool,
) -> Result<bool, String> {
    let visible = window.is_visible().unwrap_or(true);
    let batch = {
        let state = app.state::<WindowSessions>();
        let mut inner = state.0.lock().map_err(|_| "无法安排窗口显示")?;
        let Some(presentation) = inner
            .presentation
            .as_mut()
            .filter(|presentation| !presentation.done && presentation.order.iter().any(|label| label == window.label()))
        else {
            return Ok(false);
        };
        presentation.ready.insert(
            window.label().to_owned(),
            PresentAs { show: !visible, maximized, fullscreen },
        );
        presentation.take_if_complete()
    };
    if let Some(batch) = batch {
        present(&app, batch);
    }
    Ok(!visible)
}

/// Remembers focus for the next startup's stacking. The journal is written a
/// little later, together with any focus changes that follow.
pub(crate) fn focused(app: &AppHandle, label: &str) {
    let order = next_focus_order(1);
    // Never wait on the native event loop: a session save may hold the lock.
    let schedule = match app.state::<WindowSessions>().0.try_lock() {
        Ok(mut inner) => note_focus(&mut inner, label, order),
        Err(std::sync::TryLockError::WouldBlock) => {
            let app = app.clone();
            let label = label.to_owned();
            tauri::async_runtime::spawn_blocking(move || {
                let schedule = app
                    .state::<WindowSessions>()
                    .0
                    .lock()
                    .map(|mut inner| note_focus(&mut inner, &label, order))
                    .unwrap_or(false);
                if schedule {
                    schedule_focus_write(&app);
                }
            });
            false
        }
        Err(std::sync::TryLockError::Poisoned(_)) => false,
    };
    if schedule {
        schedule_focus_write(app);
    }
}

fn schedule_focus_write(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(2)).await;
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let state = app.state::<WindowSessions>();
            let Ok(mut inner) = state.0.lock() else { return };
            inner.focus_write_scheduled = false;
            if !inner.path.as_os_str().is_empty() {
                if let Err(error) = write_journal(&inner) {
                    eprintln!("窗口焦点顺序未能写入恢复记录：{error}");
                }
            }
        })
        .await;
    });
}

#[tauri::command]
pub(crate) async fn recover_window_bodies(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<HashMap<String, String>, String> {
    let record = app
        .state::<WindowSessions>()
        .0
        .lock()
        .map_err(|_| "无法读取恢复内容")?
        .seeds
        .get(window.label())
        .cloned();
    let Some(record) = record else {
        return Ok(HashMap::new());
    };
    let context = window
        .state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    if context.library_id != record.library_id {
        return Ok(HashMap::new());
    }
    let root = window
        .state::<crate::library_registry::LibraryRegistry>()
        .library_root_for_window(window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::storage::recovery_bodies::recover(
            &root,
            &record.id,
            record.payload.get("bodies").unwrap_or(&Value::Null),
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) fn startup_request(
    app: &AppHandle,
    label: &str,
) -> Option<crate::library_catalog::LibraryStartupRequest> {
    app.state::<WindowSessions>()
        .0
        .lock()
        .ok()?
        .seeds
        .get(label)
        .map(|record| crate::library_catalog::LibraryStartupRequest {
            library_id: Some(record.library_id.clone()),
            path: Some(record.library_path.clone()),
            options: Default::default(),
        })
}

#[tauri::command]
pub(crate) async fn save_window_session(
    window: WebviewWindow,
    binding_generation: u64,
    payload: Value,
    renderer_id: Option<String>,
) -> Result<(), String> {
    validate_payload(&payload)?;
    let context = window
        .state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    if context.binding_generation != binding_generation {
        return Err("窗口已切换想法库，旧恢复记录未写入".into());
    }
    let app = window.app_handle().clone();
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<WindowSessions>();
        let mut inner = state.0.lock().map_err(|_| "无法保存窗口恢复")?;
        if inner.organizer.renderer.get(&label) != renderer_id.as_ref() {
            return Ok(());
        }
        let current = app
            .state::<crate::library_registry::LibraryRegistry>()
            .context_for_window(&label)?;
        if current.binding_generation != binding_generation {
            return Err("窗口已切换想法库，旧恢复记录未写入".into());
        }
        if inner.path.as_os_str().is_empty() {
            return Err("窗口恢复日志不可用".into());
        }
        if inner.successful_single.contains(&label)
            || inner.organizer.park_committed.contains(&label)
            || inner.group.as_ref().is_some_and(|g| g.committed && g.labels.contains(&label))
        {
            return Ok(());
        }
        let id = inner
            .bindings
            .get(&label)
            .cloned()
            .unwrap_or_else(|| current.window_id.clone());
        let mut record = WindowRecord {
            id: id.clone(),
            library_id: current.library_id,
            library_path: current.library_path,
            payload,
        };
        workspaces::scrub_private(&mut record)?;
        if let Some(order) = inner.pending_focus.remove(&label) {
            let slot = inner.journal.focus.entry(id.clone()).or_default();
            *slot = (*slot).max(order);
        }
        let index_changed = workspaces::window_index_changed(inner.journal.windows.get(&id), &record);
        let previous = inner.journal.windows.insert(id.clone(), record);
        let landing = inner.journal.organizer.landing.take();
        let parked = inner.journal.organizer.parked.remove(&id);
        let closed = inner.journal.organizer.closed.remove(&id);
        if let Err(error) = write_journal(&inner) {
            inner.journal.organizer.landing = landing;
            if let Some(record) = parked {
                inner.journal.organizer.parked.insert(id.clone(), record);
            }
            if let Some(record) = closed {
                inner.journal.organizer.closed.insert(id.clone(), record);
            }
            if let Some(previous) = previous {
                inner.journal.windows.insert(id, previous);
            } else {
                inner.journal.windows.remove(&id);
            }
            return Err(error);
        }
        inner.organizer.opening.remove(&id);
        inner.organizer.applying_layout.remove(&label);
        workspaces::release_restored_guard(&inner, &label, &id);
        inner.bindings.insert(label, id);
        drop(inner);
        if index_changed {
            workspaces::notify_window_index(&app);
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn record_close(inner: &mut Inner, label: &str, at: Instant) {
    inner
        .close_requests
        .retain(|_, time| time.elapsed() < Duration::from_secs(1));
    inner.close_requests.insert(label.into(), at);
}

pub(crate) fn note_close(app: &AppHandle, label: &str) {
    if let Ok(mut inner) = app.state::<WindowSessions>().0.lock() {
        record_close(&mut inner, label, Instant::now());
    }
}

/// For the native event loop. A session save holds this lock while it reads the
/// library and syncs the journal to disk; waiting for it here stalls every window.
pub(crate) fn note_close_without_waiting(app: &AppHandle, label: &str) {
    let at = Instant::now();
    match app.state::<WindowSessions>().0.try_lock() {
        Ok(mut inner) => record_close(&mut inner, label, at),
        Err(std::sync::TryLockError::WouldBlock) => {
            let app = app.clone();
            let label = label.to_owned();
            // Keep the request time so "close all windows" grouping is unchanged.
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut inner) = app.state::<WindowSessions>().0.lock() {
                    record_close(&mut inner, &label, at);
                }
            });
        }
        Err(std::sync::TryLockError::Poisoned(_)) => {}
    }
}

#[tauri::command]
pub(crate) async fn window_close_mode(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    // Windows sends one WM_CLOSE per window for taskbar "Close all windows".
    // Hold individual destructive closes briefly so the group can be recognized.
    note_close(&app, window.label());
    tokio::time::sleep(Duration::from_millis(300)).await;
    let labels = app.webview_windows().keys().cloned().collect();
    let state = app.state::<WindowSessions>();
    let mut inner = state.0.lock().map_err(|_| "无法检查关闭窗口")?;
    close_mode_for(&mut inner, window.label(), labels)
}

fn close_mode_for(
    inner: &mut Inner,
    label: &str,
    labels: HashSet<String>,
) -> Result<Option<String>, String> {
    if let Some(id) = inner.organizer.parking.get(label) {
        return Ok(Some(format!("park:{id}")));
    }
    if inner.group.is_none()
        && labels.len() > 1
        && labels.iter().all(|label| {
            inner
                .close_requests
                .get(label)
                .is_some_and(|time| time.elapsed() < Duration::from_secs(1))
        })
    {
        let labels = labels.into_iter()
            .filter(|label| !inner.organizer.parking.contains_key(label))
            .collect();
        inner.group = Some(GroupClose {
            id: Uuid::now_v7().to_string(),
            labels,
            ..Default::default()
        });
    }
    if let Some(group) = inner.group.as_ref().filter(|g| g.labels.contains(label)) {
        return Ok(Some(group.id.clone()));
    }
    // A grouped window's individual close uses the same durable reservation,
    // save barrier, temporary-document guard and cancellation as an explicit park.
    workspaces::park_member_on_close(inner, label)
}
#[tauri::command]
pub(crate) async fn close_all_windows(app: AppHandle) -> Result<(), String> {
    let windows = app.webview_windows();
    {
        let state = app.state::<WindowSessions>();
        let mut inner = state.0.lock().map_err(|_| "无法关闭所有窗口")?;
        if inner.group.is_some() {
            return Ok(());
        }
        if !inner.organizer.parking.is_empty() {
            return Err("有窗口正在暂存，完成后可整体关闭".into());
        }
        inner.group = Some(GroupClose {
            id: Uuid::now_v7().to_string(),
            labels: windows.keys().cloned().collect(),
            ..Default::default()
        });
    }
    for window in windows.values() {
        window.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}
#[tauri::command]
pub(crate) async fn commit_window_close(
    app: AppHandle,
    window: WebviewWindow,
    group_id: Option<String>,
) -> Result<(), String> {
    if let Some(id) = group_id {
        if let Some(window_id) = id.strip_prefix("park:") {
            let state = app.state::<WindowSessions>();
            let mut inner = state.0.lock().map_err(|_| "无法暂存窗口")?;
            return workspaces::commit_park(&mut inner, window.label(), window_id);
        }
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            {
                let state = app.state::<WindowSessions>();
                let mut inner = state.0.lock().map_err(|_| "无法完成窗口关闭")?;
                let group = inner
                    .group
                    .as_mut()
                    .filter(|g| g.id == id && g.labels.contains(window.label()))
                    .ok_or("整体关闭已取消，所有尚未关闭的窗口保留")?;
                group.ready.insert(window.label().into());
                if group.ready == group.labels {
                    group.committed = true;
                    return Ok(());
                }
                if Instant::now() >= deadline {
                    inner.group = None;
                    return Err("有窗口尚未完成保存，整体关闭已取消".into());
                }
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
    } else {
        app.state::<WindowSessions>()
            .0
            .lock()
            .map_err(|_| "无法完成窗口关闭")?
            .successful_single
            .insert(window.label().into());
        Ok(())
    }
}
#[tauri::command]
pub(crate) async fn cancel_window_session_close(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    let state = app.state::<WindowSessions>();
    let mut inner = state.0.lock().map_err(|_| "无法取消窗口关闭")?;
    workspaces::cancel_park(&mut inner, window.label())?;
    inner.successful_single.remove(window.label());
    inner.close_requests.remove(window.label());
    if inner
        .group
        .as_ref()
        .is_some_and(|g| g.labels.contains(window.label()))
    {
        inner.group = None;
        inner.close_requests.clear();
    }
    Ok(())
}
pub(crate) fn destroyed(app: &AppHandle, label: &str) -> Result<(), String> {
    let state = app.state::<WindowSessions>();
    let mut inner = state.0.lock().map_err(|_| "无法更新关闭恢复记录")?;
    inner.seeds.remove(label);
    inner.organizer.parking.remove(label);
    inner.organizer.park_committed.remove(label);
    inner.organizer.requests.remove(label);
    inner.organizer.renderer.remove(label);
    inner.organizer.explicit_restore.remove(label);
    inner.organizer.registered.remove(label);
    inner.organizer.applying_layout.remove(label);
    inner.close_requests.remove(label);
    inner.pending_focus.remove(label);
    if let Some(group) = inner.group.as_mut() {
        if group.labels.remove(label) {
            group.ready.remove(label);
            if !group.committed || group.labels.is_empty() {
                inner.group = None;
            }
        }
    }
    if inner.successful_single.remove(label) {
        if let Some(id) = inner.bindings.get(label).cloned() {
            workspaces::remember_closed_window(&mut inner, &id)?;
        }
    }
    if let Some(id) = inner.bindings.remove(label) {
        inner.organizer.opening.remove(&id);
    }
    // A restored window that closed before it was ready no longer holds the others back.
    let batch = inner.presentation.as_mut().and_then(|presentation| {
        presentation.order.retain(|other| other != label);
        presentation.take_if_complete()
    });
    drop(inner);
    if let Some(batch) = batch {
        present(app, batch);
    }
    workspaces::changed(app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Creates two explicitly selected independent M25 acceptance libraries; never overwrites"]
    fn prepare_session_acceptance_libraries() {
        let base = PathBuf::from(
            std::env::var("THOUGHTRAIL_SESSION_FIXTURE")
                .expect("explicit independent directory required"),
        );
        assert!(!base.exists(), "never overwrite an existing fixture");
        std::fs::create_dir_all(&base).unwrap();
        let mut records = Vec::new();
        for name in ["库甲", "库乙"] {
            let root = base.join(format!("{name}.idea-vault"));
            let info = crate::storage::initialize_vault_at(&root).unwrap();
            crate::storage::rename_vault_manifest_at(
                &root,
                &info.vault_id,
                &info.name,
                &format!("M25 {name}"),
            )
            .unwrap();
            let mut ids = Vec::new();
            for index in 1..=4 {
                let doc = crate::storage::create_document_in_folder_at(
                    &root,
                    &format!("{name} 文档 {index}\n{}", "独立验收正文。\n".repeat(20)),
                    "inbox",
                )
                .unwrap();
                ids.push(doc.id);
            }
            records.push(serde_json::json!({"root":root,"libraryId":info.vault_id,"ids":ids}));
        }
        std::fs::write(
            base.join("fixture.json"),
            serde_json::to_vec_pretty(&records).unwrap(),
        )
        .unwrap();
        println!("{}", base.display());
    }

    #[test]
    fn temporary_recovery_is_scoped_and_does_not_revive_closed_drafts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("drafts.idea-vault");
        let info = crate::storage::initialize_vault_at(&root).unwrap();
        let first = crate::storage::create_document_in_folder_at(&root, "", "inbox").unwrap();
        let other = crate::storage::create_document_in_folder_at(&root, "", "inbox").unwrap();
        let db = crate::storage::open_database(&root).unwrap();
        db.execute(
            "UPDATE documents SET draft_session='old' WHERE id IN (?1,?2)",
            rusqlite::params![first.id, other.id],
        )
        .unwrap();
        RECOVERABLE_DRAFTS
            .get_or_init(Mutex::default)
            .lock()
            .unwrap()
            .insert(
                (info.vault_id.clone(), root.canonicalize().unwrap()),
                HashSet::from([first.id.clone()]),
            );
        adopt_drafts(&db, &root, &info.vault_id, "restored-session").unwrap();
        assert_eq!(
            db.query_row(
                "SELECT draft_session FROM documents WHERE id=?1",
                [&first.id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "restored-session"
        );
        assert_eq!(
            db.query_row(
                "SELECT draft_session FROM documents WHERE id=?1",
                [&other.id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "old"
        );
        db.execute(
            "UPDATE documents SET draft_closed=1 WHERE id=?1",
            [&first.id],
        )
        .unwrap();
        adopt_drafts(&db, &root, &info.vault_id, "later-session").unwrap();
        assert_eq!(
            db.query_row(
                "SELECT draft_session FROM documents WHERE id=?1",
                [&first.id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "restored-session"
        );
    }
    #[test]
    fn atomic_journal_retains_group_and_removes_only_individual_record() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut inner = Inner {
            path: path.clone(),
            journal: read_journal(&path).unwrap(),
            ..Default::default()
        };
        for _ in 0..2 {
            let id = Uuid::now_v7().to_string();
            inner.journal.windows.insert(id.clone(),WindowRecord {id,library_id:Uuid::now_v7().to_string(),
                library_path:dir.path().to_string_lossy().into_owned(),payload:serde_json::json!({"version":1,"temporaryIds":[],"body":"未保存的中文"})});
        }
        write_journal(&inner).unwrap();
        assert_eq!(read_journal(&path).unwrap().windows.len(), 2);
        inner.journal.windows.pop_first();
        write_journal(&inner).unwrap();
        assert_eq!(read_journal(&path).unwrap().windows.len(), 1);
        std::fs::write(&path, b"{broken").unwrap();
        assert!(read_journal(&path).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{broken");
    }

    fn record(dir: &Path, minimized: Option<bool>) -> WindowRecord {
        let id = Uuid::now_v7().to_string();
        let mut payload = serde_json::json!({"version":1,"temporaryIds":[]});
        if let Some(minimized) = minimized {
            payload["presentation"] = serde_json::json!({"minimized":minimized,"maximized":false,"fullscreen":false});
        }
        WindowRecord { id, library_id: Uuid::now_v7().to_string(), library_path: dir.to_string_lossy().into_owned(), payload }
    }

    #[test]
    fn restored_windows_stack_by_last_focus_with_minimized_ones_lowest() {
        let dir = tempfile::tempdir().unwrap();
        let [older, recent, minimized, unseen] =
            [record(dir.path(), Some(false)), record(dir.path(), None), record(dir.path(), Some(true)), record(dir.path(), None)];
        let focus = BTreeMap::from([(older.id.clone(), 3), (recent.id.clone(), 9), (minimized.id.clone(), 12)]);
        let mut stack = vec![
            (stacking_key(&focus, &recent, 0), "recent"),
            (stacking_key(&focus, &minimized, 1), "minimized"),
            (stacking_key(&focus, &older, 2), "older"),
            (stacking_key(&focus, &unseen, 3), "unseen"),
        ];
        stack.sort();
        // Lowest first: a window that comes back minimized sits under every shown
        // one even when it was used last; windows never focused keep record order.
        let order: Vec<_> = stack.into_iter().map(|(_, label)| label).collect();
        assert_eq!(order, ["minimized", "unseen", "older", "recent"]);
    }

    #[test]
    fn startup_windows_appear_together_unless_the_deadline_or_a_close_releases_them() {
        let how = PresentAs { show: true, maximized: true, fullscreen: false };
        let mut presentation = Presentation { order: vec!["a".into(), "main".into(), "b".into()], ..Default::default() };
        presentation.ready.insert("b".into(), how);
        presentation.ready.insert("main".into(), PresentAs::default());
        assert!(presentation.take_if_complete().is_none());
        presentation.ready.insert("a".into(), how);
        let batch = presentation.take_if_complete().unwrap();
        assert_eq!(batch.iter().map(|(label, _)| label.as_str()).collect::<Vec<_>>(), ["a", "main", "b"]);
        assert!(batch[0].1.maximized && !batch[1].1.show);
        assert!(presentation.take_if_complete().is_none() && presentation.take_ready().is_none());

        // The deadline shows whoever is ready, in order; a late window shows itself.
        let mut late = Presentation { order: vec!["a".into(), "b".into(), "c".into()], ..Default::default() };
        late.ready.insert("c".into(), how);
        late.ready.insert("a".into(), how);
        let batch = late.take_ready().unwrap();
        assert_eq!(batch.iter().map(|(label, _)| label.as_str()).collect::<Vec<_>>(), ["a", "c"]);
        assert!(late.done);

        // A window closed before it was ready no longer holds the others back.
        let mut closed = Presentation { order: vec!["a".into(), "b".into()], ..Default::default() };
        closed.ready.insert("a".into(), how);
        closed.order.retain(|label| label != "b");
        assert_eq!(closed.take_if_complete().unwrap().len(), 1);
    }

    #[test]
    fn focus_order_is_kept_with_its_window_and_a_late_note_never_jumps_ahead() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("session.json");
        let mut inner = Inner { path: path.clone(), journal: read_journal(&path).unwrap(), ..Default::default() };
        let kept = record(dir.path(), None);
        inner.journal.windows.insert(kept.id.clone(), kept.clone());
        inner.bindings.insert("main".into(), kept.id.clone());
        assert!(note_focus(&mut inner, "main", 7));
        assert!(!note_focus(&mut inner, "main", 5), "one journal write covers later notes");
        assert_eq!(inner.journal.focus[&kept.id], 7);
        assert!(!note_focus(&mut inner, "workspace-new", 8));
        assert_eq!(inner.pending_focus["workspace-new"], 8);
        inner.group = Some(GroupClose::default());
        assert!(!note_focus(&mut inner, "main", 20));
        assert_eq!(inner.journal.focus[&kept.id], 7, "closing all windows keeps the order they had");
        inner.group = None;

        // Saved focus survives a restart; ids of windows no longer recorded drop out.
        inner.journal.focus.insert(Uuid::now_v7().to_string(), 99);
        write_journal(&inner).unwrap();
        let journal = read_journal(&path).unwrap();
        assert_eq!(journal.focus, BTreeMap::from([(kept.id.clone(), 7)]));

        // Journals written before M37 have no focus field and still load.
        inner.journal.focus.clear();
        write_journal(&inner).unwrap();
        assert!(!String::from_utf8(std::fs::read(&path).unwrap()).unwrap().contains("\"focus\""));
        assert!(read_journal(&path).unwrap().focus.is_empty());
    }
}
