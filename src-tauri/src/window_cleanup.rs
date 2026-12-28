//! Keep successful-close transactions off the native event loop without exiting early.
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::Manager;

static PENDING: AtomicUsize = AtomicUsize::new(0);
pub(crate) fn pending() -> bool {
    PENDING.load(Ordering::Acquire) != 0
}

struct PendingClose(tauri::AppHandle);
impl Drop for PendingClose {
    fn drop(&mut self) {
        if PENDING.fetch_sub(1, Ordering::AcqRel) == 1 && self.0.webview_windows().is_empty() {
            self.0.exit(0);
        }
    }
}

pub(crate) fn destroyed(app: &tauri::AppHandle, label: &str) {
    app.state::<crate::privacy::PrivateAccess>().forget_window(label);
    PENDING.fetch_add(1, Ordering::AcqRel);
    let app = app.clone();
    let label = label.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let _pending = PendingClose(app.clone());
        let result = crate::diagnostics::window_event(&label, "window.destroyed", || {
            crate::semantic_search::close_maintenance_window(&app, &label);
            let close = if crate::window_sessions::workspaces::is_parked(&app, &label) {
                Ok(())
            } else if crate::webview_health::exited(&app, &label) {
                app.state::<crate::library_registry::LibraryRegistry>()
                    .interrupt_document_window(&label)
            } else {
                crate::storage::draft_lifecycle::complete_destroyed_window(&app, &label)
            };
            app.state::<crate::window_title::WindowTitles>()
                .lock()
                .clear(&label);
            let released = app
                .state::<crate::library_registry::LibraryRegistry>()
                .release_window(&label);
            crate::webview_health::forget(&app, &label);
            let session = crate::window_sessions::destroyed(&app, &label);
            close.and(released).and(session)
        });
        if let Err(error) = result {
            eprintln!("无法完成窗口释放：{error}");
        }
    });
}
