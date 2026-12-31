//! Native evidence and conservative exit when the editor's process has died.
//! Never reload an unresponsive renderer: it may still own unsaved input.
use std::{collections::HashMap, sync::Mutex};
use tauri::Manager;

#[derive(Default)]
struct WindowHealth {
    browser_pid: u32,
    exited: bool,
    closing: bool,
}

#[derive(Default)]
pub(crate) struct WebviewHealth(Mutex<HashMap<String, WindowHealth>>);

impl WebviewHealth {
    fn register(&self, label: &str, browser_pid: u32) {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).insert(
            label.into(),
            WindowHealth {
                browser_pid,
                ..Default::default()
            },
        );
    }

    // WebView2 numeric kinds: browser exited=0, main renderer exited=1.
    // Other kinds (including unresponsive=2 and GPU=6) do not authorize closing.
    fn failed(&self, label: &str, browser_pid: u32, kind: i32) -> bool {
        let mut windows = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut first = false;
        for (name, state) in windows.iter_mut() {
            if (kind == 0 && browser_pid != 0 && state.browser_pid == browser_pid)
                || ((kind == 0 || kind == 1) && name == label)
            {
                first |= !state.exited;
                state.exited = true;
            }
        }
        first
    }

    fn begin_close(&self, label: &str) -> (bool, bool) {
        let mut windows = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(state) = windows.get_mut(label) else {
            return (false, false);
        };
        let start = state.exited && !state.closing;
        state.closing |= start;
        (state.exited, start)
    }
}

pub(crate) fn exited(app: &tauri::AppHandle, label: &str) -> bool {
    app.state::<WebviewHealth>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(label)
        .is_some_and(|state| state.exited)
}

pub(crate) fn forget(app: &tauri::AppHandle, label: &str) {
    app.state::<WebviewHealth>()
        .0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(label);
}

pub(crate) fn close_requested(window: &tauri::Window) -> bool {
    let (failed, start) = window.state::<WebviewHealth>().begin_close(window.label());
    if start {
        let window = window.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let result =
                crate::diagnostics::window_event(window.label(), "webview.close_failed", || {
                    // No DB work on the native loop. An old staged close must not turn
                    // this abnormal exit into permission to delete a blank draft.
                    window
                        .state::<crate::library_registry::LibraryRegistry>()
                        .interrupt_document_window(window.label())?;
                    window.destroy().map_err(|e| e.to_string())
                });
            if let Err(error) = result {
                if let Some(state) = window
                    .state::<WebviewHealth>()
                    .0
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get_mut(window.label())
                {
                    state.closing = false;
                }
                eprintln!("失效窗口未能关闭：{error}");
            }
        });
    }
    failed
}

pub(crate) fn install(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        crate::webview_scale::install(window);
        use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
        use windows::core::{Interface, PWSTR};
        let app = window.app_handle().clone();
        let label = window.label().to_owned();
        let failure_label = label.clone();
        let installed = window.with_webview(move |webview| {
            let result = (|| -> windows::core::Result<()> {
                let core = unsafe { webview.controller().CoreWebView2()? };
                let mut browser_pid = 0;
                unsafe { core.BrowserProcessId(&mut browser_pid)?; }
                let mut version = PWSTR::null();
                let runtime = unsafe {
                    if webview.environment().BrowserVersionString(&mut version).is_ok() {
                        let value = version.to_string().unwrap_or_default();
                        windows::Win32::System::Com::CoTaskMemFree(Some(version.0.cast()));
                        value.chars().take(128).collect::<String>()
                    } else { String::new() }
                };
                app.state::<WebviewHealth>().register(&label, browser_pid);
                let handler = ProcessFailedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                    unsafe { args.ProcessFailedKind(&mut kind)?; }
                    let mut reason = None;
                    let mut exit_code = None;
                    if let Ok(details) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
                        let mut value = COREWEBVIEW2_PROCESS_FAILED_REASON::default();
                        if unsafe { details.Reason(&mut value) }.is_ok() { reason = Some(value.0); }
                        let mut code = 0;
                        if unsafe { details.ExitCode(&mut code) }.is_ok() { exit_code = Some(code); }
                    }
                    crate::diagnostics::webview_failure(&label, serde_json::json!({
                        "browserProcessId": browser_pid, "runtimeVersion": runtime,
                        "processFailedKind": kind.0, "reason": reason, "exitCode": exit_code,
                        "unsavedInput": "unknown", "rootCause": "unobserved"
                    }));
                    if app.state::<WebviewHealth>().failed(&label, browser_pid, kind.0) {
                        // Native dialog remains available after all web content died.
                        // One browser failure marks its whole group before prompting.
                        tauri::async_runtime::spawn_blocking(|| {
                            rfd::MessageDialog::new()
                                .set_title(crate::language::pick("ThoughtRail 编辑界面已退出", "The ThoughtRail editor stopped"))
                                .set_description(crate::language::pick("WebView 编辑界面进程已退出，受影响窗口无法继续编辑。\n\n已保存的正文仍在想法库；最后尚未保存的输入可能无法恢复。\n请关闭失效窗口，再重新打开 ThoughtRail。关闭这些失效窗口不会自动删除临时文档。\n\n故障类型已记录到本地诊断。",
                                    "The WebView process behind the editor stopped, so the affected windows can’t be edited anymore.\n\nSaved text is still in your library. The last unsaved words may be lost.\nClose the affected windows and open ThoughtRail again. Closing them doesn’t delete temporary documents.\n\nThe kind of failure was recorded in the local diagnostic log."))
                                .set_level(rfd::MessageLevel::Error)
                                .show();
                        });
                    }
                    Ok(())
                }));
                let mut token = 0;
                unsafe { core.add_ProcessFailed(&handler, &mut token)?; }
                Ok(())
            })();
            if let Err(error) = result {
                crate::diagnostics::webview_failure(&failure_label, serde_json::json!({
                    "observerInstallationFailed": true, "hresult": error.code().0
                }));
            }
        });
        if installed.is_err() {
            crate::diagnostics::webview_failure(
                window.label(),
                serde_json::json!({
                    "observerDispatchFailed": true
                }),
            );
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn browser_exit_marks_only_its_group_and_prompts_once() {
        let state = WebviewHealth::default();
        state.register("main", 10);
        state.register("child", 10);
        state.register("other", 20);
        assert!(state.failed("main", 10, 0));
        assert!(!state.failed("child", 10, 0));
        assert_eq!(state.begin_close("main"), (true, true));
        assert_eq!(state.begin_close("main"), (true, false));
        assert_eq!(state.begin_close("child"), (true, true));
        assert_eq!(state.begin_close("other"), (false, false));
    }

    #[test]
    fn unresponsive_and_gpu_do_not_authorize_abnormal_close() {
        let state = WebviewHealth::default();
        state.register("main", 10);
        state.register("child", 10);
        for kind in [2, 3, 4, 5, 6, 7, 8, 9] {
            assert!(!state.failed("main", 10, kind));
            assert_eq!(state.begin_close("main"), (false, false));
        }
        assert!(state.failed("main", 10, 1));
        assert_eq!(state.begin_close("child"), (false, false));
        assert_eq!(state.begin_close("main"), (true, true));
    }
}
