use super::*;
use std::sync::{
    atomic::{AtomicBool, AtomicI64, AtomicU64, Ordering},
    Arc,
};
use tauri::{Emitter, Manager};
use tokio::sync::Notify;

const EVENT: &str = "thoughtrail-embedding-maintenance";

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureMaintenanceInput {
    library_id: String,
    binding_generation: u64,
    registration_id: String,
    enabled: bool,
    base_url: String,
    model: String,
    local_date: String,
}
#[derive(Clone)]
struct Registration {
    input: ConfigureMaintenanceInput,
    revision: u64,
}

#[derive(Default)]
pub(super) struct LibraryScheduler {
    windows: Mutex<HashMap<String, Registration>>,
    wake: Notify,
    running: AtomicBool,
    revision: AtomicU64,
    executing_revision: AtomicU64,
    last_activity: AtomicI64,
    storage_retry_at: AtomicI64,
}
impl LibraryScheduler {
    pub(super) fn note_activity(&self) -> Result<(), String> {
        self.last_activity.store(now_millis()?, Ordering::Relaxed);
        self.wake.notify_one();
        Ok(())
    }
    pub(super) fn should_yield(&self) -> bool {
        now_millis().unwrap_or(i64::MAX)
            < self
                .last_activity
                .load(Ordering::Relaxed)
                .saturating_add(maintenance::SAVE_QUIET_MS)
            || self.revision.load(Ordering::Acquire)
                != self.executing_revision.load(Ordering::Acquire)
    }
    fn register(&self, label: &str, input: ConfigureMaintenanceInput) -> Result<(), String> {
        let mut windows = self.windows.lock().map_err(|_| "索引调度窗口状态不可用")?;
        if input.enabled {
            let changed = windows
                .get(label)
                .is_none_or(|r| r.input.base_url != input.base_url || r.input.model != input.model);
            if changed {
                self.storage_retry_at.store(0, Ordering::Relaxed);
            }
            let revision = self.revision.fetch_add(1, Ordering::AcqRel) + 1;
            windows.insert(label.to_owned(), Registration { input, revision });
        } else if windows
            .get(label)
            .is_some_and(|r| r.input.registration_id == input.registration_id)
        {
            windows.remove(label);
            self.revision.fetch_add(1, Ordering::AcqRel);
        }
        self.wake.notify_one();
        Ok(())
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MaintenanceEvent {
    library_id: String,
    binding_generation: u64,
    registration_id: String,
    report: Option<DailyEmbeddingMaintenanceReport>,
    error: Option<String>,
}

#[tauri::command]
pub async fn configure_embedding_maintenance(
    window: WebviewWindow,
    input: ConfigureMaintenanceInput,
) -> Result<(), String> {
    let app = window.app_handle();
    let context = app
        .state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    if context.library_id != input.library_id
        || context.binding_generation != input.binding_generation
    {
        return Err("索引调度的窗口想法库已变化".into());
    }
    if input.enabled {
        if !is_loopback_embedding_endpoint(&input.base_url) {
            return Err("自动索引只允许本机 Ollama；远程服务仍需手动请求".into());
        }
        crate::ai::validate_model_name(&input.model)?;
        validate_local_date(&input.local_date)?;
    }
    let path = crate::storage::bound_vault_path(&window)?;
    let key = (context.library_id, path);
    let state = app.state::<EmbeddingMaintenanceState>();
    let scheduler = state
        .schedulers
        .lock()
        .map_err(|_| "索引调度状态不可用")?
        .entry(key.clone())
        .or_insert_with(|| Arc::new(LibraryScheduler::default()))
        .clone();
    scheduler.register(window.label(), input)?;
    if !scheduler.running.swap(true, Ordering::AcqRel) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            run(app, key, scheduler).await;
        });
    }
    Ok(())
}

pub(crate) fn close_window(app: &tauri::AppHandle, label: &str) {
    let state = app.state::<EmbeddingMaintenanceState>();
    let Ok(schedulers) = state.schedulers.lock() else {
        return;
    };
    for scheduler in schedulers.values() {
        if let Ok(mut windows) = scheduler.windows.lock() {
            if windows.remove(label).is_some() {
                scheduler.revision.fetch_add(1, Ordering::AcqRel);
                scheduler.wake.notify_one();
            }
        }
    }
}

#[tauri::command]
pub async fn notify_embedding_activity(window: WebviewWindow) -> Result<(), String> {
    let key = (
        crate::storage::bound_library_id(&window)?,
        crate::storage::bound_vault_path(&window)?,
    );
    let state = window.app_handle().state::<EmbeddingMaintenanceState>();
    if let Some(scheduler) = state
        .schedulers
        .lock()
        .map_err(|_| "索引调度状态不可用")?
        .get(&key)
    {
        scheduler.note_activity()?;
    }
    Ok(())
}

async fn run(app: tauri::AppHandle, key: (String, PathBuf), scheduler: Arc<LibraryScheduler>) {
    loop {
        let registrations = {
            let Ok(mut windows) = scheduler.windows.lock() else {
                scheduler.running.store(false, Ordering::Release);
                return;
            };
            windows.retain(|label, registration| {
                app.get_webview_window(label).is_some()
                    && app
                        .state::<crate::library_registry::LibraryRegistry>()
                        .context_for_window(label)
                        .is_ok_and(|context| {
                            context.library_id == key.0
                                && context.binding_generation
                                    == registration.input.binding_generation
                        })
            });
            windows.clone()
        };
        let Some((notice_window, config)) = registrations
            .iter()
            .max_by_key(|(_, r)| r.revision)
            .map(|(label, r)| (label.clone(), r.clone()))
        else {
            scheduler.running.store(false, Ordering::Release);
            // A new registration may arrive between the empty snapshot and this
            // store. Exactly one worker resumes; the other exits.
            if scheduler.windows.lock().is_ok_and(|w| !w.is_empty())
                && !scheduler.running.swap(true, Ordering::AcqRel)
            {
                continue;
            }
            return;
        };
        scheduler.executing_revision.store(
            scheduler.revision.load(Ordering::Acquire),
            Ordering::Release,
        );
        let quiet_until = scheduler
            .last_activity
            .load(Ordering::Relaxed)
            .saturating_add(maintenance::SAVE_QUIET_MS);
        if now_millis().is_ok_and(|now| {
            now >= quiet_until && now >= scheduler.storage_retry_at.load(Ordering::Relaxed)
        }) {
            let state = app.state::<EmbeddingMaintenanceState>();
            let result = run_automatic_at(
                &state,
                &key.0,
                &key.1,
                &config.input.base_url,
                &config.input.model,
                "",
                Some(&scheduler),
            )
            .await;
            if !matches!(&result,Ok(report) if (report.outcome=="alreadyChecked" || report.outcome=="alreadyRunning") && report.notice.is_none())
            {
                let (report, error) = match result {
                    Ok(report) => {
                        scheduler.storage_retry_at.store(0, Ordering::Relaxed);
                        (Some(report), None)
                    }
                    Err(error) => {
                        crate::diagnostics::failure_at(&key.1, "index.scheduler", &error);
                        scheduler.storage_retry_at.store(
                            now_millis().unwrap_or(0).saturating_add(300_000),
                            Ordering::Relaxed,
                        );
                        (None, Some(error))
                    }
                };
                for (label, registration) in &registrations {
                    let mut scoped_report = report.clone();
                    if label != &notice_window {
                        if let Some(report) = &mut scoped_report {
                            report.notice = None;
                        }
                    }
                    let event = MaintenanceEvent {
                        library_id: key.0.clone(),
                        binding_generation: registration.input.binding_generation,
                        registration_id: registration.input.registration_id.clone(),
                        report: scoped_report,
                        error: error.clone(),
                    };
                    if let Err(error) = app.emit_to(label, EVENT, event) {
                        crate::diagnostics::failure_at(
                            &key.1,
                            "index.notification",
                            &error.to_string(),
                        );
                    }
                }
            }
        }
        // One scheduler per library, independent of any window's focus or webview
        // timer throttling. SQLite generations remain the authority for due work.
        tokio::select! {
            _ = tokio::time::sleep(Duration::from_secs(10)) => {},
            _ = scheduler.wake.notified() => {},
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn input(id: &str, enabled: bool) -> ConfigureMaintenanceInput {
        ConfigureMaintenanceInput {
            library_id: "library".into(),
            binding_generation: 1,
            registration_id: id.into(),
            enabled,
            base_url: "http://localhost:11434".into(),
            model: "model".into(),
            local_date: "2026-10-02".into(),
        }
    }
    #[test]
    fn remount_cleanup_cannot_unregister_a_newer_window_registration() {
        let scheduler = LibraryScheduler::default();
        scheduler.register("A", input("old", true)).unwrap();
        scheduler.register("B", input("other", true)).unwrap();
        scheduler.register("A", input("new", true)).unwrap();
        scheduler.register("A", input("old", false)).unwrap();
        assert_eq!(scheduler.windows.lock().unwrap().len(), 2);
        scheduler.register("A", input("new", false)).unwrap();
        assert_eq!(scheduler.windows.lock().unwrap().len(), 1);
        assert_eq!(
            scheduler.windows.lock().unwrap()["B"].input.registration_id,
            "other"
        );
    }
    #[test]
    fn input_and_configuration_changes_yield_subsequent_batches_without_touching_body() {
        let scheduler = LibraryScheduler::default();
        assert!(!scheduler.should_yield());
        scheduler
            .last_activity
            .store(now_millis().unwrap(), Ordering::Relaxed);
        assert!(scheduler.should_yield());
        scheduler.last_activity.store(0, Ordering::Relaxed);
        scheduler.register("A", input("new", true)).unwrap();
        assert!(scheduler.should_yield());
    }
}
