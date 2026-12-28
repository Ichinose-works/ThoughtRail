//! One watcher per open library tells that library's windows when an external
//! organizer changed it. Windows no longer poll the database each on their own.
use super::*;
use std::{collections::HashSet, sync::Mutex, thread, time::Duration};
use tauri::{AppHandle, Emitter};

pub(crate) const ORGANIZATION_STATUS_EVENT: &str = "thoughtrail-organization-status";
/// External changes reach the windows within about two seconds.
const WATCH_INTERVAL: Duration = Duration::from_secs(2);
static ACTIVE: Mutex<Option<HashSet<String>>> = Mutex::new(None);

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct StatusEvent {
    library_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// What one library's watcher last told its windows.
struct Watch {
    library_id: String,
    generation: Option<i64>,
    failing: bool,
}
impl Watch {
    /// A new generation is announced once; a failure only when it starts.
    fn observe(&mut self, read: Result<Value, String>) -> Option<StatusEvent> {
        match read {
            Ok(status) => {
                self.failing = false;
                let generation = status.get("generation").and_then(Value::as_i64);
                (generation != self.generation).then(|| {
                    self.generation = generation;
                    StatusEvent {
                        library_id: self.library_id.clone(),
                        status: Some(status),
                        error: None,
                    }
                })
            }
            Err(error) => (!std::mem::replace(&mut self.failing, true)).then(|| StatusEvent {
                library_id: self.library_id.clone(),
                status: None,
                error: Some(error),
            }),
        }
    }
}

/// Reads the window's current status and makes sure its library is watched.
#[tauri::command]
pub(crate) async fn watch_organization(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Value, String> {
    let app = window.app_handle().clone();
    let library_id = crate::storage::bound_library_id(&window)?;
    let current = crate::diagnostics::blocking_request(
        window,
        "watch_organization",
        diagnostic,
        move |root| {
            let db = open_database(&root)?;
            status(&db)
        },
    )
    .await?;
    let generation = current.get("generation").and_then(Value::as_i64);
    if claim(&library_id) {
        let id = library_id.clone();
        let spawned = thread::Builder::new()
            .name("organization-watch".into())
            .spawn(move || watch(app, id, generation));
        if let Err(error) = spawned {
            release(&library_id, || false);
            return Err(format!("无法启动外部整理监视：{error}"));
        }
    }
    Ok(current)
}

fn active() -> std::sync::MutexGuard<'static, Option<HashSet<String>>> {
    ACTIVE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}
/// True when no watcher was running for the library yet.
fn claim(library_id: &str) -> bool {
    active()
        .get_or_insert_with(HashSet::new)
        .insert(library_id.to_owned())
}
/// Stops watching unless a window bound to the library meanwhile. Checking the
/// registry under the same lock keeps a newly bound window from finding a
/// watcher that is about to exit.
fn release(library_id: &str, still_bound: impl FnOnce() -> bool) -> bool {
    let mut active = active();
    if still_bound() {
        return false;
    }
    if let Some(set) = active.as_mut() {
        set.remove(library_id);
    }
    true
}

/// Lets a later window start a new watcher if this one ends unexpectedly.
struct Claimed(String);
impl Drop for Claimed {
    fn drop(&mut self) {
        if thread::panicking() {
            release(&self.0, || false);
        }
    }
}

fn watch(app: AppHandle, library_id: String, generation: Option<i64>) {
    let _claimed = Claimed(library_id.clone());
    let registry = || app.state::<LibraryRegistry>();
    let mut state = Watch {
        library_id,
        generation,
        failing: false,
    };
    loop {
        thread::sleep(WATCH_INTERVAL);
        let bound = registry()
            .bound_library_windows(&state.library_id)
            .ok()
            .flatten();
        let Some((root, labels)) = bound else {
            let still_bound = || {
                registry()
                    .bound_library_windows(&state.library_id)
                    .is_ok_and(|bound| bound.is_some())
            };
            if release(&state.library_id, still_bound) {
                return;
            }
            continue;
        };
        let read = crate::diagnostics::maintenance_at(&root, "organization.watch", || {
            let db = open_database(&root)?;
            status(&db)
        });
        let Some(event) = state.observe(read) else {
            continue;
        };
        for label in labels {
            if let Err(error) = app.emit_to(label.as_str(), ORGANIZATION_STATUS_EVENT, &event) {
                crate::diagnostics::failure_at(
                    &root,
                    "organization.notification",
                    &error.to_string(),
                );
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watch(generation: Option<i64>) -> Watch {
        Watch {
            library_id: "library".into(),
            generation,
            failing: false,
        }
    }
    fn at(generation: i64) -> Result<Value, String> {
        Ok(json!({"foldersFirst":false,"generation":generation}))
    }

    #[test]
    fn announces_each_new_generation_once() {
        let mut state = watch(Some(3));
        assert_eq!(state.observe(at(3)), None);
        let event = state.observe(at(4)).unwrap();
        assert_eq!(
            event.status,
            Some(json!({"foldersFirst":false,"generation":4}))
        );
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            json!({"libraryId":"library","status":{"foldersFirst":false,"generation":4}})
        );
        assert_eq!(state.observe(at(4)), None);
        // A restored backup may go back; windows decide whether it is newer.
        assert!(state.observe(at(2)).is_some());
    }

    #[test]
    fn reports_a_failure_once_until_reads_recover() {
        let mut state = watch(Some(1));
        let failed = state.observe(Err("locked".into())).unwrap();
        assert_eq!(failed.error.as_deref(), Some("locked"));
        assert_eq!(state.observe(Err("locked".into())), None);
        assert_eq!(state.observe(at(1)), None);
        assert!(state.observe(Err("locked".into())).is_some());
        assert!(state.observe(at(2)).is_some());
    }

    #[test]
    fn one_watcher_per_library_and_none_after_its_windows_close() {
        let id = format!("watch-{}", uuid::Uuid::now_v7());
        assert!(claim(&id));
        assert!(!claim(&id));
        // A window bound meanwhile keeps the running watcher.
        assert!(!release(&id, || true));
        assert!(!claim(&id));
        assert!(release(&id, || false));
        assert!(claim(&id));
        assert!(release(&id, || false));
    }
}
