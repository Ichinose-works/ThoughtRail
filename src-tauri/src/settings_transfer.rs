use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
};

use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;

use crate::storage::{inspect_existing_vault_at, now_millis, open_database};

const LIMIT: usize = 512 * 1024;
pub(crate) const MIGRATION: &str =
    "ALTER TABLE organization_control ADD COLUMN settings_import_id TEXT NOT NULL DEFAULT '';";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LibrarySettings {
    ordinary_document_sort: String,
    aggregate_document_sort: String,
    folders_first: bool,
    aggregate_capacity: i64,
    aggregate_root_sort: String,
    snapshot_limit_bytes: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryChange {
    expected: LibrarySettings,
    value: LibrarySettings,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SettingsSnapshot {
    settings: LibrarySettings,
    last_import_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderTarget {
    operation: String,
    folder_id: String,
    path: Vec<String>,
}

fn database_at(
    root: &Path,
    library_id: &str,
) -> Result<crate::diagnostics::DatabaseConnection, String> {
    if inspect_existing_vault_at(root)?.library_id != library_id {
        return Err("窗口已切换想法库，请在当前库重新预览。".into());
    }
    open_database(root)
}

fn settings(connection: &Connection) -> rusqlite::Result<LibrarySettings> {
    connection.query_row(
        "SELECT f.ordinary_document_sort, f.aggregate_document_sort, o.folders_first,
                a.capacity_limit, a.root_sort_mode, r.snapshot_limit_bytes
         FROM folder_creation_preferences f, organization_control o, aggregate_settings a, resource_preferences r
         WHERE f.singleton_id=1 AND o.singleton_id=1 AND a.singleton_id=1 AND r.singleton_id=1",
        [],
        |row| Ok(LibrarySettings {
            ordinary_document_sort: row.get(0)?,
            aggregate_document_sort: row.get(1)?,
            folders_first: row.get(2)?,
            aggregate_capacity: row.get(3)?,
            aggregate_root_sort: row.get(4)?,
            snapshot_limit_bytes: row.get(5)?,
        }),
    )
}

fn check_target(connection: &Connection, target: &FolderTarget) -> Result<(), String> {
    let sql = match target.operation.as_str() {
        "library" => "SELECT name, parent_id FROM folders WHERE id=?1",
        "aggregate" => "SELECT name, parent_id FROM aggregate_folders WHERE id=?1",
        _ => return Err("未知的文件夹类型。".into()),
    };
    if target.path.is_empty() || target.path.len() > 256 {
        return Err("目标文件夹路径无效。".into());
    }
    let changed = || "目标文件夹已经移动、更名或删除，请重新预览。".to_string();
    let mut id = Some(target.folder_id.clone());
    for segment in target.path.iter().rev() {
        let current = id.take().ok_or_else(changed)?;
        let (stored_name, parent): (String, Option<String>) = connection
            .query_row(sql, [&current], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|_| changed())?;
        let name = if target.operation == "library" && current == "inbox" {
            "未整理"
        } else {
            &stored_name
        };
        if name != segment {
            return Err(changed());
        }
        id = parent;
    }
    if id.is_some() {
        return Err(changed());
    }
    Ok(())
}

fn apply(
    connection: &mut Connection,
    request_id: &str,
    change: Option<LibraryChange>,
    targets: &[FolderTarget],
) -> Result<(), String> {
    uuid::Uuid::parse_str(request_id).map_err(|_| "导入请求标识无效。")?;
    let db_error = |error: rusqlite::Error| format!("无法应用库设置：{error}");
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(db_error)?;
    if targets.len() > 256 {
        return Err("文件夹快捷键过多。".into());
    }
    for target in targets {
        check_target(&tx, target)?;
    }
    if let Some(change) = change {
        if settings(&tx).map_err(db_error)? != change.expected {
            return Err("预览后库设置已变化，请重新预览。".into());
        }
        let value = change.value;
        if ![
            &value.ordinary_document_sort,
            &value.aggregate_document_sort,
            &value.aggregate_root_sort,
        ]
        .iter()
        .all(|sort| matches!(sort.as_str(), "manual" | "created" | "updated" | "title"))
            || !(1..=10_000).contains(&value.aggregate_capacity)
            || !(1_048_576..=4_294_967_296).contains(&value.snapshot_limit_bytes)
        {
            return Err("导入的库设置超出允许范围。".into());
        }
        if value != change.expected {
            tx.execute("UPDATE folder_creation_preferences SET ordinary_document_sort=?1, aggregate_document_sort=?2 WHERE singleton_id=1",
                params![value.ordinary_document_sort, value.aggregate_document_sort]).map_err(db_error)?;
            tx.execute("UPDATE organization_control SET folders_first=?1, generation=generation+1 WHERE singleton_id=1",
                [value.folders_first]).map_err(db_error)?;
            tx.execute("UPDATE aggregate_settings SET capacity_limit=?1, root_sort_mode=?2, updated_at=?3 WHERE singleton_id=1",
                params![value.aggregate_capacity, value.aggregate_root_sort, now_millis()?]).map_err(db_error)?;
            tx.execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=?1 WHERE singleton_id=1",
                [value.snapshot_limit_bytes],
            )
            .map_err(db_error)?;
        }
    }
    tx.execute(
        "UPDATE organization_control SET settings_import_id=?1 WHERE singleton_id=1",
        [request_id],
    )
    .map_err(db_error)?;
    tx.commit().map_err(db_error)
}

#[tauri::command]
pub(crate) async fn read_portable_library_settings(
    window: WebviewWindow,
    library_id: String,
) -> Result<SettingsSnapshot, String> {
    crate::diagnostics::blocking(window, "read_portable_library_settings", move |root| {
        let mut db = database_at(&root, &library_id)?;
        let error = |e| format!("无法读取库设置：{e}");
        let tx = db.transaction().map_err(error)?;
        let settings = settings(&tx).map_err(error)?;
        let last_import_id = tx
            .query_row(
                "SELECT settings_import_id FROM organization_control WHERE singleton_id=1",
                [],
                |row| row.get(0),
            )
            .map_err(error)?;
        Ok(SettingsSnapshot {
            settings,
            last_import_id,
        })
    })
    .await
}

#[tauri::command]
pub(crate) async fn apply_portable_library_settings(
    window: WebviewWindow,
    library_id: String,
    request_id: String,
    change: Option<LibraryChange>,
    targets: Vec<FolderTarget>,
) -> Result<(), String> {
    crate::diagnostics::blocking(window, "apply_portable_library_settings", move |root| {
        let mut db = database_at(&root, &library_id)?;
        apply(&mut db, &request_id, change, &targets)
    })
    .await
}

#[tauri::command]
pub(crate) async fn finish_library_settings_import(
    window: WebviewWindow,
    library_id: String,
    request_id: String,
) -> Result<(), String> {
    crate::diagnostics::blocking(window, "finish_library_settings_import", move |root| {
        database_at(&root, &library_id)?.execute(
            "UPDATE organization_control SET settings_import_id='' WHERE singleton_id=1 AND settings_import_id=?1", [request_id],
        ).map_err(|e| format!("无法清理导入回执：{e}"))?;
        Ok(())
    }).await
}

fn validate_file(text: &str) -> Result<(), String> {
    if text.len() > LIMIT {
        return Err("库设置文件超过 512 KiB。".into());
    }
    let file: serde_json::Value =
        serde_json::from_str(text).map_err(|_| "库设置文件不是有效的 UTF-8 JSON。")?;
    if file["format"] != "thoughtrail-library-settings"
        || file["version"] != 1
        || !file["sections"].is_object()
    {
        return Err("此文件不是受支持的 ThoughtRail 库设置文件。".into());
    }
    Ok(())
}

fn read_file(path: &Path) -> Result<String, String> {
    let file = File::open(path).map_err(|e| format!("无法打开库设置文件：{e}"))?;
    let mut text = String::new();
    file.take((LIMIT + 1) as u64)
        .read_to_string(&mut text)
        .map_err(|e| format!("无法读取 UTF-8 库设置文件：{e}"))?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    validate_file(text)?;
    Ok(text.to_owned())
}

fn save_file(mut path: PathBuf, contents: &str) -> Result<(), String> {
    validate_file(contents)?;
    if path.extension().is_none() {
        path.set_extension("json");
    }
    if !path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("json"))
    {
        return Err("请选择扩展名为 .json 的库设置文件。".into());
    }
    if path.exists() && read_file(&path).is_err() {
        return Err("目标已被其他文件使用，请另选名称。".into());
    }
    crate::transfer::write_atomic_file(&path, contents.as_bytes(), "库设置")
}

#[tauri::command]
pub(crate) async fn choose_library_settings_file(
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    crate::diagnostics::blocking(window.clone(), "choose_library_settings_file", move |_| {
        let path = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(crate::language::pick("导入库设置", "Import library settings"))
            .add_filter(crate::language::pick("库设置 JSON", "Library settings JSON"), &["json"])
            .pick_file();
        path.as_deref().map(read_file).transpose()
    })
    .await
}

#[tauri::command]
pub(crate) async fn save_library_settings_file(
    window: WebviewWindow,
    library_id: String,
    contents: String,
) -> Result<bool, String> {
    crate::diagnostics::blocking(window.clone(), "save_library_settings_file", move |root| {
        if inspect_existing_vault_at(&root)?.library_id != library_id {
            return Err("窗口已切换想法库，请在当前库重新导出。".into());
        }
        validate_file(&contents)?;
        let Some(path) = rfd::FileDialog::new()
            .set_parent(&window)
            .set_title(crate::language::pick("导出库设置", "Export library settings"))
            .set_file_name(crate::language::pick("ThoughtRail 库设置.json", "ThoughtRail library settings.json"))
            .add_filter(crate::language::pick("库设置 JSON", "Library settings JSON"), &["json"])
            .save_file()
        else {
            return Ok(false);
        };
        save_file(path, &contents)?;
        Ok(true)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_round_trip_atomically_and_existing_unrelated_json_is_preserved() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("库设置.json");
        let payload = r##"{"format":"thoughtrail-library-settings","version":1,"sections":{"theme":{"bodyColor":"#111111"}}}"##;
        save_file(path.clone(), payload).unwrap();
        assert_eq!(read_file(&path).unwrap(), payload);
        let replacement = payload.replace("#111111", "#222222");
        save_file(path.clone(), &replacement).unwrap();
        assert_eq!(read_file(&path).unwrap(), replacement);
        let other = directory.path().join("manifest.json");
        std::fs::write(&other, b"{}").unwrap();
        assert!(save_file(other.clone(), payload).is_err());
        assert_eq!(std::fs::read(other).unwrap(), b"{}");
        assert!(save_file(directory.path().join("vault.sqlite3"), payload).is_err());
        std::fs::write(&path, "x".repeat(LIMIT + 1)).unwrap();
        assert!(read_file(&path).is_err());
    }

    #[test]
    fn bound_vault_commit_checks_stale_previews_and_folder_paths_before_updating_every_setting() {
        let directory = tempfile::tempdir().unwrap();
        let info = crate::storage::initialize_vault_at(directory.path()).unwrap();
        assert!(database_at(directory.path(), "different-library").is_err());
        let mut database = database_at(directory.path(), &info.vault_id).unwrap();
        let before = settings(&database).unwrap();
        let id = uuid::Uuid::now_v7().to_string();
        let receipt = |db: &Connection| -> String {
            db.query_row(
                "SELECT settings_import_id FROM organization_control WHERE singleton_id=1",
                [],
                |r| r.get(0),
            )
            .unwrap()
        };
        let mut next = before.clone();
        next.ordinary_document_sort = "title".into();
        next.folders_first = !before.folders_first;
        next.aggregate_capacity = 31;
        next.snapshot_limit_bytes *= 2;
        let change = || {
            Some(LibraryChange {
                expected: before.clone(),
                value: next.clone(),
            })
        };
        let target = |name: &str| FolderTarget {
            operation: "library".into(),
            folder_id: "inbox".into(),
            path: vec![name.into()],
        };
        assert!(apply(&mut database, &id, change(), &[target("另一个文件夹")]).is_err());
        assert_eq!(settings(&database).unwrap(), before);
        assert_eq!(receipt(&database), "");
        apply(&mut database, &id, change(), &[target("未整理")]).unwrap();
        assert_eq!(settings(&database).unwrap(), next);
        assert_eq!(receipt(&database), id);
        let stale_id = uuid::Uuid::now_v7().to_string();
        assert!(apply(&mut database, &stale_id, change(), &[]).is_err());
        assert_eq!(receipt(&database), id);
        let mut bad = next.clone();
        bad.snapshot_limit_bytes = 1048575;
        assert!(apply(
            &mut database,
            &stale_id,
            Some(LibraryChange {
                expected: next.clone(),
                value: bad
            }),
            &[]
        )
        .is_err());
        assert_eq!(settings(&database).unwrap(), next);
        assert_eq!(receipt(&database), id);
        apply(&mut database, &stale_id, None, &[]).unwrap();
        assert_eq!(receipt(&database), stale_id);
    }
}
