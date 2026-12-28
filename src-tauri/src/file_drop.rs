//! HTML5 drag/drop stays enabled. WebView2's DOM File bridge supplies paths;
//! caller-provided strings are never accepted as file read authority.
use serde::Serialize;
use tauri::{ipc::Channel, WebviewWindow};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DropResult {
    snapshots: Vec<crate::file_snapshot::FileSnapshot>,
    errors: Vec<String>,
    indices: Vec<usize>,
}

#[tauri::command]
pub async fn prepare_file_drop(
    window: WebviewWindow,
    request_id: String,
    on_event: Channel<DropResult>,
) -> Result<(), String> {
    uuid::Uuid::parse_str(&request_id).map_err(|_| "拖入请求无效".to_string())?;
    let vault = crate::storage::bound_vault_path(&window)?;
    #[cfg(not(windows))]
    {
        let _ = (vault, request_id, on_event);
        Err("当前系统无法取得拖入文件，请使用插入文件引用入口".to_string())
    }
    #[cfg(windows)]
    {
        use std::sync::{
            atomic::{AtomicBool, AtomicI64, Ordering},
            Arc,
        };
        use webview2_com::{Microsoft::Web::WebView2::Win32::*, WebMessageReceivedEventHandler};
        use windows::core::Interface;
        let expected_url = window.url().map_err(|e| e.to_string())?.to_string();
        let alive = Arc::new(AtomicBool::new(true));
        let token = Arc::new(AtomicI64::new(0));
        let handler_alive = alive.clone();
        let handler_token = token.clone();
        let install_token = token.clone();
        let timeout_channel = on_event.clone();
        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
        window
            .with_webview(move |webview| {
                let result = (|| -> windows::core::Result<()> {
                    // Runs on the WebView UI thread. Only this registered, one-use
                    // request and the current local page may supply DOM File objects.
                    let core = unsafe { webview.controller().CoreWebView2()? };
                    let handler =
                        WebMessageReceivedEventHandler::create(Box::new(move |sender, args| {
                            let (Some(sender), Some(args)) = (sender, args) else {
                                return Ok(());
                            };
                            let json =
                                read_string(|out| unsafe { args.TryGetWebMessageAsString(out) })?;
                            let Ok(message) = serde_json::from_str::<serde_json::Value>(&json)
                            else {
                                return Ok(());
                            };
                            if message["type"] != "thoughtrail-file-drop"
                                || message["requestId"] != request_id
                            {
                                return Ok(());
                            }
                            let source = read_string(|out| unsafe { args.Source(out) })?;
                            if source != expected_url
                                || !handler_alive.swap(false, Ordering::SeqCst)
                            {
                                return Ok(());
                            }
                            unsafe {
                                sender.remove_WebMessageReceived(
                                    handler_token.load(Ordering::SeqCst),
                                )?;
                            }
                            let paths = (|| -> Result<Vec<std::path::PathBuf>, String> {
                                let objects = unsafe {
                                    args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()
                                        .map_err(|e| e.to_string())?
                                        .AdditionalObjects()
                                        .map_err(|e| e.to_string())?
                                };
                                let mut count = 0;
                                unsafe {
                                    objects.Count(&mut count).map_err(|e| e.to_string())?;
                                }
                                if count == 0 || count > 32 {
                                    return Err("每次请拖入 1～32 个普通文件".to_string());
                                }
                                (0..count)
                                    .map(|i| {
                                        let file = unsafe {
                                            objects.GetValueAtIndex(i).map_err(|e| e.to_string())?
                                        }
                                        .cast::<ICoreWebView2File>()
                                        .map_err(|e| e.to_string())?;
                                        let path = std::path::PathBuf::from(
                                            read_string(|out| unsafe { file.Path(out) })
                                                .map_err(|e| e.to_string())?,
                                        );
                                        if !path.is_absolute() {
                                            return Err("未取得原文件路径，请使用插入文件引用入口"
                                                .to_string());
                                        }
                                        Ok(path)
                                    })
                                    .collect()
                            })();
                            let channel = on_event.clone();
                            let vault = vault.clone();
                            tauri::async_runtime::spawn(async move {
                                let result = tauri::async_runtime::spawn_blocking(move || {
                                    let mut result = DropResult {
                                        snapshots: Vec::new(),
                                        errors: Vec::new(),
                                        indices: Vec::new(),
                                    };
                                    match paths {
                                        Err(error) => result.errors.push(error),
                                        Ok(paths) => {
                                            for (index, path) in paths.into_iter().enumerate() {
                                                match crate::file_snapshot::import_at(&vault, &path)
                                                {
                                                    Ok(snapshot) => {
                                                        result.indices.push(index);
                                                        result.snapshots.push(snapshot);
                                                    }
                                                    Err(error) => result.errors.push(format!(
                                                        "{}：{error}",
                                                        path.file_name()
                                                            .unwrap_or_default()
                                                            .to_string_lossy()
                                                    )),
                                                }
                                            }
                                        }
                                    }
                                    result
                                })
                                .await
                                .unwrap_or_else(|e| DropResult {
                                    snapshots: vec![],
                                    indices: vec![],
                                    errors: vec![format!("文件快照任务失败：{e}")],
                                });
                                let _ = channel.send(result);
                            });
                            Ok(())
                        }));
                    let mut value = 0;
                    unsafe {
                        core.add_WebMessageReceived(&handler, &mut value)?;
                    }
                    install_token.store(value, Ordering::SeqCst);
                    Ok(())
                })();
                let _ = ready_tx.send(result.map_err(|e| format!("文件拖入接口不可用：{e}")));
            })
            .map_err(|e| e.to_string())?;
        ready_rx.await.map_err(|e| e.to_string())??;
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
            if alive.swap(false, Ordering::SeqCst) {
                let _ = window.with_webview(move |webview| unsafe {
                    if let Ok(core) = webview.controller().CoreWebView2() {
                        let _ = core.remove_WebMessageReceived(token.load(Ordering::SeqCst));
                    }
                });
                let _ = timeout_channel.send(DropResult {
                    snapshots: vec![],
                    indices: vec![],
                    errors: vec![
                        "未收到原文件，拖入已取消；请重试或使用插入文件引用入口".to_string()
                    ],
                });
            }
        });
        Ok(())
    }
}

#[cfg(windows)]
fn read_string(
    read: impl FnOnce(*mut windows::core::PWSTR) -> windows::core::Result<()>,
) -> windows::core::Result<String> {
    let mut value = windows::core::PWSTR::null();
    read(&mut value)?;
    let owned = webview2_com::CoTaskMemPWSTR::from(value);
    Ok(owned.to_string())
}
