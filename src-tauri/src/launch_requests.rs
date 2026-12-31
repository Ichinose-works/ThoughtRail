use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use uuid::Uuid;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    id: String,
    arguments: Vec<String>,
    error: Option<String>,
    options: StartupWindowOptions,
    focused_window: bool,
}

#[derive(Default)]
pub struct LaunchRequests(Mutex<Vec<(String, LaunchRequest)>>);

#[derive(Default)]
pub struct RecentWindows(Mutex<Vec<String>>);

pub(crate) fn focus_order(app: &AppHandle) -> Vec<String> {
    app.state::<RecentWindows>().0.lock().map(|order| order.clone()).unwrap_or_default()
}

pub(crate) fn focused(app: &AppHandle, label: &str) {
    if let Ok(mut order) = app.state::<RecentWindows>().0.lock() {
        order.retain(|value| value != label);
        order.push(label.to_string());
    }
}

pub fn receive_repeat_launch(app: &AppHandle, arguments: Vec<String>) {
    let windows = app.webview_windows();
    let focused = windows
        .values()
        .find(|window| window.is_focused().unwrap_or(false));
    let recent = app
        .state::<RecentWindows>()
        .0
        .lock()
        .ok()
        .and_then(|order| {
            order
                .iter()
                .rev()
                .find_map(|label| windows.get(label).cloned())
        });
    let target = focused
        .or(recent.as_ref())
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next())
        .map(|window| window.label().to_string())
        .unwrap_or_else(|| "main".to_string());
    let parsed = crate::library_catalog::parse_startup_request(arguments.iter());
    let request = LaunchRequest {
        id: Uuid::now_v7().to_string(),
        focused_window: focused.is_some(),
        options: parsed
            .as_ref()
            .map(|request| request.options.clone())
            .unwrap_or_default(),
        error: parsed.err(),
        arguments,
    };
    if let Ok(mut pending) = app.state::<LaunchRequests>().0.lock() {
        pending.push((target.clone(), request));
    }
    // The command also drains requests that arrived before the editor mounted.
    let _ = app.emit_to(target, "thoughtrail-repeat-launch", ());
}

#[tauri::command]
pub fn take_launch_requests(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<LaunchRequest>, String> {
    let state = app.state::<LaunchRequests>();
    let mut pending = state
        .0
        .lock()
        .map_err(|_| "无法读取重复启动请求".to_string())?;
    let mut received = Vec::new();
    pending.retain(|(label, request)| {
        if label == window.label() {
            received.push(request.clone());
            false
        } else {
            true
        }
    });
    Ok(received)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StartupWindowOptions {
    pub new_document: bool,
    pub mode: Option<String>,
    pub sidebar: Option<String>,
    pub folder_path: Option<String>,
}
impl StartupWindowOptions {
    pub fn normalize_new_document(&mut self, implicit_new: bool) {
        self.new_document |= implicit_new;
        if self.new_document && self.mode.as_deref() == Some("flow") {
            self.mode = Some("quick".to_string());
        }
    }
}

#[tauri::command]
pub fn startup_window_options(window: WebviewWindow) -> Result<StartupWindowOptions, String> {
    let arguments = if window.label() == "main" {
        std::env::args().collect()
    } else {
        let mut arguments = vec!["ThoughtRail".to_string()];
        for (key, value) in window.url().map_err(|e| e.to_string())?.query_pairs() {
            match key.as_ref() {
                "startupMode" => arguments.push(format!("--mode={value}")),
                "startupSidebar" => arguments.push(format!("--sidebar={value}")),
                "startupFolderPath" => arguments.push(format!("--folder-path={value}")),
                "newDocument" if value == "1" => arguments.push("--new-document".to_string()),
                _ => {}
            }
        }
        arguments
    };
    Ok(crate::library_catalog::parse_startup_request(arguments)?.options)
}

pub(crate) fn validate_folder_path(path: &str) -> Result<(), String> {
    if path.len() > 4096
        || path.chars().any(char::is_control)
        || path
            .split('/')
            .any(|part| part.trim().is_empty() || matches!(part, "." | ".."))
    {
        return Err(
            "--folder-path 必须是以 / 分隔的库内普通文件夹名称，不得包含空层级、. 或 .."
                .to_string(),
        );
    }
    Ok(())
}

fn resolve_folder_path_at(root: &std::path::Path, path: &str) -> Result<String, String> {
    validate_folder_path(path)?;
    let mut connection = crate::storage::open_database(root)?;
    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let mut parent: Option<String> = None;
    for name in path.split('/') {
        let mut statement = transaction
            .prepare(
                "SELECT id FROM folders WHERE parent_id IS ?1 AND \
             (CASE WHEN id = 'inbox' THEN ?2 IN (?3, ?4) ELSE name = ?2 END)",
            )
            .map_err(|error| error.to_string())?;
        let ids = statement
            .query_map(rusqlite::params![parent, name, crate::language::UNSORTED[0], crate::language::UNSORTED[1]], |row| {
                row.get::<_, String>(0)
            })
            .map_err(|error| error.to_string())?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())?;
        parent = match ids.as_slice() {
            [id] => Some(id.clone()),
            [] => return Err(format!("库内普通文件夹路径不存在：{path}（未找到 {name}）")),
            _ => {
                return Err(format!(
                    "库内普通文件夹路径有歧义：{path}（{name} 存在同名项）"
                ))
            }
        };
    }
    parent.ok_or_else(|| "库内文件夹路径为空".to_string())
}

#[tauri::command]
pub async fn resolve_startup_folder(
    window: WebviewWindow,
    path: String,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<String, String> {
    crate::diagnostics::blocking_request(
        window,
        "resolve_startup_folder",
        diagnostic,
        move |root| resolve_folder_path_at(&root, &path),
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn folder_path_is_bound_to_one_library_and_never_creates_or_guesses() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("test.idea-vault");
        crate::storage::initialize_vault_at(&root).unwrap();
        let db = crate::storage::open_database(&root).unwrap();
        db.execute_batch(
            "INSERT INTO folders(id,parent_id,name,rank,created_at,updated_at) VALUES
            ('parent',NULL,'父文件夹','a1',1,1),('child','parent','子文件夹','a1',1,1),
            ('elsewhere',NULL,'子文件夹','a2',1,1);",
        )
        .unwrap();
        assert_eq!(
            resolve_folder_path_at(&root, "父文件夹/子文件夹").unwrap(),
            "child"
        );
        assert_eq!(resolve_folder_path_at(&root, "未整理").unwrap(), "inbox");
        assert!(resolve_folder_path_at(&root, "其他/子文件夹")
            .unwrap_err()
            .contains("不存在"));
        db.execute("INSERT INTO folders(id,parent_id,name,rank,created_at,updated_at) VALUES ('duplicate','parent','子文件夹','a2',1,1)", []).unwrap();
        assert!(resolve_folder_path_at(&root, "父文件夹/子文件夹")
            .unwrap_err()
            .contains("歧义"));
        let other = dir.path().join("other.idea-vault");
        crate::storage::initialize_vault_at(&other).unwrap();
        assert!(resolve_folder_path_at(&other, "父文件夹/子文件夹").is_err());
        for invalid in ["", "父//子", "/父", "父/", "../父", "父/."] {
            assert!(validate_folder_path(invalid).is_err());
        }
        assert_eq!(
            db.query_row("SELECT count(*) FROM folders", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            5
        );
    }
}
