use crate::storage::{bound_vault_path, now_millis, open_database};
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::WebviewWindow;
use uuid::Uuid;

pub(crate) const URI_PREFIX: &str = "thoughtrail-file://";
pub(crate) const MIGRATION_27: &str = r#"
CREATE TABLE IF NOT EXISTS file_snapshot_states (
    snapshot_id TEXT PRIMARY KEY REFERENCES file_snapshots(id) ON DELETE CASCADE,
    state TEXT NOT NULL CHECK(state IN ('pathOnly','released')),
    changed_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_preferences (
    singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1),
    snapshot_limit_bytes INTEGER NOT NULL CHECK(snapshot_limit_bytes > 0)
);
INSERT OR IGNORE INTO resource_preferences VALUES (1,67108864);
CREATE TABLE IF NOT EXISTS resource_cleanup_pending (resource_id TEXT PRIMARY KEY, relative_path TEXT NOT NULL);
"#;
pub(crate) const MIGRATION_24: &str = r#"
CREATE TABLE file_snapshots (
    id TEXT PRIMARY KEY,
    source_path TEXT NOT NULL,
    file_name TEXT NOT NULL,
    relative_path TEXT NOT NULL UNIQUE,
    sha256 TEXT NOT NULL CHECK(length(sha256) = 64),
    size_bytes INTEGER NOT NULL CHECK(size_bytes >= 0),
    created_at INTEGER NOT NULL
);
CREATE TABLE document_file_snapshots (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    snapshot_id TEXT NOT NULL REFERENCES file_snapshots(id) ON DELETE CASCADE,
    PRIMARY KEY(document_id, snapshot_id)
);
CREATE INDEX document_file_snapshots_resource_idx ON document_file_snapshots(snapshot_id, document_id);
"#;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileSnapshot {
    pub id: String,
    pub source_path: String,
    pub file_name: String,
    pub relative_path: String,
    pub sha256: String,
    pub size_bytes: i64,
    pub created_at: i64,
    pub content_state: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourcePreferences {
    pub snapshot_limit_bytes: u64,
}

#[tauri::command]
pub async fn get_resource_preferences(
    window: WebviewWindow,
) -> Result<ResourcePreferences, String> {
    crate::diagnostics::blocking(window, "resources.preferences", |path| {
        resource_preferences_at(&path)
    })
    .await
}

fn resource_preferences_at(path: &Path) -> Result<ResourcePreferences, String> {
    let value = open_database(path)?
        .query_row(
            "SELECT snapshot_limit_bytes FROM resource_preferences WHERE singleton_id=1",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map_err(|e| format!("无法读取文件快照阈值：{e}"))?;
    Ok(ResourcePreferences {
        snapshot_limit_bytes: value as u64,
    })
}

#[tauri::command]
pub async fn set_resource_preferences(
    window: WebviewWindow,
    input: ResourcePreferences,
) -> Result<ResourcePreferences, String> {
    if !(1_048_576..=4_294_967_296).contains(&input.snapshot_limit_bytes) {
        return Err("文件快照阈值须为 1～4096 MiB".into());
    }
    crate::diagnostics::blocking(window, "resources.preferences", move |path| {
        open_database(&path)?
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=?1 WHERE singleton_id=1",
                [input.snapshot_limit_bytes as i64],
            )
            .map_err(|e| format!("无法保存文件快照阈值：{e}"))?;
        resource_preferences_at(&path)
    })
    .await
}

pub(crate) fn content_state(connection: &Connection, id: &str) -> Result<String, String> {
    let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_snapshot_states')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    if !exists {
        return Ok("snapshot".into());
    }
    Ok(connection
        .query_row(
            "SELECT state FROM file_snapshot_states WHERE snapshot_id=?1",
            [id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| format!("无法读取文件资源状态：{e}"))?
        .unwrap_or_else(|| "snapshot".into()))
}

#[derive(Deserialize)]
pub struct SnapshotInput {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSnapshotInput {
    id: String,
    snapshot: bool,
}

pub(crate) fn references(body: &str) -> Vec<crate::asset::AssetMarkdownReference> {
    let mut found = Vec::new();
    for (from, _) in body.match_indices(URI_PREFIX) {
        let Some(id) = body.get(from + URI_PREFIX.len()..from + URI_PREFIX.len() + 36) else {
            continue;
        };
        let to = from + URI_PREFIX.len() + 36;
        if !body[..from].ends_with("](")
            || !body[to..].starts_with(')')
            || Uuid::parse_str(id).is_err()
        {
            continue;
        }
        // The shared link shape preserves UTF-8 byte offsets for export rewriting.
        found.push(crate::asset::AssetMarkdownReference {
            asset_id: id.to_owned(),
            alt: String::new(),
            url_from: from,
            url_to: to,
        });
    }
    found
}

pub(crate) fn sync_links(
    transaction: &Transaction<'_>,
    document_id: &str,
    body: &str,
) -> Result<(), String> {
    transaction
        .execute(
            "DELETE FROM document_file_snapshots WHERE document_id=?1",
            [document_id],
        )
        .map_err(|error| format!("无法刷新文件快照关联：{error}"))?;
    for item in references(body) {
        transaction.execute("INSERT OR IGNORE INTO document_file_snapshots(document_id,snapshot_id) SELECT ?1,id FROM file_snapshots WHERE id=?2",
            params![document_id, item.asset_id]).map_err(|error| format!("无法记录文件快照关联：{error}"))?;
    }
    Ok(())
}

pub(crate) fn get_at(vault: &Path, id: &str) -> Result<FileSnapshot, String> {
    Uuid::parse_str(id).map_err(|_| "文件快照 UUID 无效".to_string())?;
    let connection = open_database(vault)?;
    let state = content_state(&connection, id)?;
    connection.query_row("SELECT id,source_path,file_name,relative_path,sha256,size_bytes,created_at FROM file_snapshots WHERE id=?1", [id],
        |row| Ok(FileSnapshot { id: row.get(0)?, source_path: row.get(1)?, file_name: row.get(2)?, relative_path: row.get(3)?,
            sha256: row.get(4)?, size_bytes: row.get(5)?, created_at: row.get(6)?, content_state: state.clone() }))
        .optional().map_err(|error| format!("无法读取文件快照：{error}"))?
        .ok_or_else(|| "文件快照不在当前想法库中".to_string())
}

fn public_snapshot_at(vault: &Path, id: &str) -> Result<FileSnapshot, String> {
    let connection = open_database(vault)?;
    if !crate::resource_maintenance::public_resource(&connection, "file", id)? {
        return Err("文件快照不在当前想法库中".into());
    }
    get_at(vault, id)
}

fn checked_path(vault: &Path, snapshot: &FileSnapshot) -> Result<PathBuf, String> {
    if snapshot.relative_path != format!("assets/files/{}.bin", snapshot.id) {
        return Err("文件快照资源路径无效".to_string());
    }
    let path = crate::asset::checked_asset_path(vault, &snapshot.relative_path)?;
    let root = fs::canonicalize(vault).map_err(|error| format!("无法检查想法库路径：{error}"))?;
    // Missing bytes must not block an explicit document deletion. Resolve the
    // nearest existing ancestor so path containment still holds; opening and
    // exporting separately require the complete file in verify_at.
    let mut existing = path.as_path();
    let resolved = loop {
        match fs::canonicalize(existing) {
            Ok(resolved) => break resolved,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                existing = existing
                    .parent()
                    .ok_or_else(|| "文件快照资源路径无效".to_string())?;
            }
            Err(error) => return Err(format!("文件快照不可访问：{error}")),
        }
    };
    if !resolved.starts_with(root.join("assets")) {
        return Err("文件快照越出想法库资源目录".to_string());
    }
    Ok(path)
}

pub(crate) fn hash_file(file: &mut File) -> Result<(u64, String), String> {
    let mut buffer = [0_u8; 64 * 1024];
    let mut hash = Sha256::new();
    let mut size = 0;
    loop {
        let count = file
            .read(&mut buffer)
            .map_err(|error| format!("无法读取文件内容：{error}"))?;
        if count == 0 {
            break;
        }
        hash.update(&buffer[..count]);
        size += count as u64;
    }
    Ok((size, format!("{:x}", hash.finalize())))
}

pub(crate) fn export_copy(source: &Path, target: &Path, expected_hash: &str) -> Result<(), String> {
    if target.exists() {
        let (_, hash) = hash_file(
            &mut File::open(target).map_err(|error| format!("无法核对导出资源：{error}"))?,
        )?;
        return if hash == expected_hash {
            Ok(())
        } else {
            Err("导出目录已有不同内容的资源，未覆盖".to_string())
        };
    }
    let parent = target
        .parent()
        .ok_or_else(|| "导出资源目录无效".to_string())?;
    let temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|error| format!("无法创建导出资源：{error}"))?;
    fs::copy(source, temporary.path()).map_err(|error| format!("无法完整导出资源：{error}"))?;
    let (_, hash) = hash_file(
        &mut File::open(temporary.path()).map_err(|error| format!("无法复核导出资源：{error}"))?,
    )?;
    if hash != expected_hash {
        return Err("导出资源复制后校验失败".to_string());
    }
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("导出资源未能落盘：{error}"))?;
    temporary
        .persist_noclobber(target)
        .map_err(|error| format!("导出资源目标已变化，未覆盖：{}", error.error))?;
    Ok(())
}

pub(crate) fn verify_at(vault: &Path, snapshot: &FileSnapshot) -> Result<PathBuf, String> {
    if snapshot.content_state != "snapshot" {
        return Err("仅链接原文件；库内没有可用快照内容".into());
    }
    let path = checked_path(vault, snapshot)?;
    let mut file = File::open(&path).map_err(|error| format!("文件快照不可访问：{error}"))?;
    let (size, hash) = hash_file(&mut file)?;
    if size as i64 != snapshot.size_bytes || hash != snapshot.sha256 {
        return Err("文件快照校验失败，未使用损坏资源".to_string());
    }
    Ok(path)
}

pub(crate) fn import_at(vault: &Path, source: &Path) -> Result<FileSnapshot, String> {
    import_source_at(vault, source, false)
}

fn import_source_at(vault: &Path, source: &Path, managed: bool) -> Result<FileSnapshot, String> {
    let gate = crate::resource_maintenance::gate(vault)?;
    let _guard = gate.read().map_err(|_| "无法保护文件导入")?;
    import_source_while_locked(vault, source, managed)
}

fn import_source_while_locked(vault: &Path, source: &Path, managed: bool) -> Result<FileSnapshot, String> {
    let source = fs::canonicalize(source).map_err(|error| format!("源文件不可访问：{error}"))?;
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // Keep the full copy stable. An existing writer must save/close before retrying.
        options.share_mode(1); // FILE_SHARE_READ
    }
    let mut original = options
        .open(&source)
        .map_err(|error| format!("源文件不可访问或正在写入，请保存并关闭源文件后重试：{error}"))?;
    let before = original
        .metadata()
        .map_err(|error| format!("无法读取源文件信息：{error}"))?;
    if !before.is_file() {
        return Err("请选择一个本地文件".to_string());
    }
    let file_name = source
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .ok_or_else(|| "源文件名无法表示".to_string())?
        .to_owned();
    // Decide from metadata before creating any temporary copy or hashing bytes.
    if before.len() > resource_preferences_at(vault)?.snapshot_limit_bytes {
        if managed {
            return Err("附件文本超过当前库的快照大小限制".into());
        }
        let snapshot = FileSnapshot {
            id: Uuid::now_v7().to_string(),
            source_path: source.to_string_lossy().into_owned(),
            file_name,
            relative_path: String::new(),
            sha256: "0".repeat(64),
            size_bytes: i64::try_from(before.len()).map_err(|_| "文件过大")?,
            created_at: now_millis()?,
            content_state: "pathOnly".into(),
        };
        return persist_path_reference(vault, snapshot);
    }
    let root = fs::canonicalize(vault).map_err(|error| format!("无法检查想法库路径：{error}"))?;
    let assets = fs::canonicalize(root.join("assets"))
        .map_err(|error| format!("无法检查资源目录：{error}"))?;
    if !assets.starts_with(root.join("assets")) {
        return Err("资源目录越出想法库，未写入".to_string());
    }
    let directory = assets.join("files");
    fs::create_dir_all(&directory).map_err(|error| format!("无法创建文件快照目录：{error}"))?;
    let directory =
        fs::canonicalize(directory).map_err(|error| format!("无法检查文件快照目录：{error}"))?;
    if !directory.starts_with(root.join("assets")) {
        return Err("文件快照目录越出想法库，未写入".to_string());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(&directory)
        .map_err(|error| format!("无法创建文件快照：{error}"))?;
    let mut hash = Sha256::new();
    let mut size = 0_u64;
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let count = original
            .read(&mut buffer)
            .map_err(|error| format!("源文件未能完整读取：{error}"))?;
        if count == 0 {
            break;
        }
        temporary
            .write_all(&buffer[..count])
            .map_err(|error| format!("文件快照未能完整写入：{error}"))?;
        hash.update(&buffer[..count]);
        size += count as u64;
    }
    let after = original
        .metadata()
        .map_err(|error| format!("无法复核源文件：{error}"))?;
    if size != before.len()
        || before.len() != after.len()
        || before.modified().ok() != after.modified().ok()
    {
        return Err("复制期间源文件发生变化，请保存源文件后重试".to_string());
    }
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("文件快照未能同步到磁盘：{error}"))?;
    let id = Uuid::now_v7().to_string();
    let relative_path = format!("assets/files/{id}.bin");
    let snapshot = FileSnapshot {
        id,
        source_path: if managed {
            String::new()
        } else {
            source.to_string_lossy().into_owned()
        },
        file_name,
        relative_path,
        sha256: format!("{:x}", hash.finalize()),
        size_bytes: i64::try_from(size).map_err(|_| "文件过大".to_string())?,
        created_at: now_millis()?,
        content_state: "snapshot".into(),
    };
    let path = root.join(&snapshot.relative_path);
    temporary
        .persist_noclobber(&path)
        .map_err(|error| format!("文件快照未能安全写入：{}", error.error))?;
    let result = (|| {
        let connection = open_database(vault)?;
        connection.execute("INSERT INTO file_snapshots(id,source_path,file_name,relative_path,sha256,size_bytes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
            params![snapshot.id, snapshot.source_path, snapshot.file_name, snapshot.relative_path, snapshot.sha256, snapshot.size_bytes, snapshot.created_at])
            .map_err(|error| format!("文件快照未能登记：{error}"))?;
        crate::resource_maintenance::pin_import(vault, &snapshot.id)?;
        Ok(snapshot)
    })();
    if result.is_err() {
        let _ = fs::remove_file(path);
    } // Only this call's new UUID file.
    result
}

fn persist_path_reference(
    vault: &Path,
    mut snapshot: FileSnapshot,
) -> Result<FileSnapshot, String> {
    snapshot.relative_path = format!("assets/files/{}.bin", snapshot.id);
    let mut connection = open_database(vault)?;
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    tx.execute("INSERT INTO file_snapshots(id,source_path,file_name,relative_path,sha256,size_bytes,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)", params![snapshot.id,snapshot.source_path,snapshot.file_name,snapshot.relative_path,snapshot.sha256,snapshot.size_bytes,snapshot.created_at]).map_err(|e| format!("无法保存文件路径引用：{e}"))?;
    tx.execute(
        "INSERT INTO file_snapshot_states VALUES(?1,'pathOnly',?2)",
        params![snapshot.id, snapshot.created_at],
    )
    .map_err(|e| e.to_string())?;
    tx.commit()
        .map_err(|e| format!("无法提交文件路径引用：{e}"))?;
    crate::resource_maintenance::pin_import(vault, &snapshot.id)?;
    Ok(snapshot)
}

pub(crate) fn prepare_temporary_copy(
    vault: &Path,
    snapshot: &FileSnapshot,
) -> Result<(tempfile::TempDir, PathBuf), String> {
    let source = verify_at(vault, snapshot)?;
    let name = Path::new(&snapshot.file_name);
    if name.components().count() != 1
        || name.file_name().and_then(|s| s.to_str()) != Some(&snapshot.file_name)
        || snapshot.file_name.contains([':', '\\', '/'])
    {
        return Err("快照文件名无效".to_string());
    }
    let directory = tempfile::Builder::new()
        .prefix(crate::language::pick("ThoughtRail-文件快照-", "ThoughtRail-snapshot-"))
        .tempdir()
        .map_err(|error| format!("无法创建快照临时目录：{error}"))?;
    let copy = directory.path().join(name);
    fs::copy(&source, &copy).map_err(|error| format!("无法完整复制文件快照：{error}"))?;
    let (size, hash) =
        hash_file(&mut File::open(&copy).map_err(|error| format!("无法复核临时副本：{error}"))?)?;
    if size as i64 != snapshot.size_bytes || hash != snapshot.sha256 {
        return Err("快照临时副本校验失败".to_string());
    }
    Ok((directory, copy))
}

pub(crate) fn open_default(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let path: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        let operation: Vec<u16> = "open".encode_utf16().chain(Some(0)).collect();
        // No shell command or arguments: only an already checked file path.
        let result = unsafe {
            windows_sys::Win32::UI::Shell::ShellExecuteW(
                std::ptr::null_mut(),
                operation.as_ptr(),
                path.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL,
            )
        } as isize;
        if result <= 32 {
            return Err(format!(
                "Windows 默认程序未能打开文件（{result}），请检查文件关联"
            ));
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("当前仅支持 Windows 默认程序打开文件".to_string())
    }
}

fn accessible_original(snapshot: &FileSnapshot) -> Result<Option<PathBuf>, String> {
    if snapshot.source_path.is_empty() {
        return Ok(None);
    }
    let path = Path::new(&snapshot.source_path);
    if !path.is_absolute() {
        return Err("原文件路径无效".into());
    }
    match fs::metadata(path) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(format!("原文件暂时不可访问，未改用快照：{error}")),
        Ok(info) if !info.is_file() => Err("原文件路径不再是普通文件，未改用快照".into()),
        Ok(_) => {
            File::open(path).map_err(|error| format!("原文件无法读取，未改用快照：{error}"))?;
            Ok(Some(path.to_owned()))
        }
    }
}

fn prepare_clipboard_copy(
    vault: &Path,
    snapshot: &FileSnapshot,
) -> Result<(PathBuf, Option<tempfile::TempDir>, bool), String> {
    if let Some(path) = accessible_original(snapshot)? {
        let resolved =
            fs::canonicalize(&path).map_err(|error| format!("无法检查原文件：{error}"))?;
        let assets = fs::canonicalize(vault.join("assets"))
            .map_err(|error| format!("无法检查库内资源：{error}"))?;
        if !resolved.starts_with(assets) {
            return Ok((path, None, false));
        }
    }
    let (directory, copy) = prepare_temporary_copy(vault, snapshot)?;
    Ok((copy, Some(directory), true))
}

#[tauri::command]
pub async fn copy_file_snapshot(
    window: WebviewWindow,
    input: SnapshotInput,
) -> Result<bool, String> {
    let vault = bound_vault_path(&window)?;
    #[cfg(windows)]
    let owner = window
        .hwnd()
        .map_err(|error| format!("无法取得所属窗口：{error}"))?
        .0 as usize;
    #[cfg(not(windows))]
    let owner = 0;
    tauri::async_runtime::spawn_blocking(move || {
        let gate = crate::resource_maintenance::gate(&vault)?;
        let _guard = gate.read().map_err(|_| "无法保护文件复制")?;
        let snapshot = public_snapshot_at(&vault, &input.id)?;
        let (path, temporary, copied_snapshot) = prepare_clipboard_copy(&vault, &snapshot)?;
        crate::windows_files::copy_file(&path, owner)?;
        // Explorer may paste after the application closes. Never publish the immutable library path.
        if let Some(directory) = temporary {
            let _ = directory.keep();
        }
        Ok(copied_snapshot)
    })
    .await
    .map_err(|error| format!("复制文件未完成：{error}"))?
}

#[tauri::command]
pub async fn reveal_file_snapshot(
    window: WebviewWindow,
    input: SnapshotInput,
) -> Result<(), String> {
    let vault = bound_vault_path(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let gate = crate::resource_maintenance::gate(&vault)?;
        let _guard = gate.read().map_err(|_| "无法保护文件定位")?;
        let snapshot = public_snapshot_at(&vault, &input.id)?;
        let path = accessible_original(&snapshot)?
            .ok_or_else(|| "原文件已不存在，无法定位；可明确打开快照".to_string())?;
        crate::windows_files::reveal_file(&path)
    })
    .await
    .map_err(|error| format!("定位文件未完成：{error}"))?
}

#[tauri::command]
pub async fn create_text_attachment(
    window: WebviewWindow,
    text: String,
    extension: String,
) -> Result<FileSnapshot, String> {
    let vault = bound_vault_path(&window)?;
    if !matches!(extension.as_str(), "txt" | "md")
        || text.is_empty()
        || text.len() > 16 * 1024 * 1024
    {
        return Err("需要 1 字节至 16 MiB 的文本和 TXT 或 Markdown 格式".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let temporary = tempfile::tempdir().map_err(|e| e.to_string())?;
        let path = temporary
            .path()
            .join(format!("{}-{}.{}", crate::language::pick("粘贴文本", "Pasted text"), now_millis()?, extension));
        fs::write(&path, text.as_bytes()).map_err(|e| e.to_string())?;
        import_source_at(&vault, &path, true)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_file_snapshot(window: WebviewWindow) -> Result<Option<FileSnapshot>, String> {
    let vault = bound_vault_path(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let Some(path) = rfd::FileDialog::new()
            .set_title(crate::language::pick("插入文件引用与完整快照", "Insert a file reference with a full snapshot"))
            .set_parent(&window)
            .pick_file()
        else {
            return Ok(None);
        };
        import_at(&vault, &path).map(Some)
    })
    .await
    .map_err(|error| format!("文件快照任务未完成：{error}"))?
}

#[tauri::command]
pub async fn get_file_snapshot(
    window: WebviewWindow,
    input: SnapshotInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FileSnapshot, String> {
    crate::diagnostics::blocking_request(window, "get_file_snapshot", diagnostic, move |root| {
        let vault = root;
        let gate = crate::resource_maintenance::gate(&vault)?;
        let _guard = gate.read().map_err(|_| "无法保护编辑文件引用")?;
        let snapshot = public_snapshot_at(&vault, &input.id)?;
        crate::resource_maintenance::pin_import(&vault, &input.id)?;
        Ok(snapshot)
    })
    .await
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SnapshotComparison {
    Equal,
    Changed,
    Unavailable { reason: String },
}

fn compare_at(vault: &Path, id: &str) -> SnapshotComparison {
    let checked = (|| -> Result<bool, String> {
        let snapshot = public_snapshot_at(vault, id)?;
        verify_at(vault, &snapshot)?;
        let source = Path::new(&snapshot.source_path);
        if !source.is_absolute() {
            return Err("源文件路径无效".to_string());
        }
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            options.share_mode(1);
        }
        let mut file = options
            .open(source)
            .map_err(|error| format!("原文件不可访问或正在写入：{error}"))?;
        let before = file.metadata().map_err(|error| error.to_string())?;
        if !before.is_file() {
            return Err("原路径不是普通文件".to_string());
        }
        let (size, hash) = hash_file(&mut file)?;
        let after = file.metadata().map_err(|error| error.to_string())?;
        if size != before.len()
            || before.len() != after.len()
            || before.modified().ok() != after.modified().ok()
        {
            return Err("检查期间原文件发生变化，请稍后重新检查".to_string());
        }
        Ok(size as i64 == snapshot.size_bytes && hash == snapshot.sha256)
    })();
    match checked {
        Ok(true) => SnapshotComparison::Equal,
        Ok(false) => SnapshotComparison::Changed,
        Err(reason) => SnapshotComparison::Unavailable { reason },
    }
}

#[tauri::command]
pub async fn compare_file_snapshot(
    window: WebviewWindow,
    input: SnapshotInput,
) -> Result<SnapshotComparison, String> {
    let vault = bound_vault_path(&window)?;
    tauri::async_runtime::spawn_blocking(move || compare_at(&vault, &input.id))
        .await
        .map_err(|error| format!("文件比对未完成：{error}"))
}

#[tauri::command]
pub async fn update_file_snapshot(
    window: WebviewWindow,
    input: SnapshotInput,
) -> Result<FileSnapshot, String> {
    let vault = bound_vault_path(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let gate = crate::resource_maintenance::gate(&vault)?;
        let _guard = gate.read().map_err(|_| "无法保护文件更新")?;
        let previous = public_snapshot_at(&vault, &input.id)?;
        if previous.content_state != "snapshot" {
            return Err("该引用仅链接原文件，不提供快照更新".into());
        }
        import_source_while_locked(&vault, Path::new(&previous.source_path), false)
    })
    .await
    .map_err(|error| format!("文件快照更新未完成：{error}"))?
}

#[tauri::command]
pub async fn open_file_snapshot(
    window: WebviewWindow,
    input: OpenSnapshotInput,
) -> Result<(), String> {
    let vault = bound_vault_path(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        let gate = crate::resource_maintenance::gate(&vault)?;
        let _guard = gate.read().map_err(|_| "无法保护文件打开")?;
        let snapshot = public_snapshot_at(&vault, &input.id)?;
        if input.snapshot || snapshot.source_path.is_empty() {
            let (temporary, copy) = prepare_temporary_copy(&vault, &snapshot)?;
            open_default(&copy)?;
            // The external program can outlive ThoughtRail. Keep its working copy in the OS temp directory.
            let _ = temporary.keep();
        } else {
            let path = accessible_original(&snapshot)?.ok_or_else(|| {
                if snapshot.content_state == "snapshot" {
                    "原文件不存在；可明确打开库内快照".to_string()
                } else {
                    "原文件不存在；该引用仅保存路径，没有快照内容".to_string()
                }
            })?;
            open_default(&path)?;
        }
        Ok(())
    })
    .await
    .map_err(|error| format!("打开文件未完成：{error}"))?
}

pub(crate) fn resource_rows(connection: &Connection) -> Result<Vec<(String, String, i64)>, String> {
    let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_snapshots')", [], |row| row.get(0))
        .map_err(|error| format!("无法检查文件快照表：{error}"))?;
    if !exists {
        return Ok(Vec::new());
    }
    let states: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_snapshot_states')", [], |r| r.get(0)).map_err(|e| e.to_string())?;
    let mut statement = connection
        .prepare(if states { "SELECT relative_path,sha256,size_bytes FROM file_snapshots WHERE id NOT IN (SELECT snapshot_id FROM file_snapshot_states)" } else { "SELECT relative_path,sha256,size_bytes FROM file_snapshots" })
        .map_err(|error| format!("无法检查文件快照清单：{error}"))?;
    let rows = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .map_err(|error| format!("无法读取文件快照清单：{error}"))?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("文件快照清单损坏：{error}"))
}

pub(crate) fn deletion_candidates(
    transaction: &Transaction<'_>,
    vault: &Path,
    document_id: &str,
) -> Result<Vec<FileSnapshot>, String> {
    // Include resources only present in this document's recoverable history/candidates.
    let mut statement = transaction.prepare("SELECT id,source_path,file_name,relative_path,sha256,size_bytes,created_at FROM file_snapshots s WHERE \
        EXISTS(SELECT 1 FROM document_file_snapshots WHERE document_id=?1 AND snapshot_id=s.id) OR \
        EXISTS(SELECT 1 FROM side_drafts WHERE document_id=?1 AND instr(body,?2 || s.id)>0) OR \
        EXISTS(SELECT 1 FROM recoverable_revision_bodies WHERE document_id=?1 AND instr(body,?2 || s.id)>0) OR \
        EXISTS(SELECT 1 FROM polish_candidates WHERE document_id=?1 AND (instr(original_body,?2 || s.id)>0 OR instr(revised_text,?2 || s.id)>0 OR instr(COALESCE(applied_body,''),?2 || s.id)>0))")
        .map_err(|error| format!("无法检查待清理文件快照：{error}"))?;
    let rows = statement
        .query_map(params![document_id, URI_PREFIX], |row| {
            Ok(FileSnapshot {
                id: row.get(0)?,
                source_path: row.get(1)?,
                file_name: row.get(2)?,
                relative_path: row.get(3)?,
                sha256: row.get(4)?,
                size_bytes: row.get(5)?,
                created_at: row.get(6)?,
                content_state: "snapshot".into(),
            })
        })
        .map_err(|error| format!("无法读取待清理文件快照：{error}"))?;
    let snapshots = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("文件快照记录损坏：{error}"))?;
    for snapshot in &snapshots {
        checked_path(vault, snapshot)?;
    }
    Ok(snapshots)
}

pub(crate) fn cleanup_records(
    transaction: &Transaction<'_>,
    vault: &Path,
    candidates: Vec<FileSnapshot>,
) -> Result<(Vec<PathBuf>, usize), String> {
    let mut removed = Vec::new();
    let mut retained = 0;
    for snapshot in candidates {
        let uri = format!("{URI_PREFIX}{}", snapshot.id);
        let referenced: bool = transaction.query_row("SELECT \
            EXISTS(SELECT 1 FROM document_file_snapshots WHERE snapshot_id=?1) OR \
            EXISTS(SELECT 1 FROM side_drafts WHERE instr(body,?2)>0) OR \
            EXISTS(SELECT 1 FROM documents WHERE instr(body,?2)>0) OR \
            EXISTS(SELECT 1 FROM recoverable_revision_bodies WHERE instr(body,?2)>0) OR \
            EXISTS(SELECT 1 FROM polish_candidates WHERE instr(original_body,?2)>0 OR instr(revised_text,?2)>0 OR instr(COALESCE(applied_body,''),?2)>0)", params![snapshot.id, uri], |row| row.get(0))
            .map_err(|error| format!("无法检查文件快照共享与历史引用：{error}"))?;
        if referenced || crate::resource_maintenance::is_pinned(vault, &snapshot.id)? {
            retained += 1;
            continue;
        }
        transaction
            .execute("DELETE FROM file_snapshots WHERE id=?1", [&snapshot.id])
            .map_err(|error| format!("无法清理文件快照记录：{error}"))?;
        removed.push(checked_path(vault, &snapshot)?);
    }
    Ok((removed, retained))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn snapshot_threshold_checks_metadata_before_copy_and_preserves_old_resources() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        crate::storage::initialize_vault_at(&vault).unwrap();
        open_database(&vault)
            .unwrap()
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=1048576",
                [],
            )
            .unwrap();
        let original = root.path().join("large-test.bin");
        File::create(&original).unwrap().set_len(1048577).unwrap();
        let linked = import_at(&vault, &original).unwrap();
        assert_eq!(linked.content_state, "pathOnly");
        assert_eq!(linked.size_bytes, 1048577);
        assert!(!vault.join(&linked.relative_path).exists());
        assert!(verify_at(&vault, &linked).unwrap_err().contains("仅链接"));
        assert!(resource_rows(&open_database(&vault).unwrap())
            .unwrap()
            .is_empty());
        File::create(&original).unwrap().set_len(1048576).unwrap();
        let snapshot = import_at(&vault, &original).unwrap();
        assert_eq!(snapshot.content_state, "snapshot");
        assert_eq!(
            fs::metadata(vault.join(&snapshot.relative_path))
                .unwrap()
                .len(),
            1048576
        );
        open_database(&vault)
            .unwrap()
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=67108864",
                [],
            )
            .unwrap();
        assert_eq!(
            get_at(&vault, &linked.id).unwrap().content_state,
            "pathOnly"
        );
        assert_eq!(
            get_at(&vault, &snapshot.id).unwrap().content_state,
            "snapshot"
        );
        fs::remove_file(original).unwrap();
        assert!(accessible_original(&linked).unwrap().is_none());
        assert!(prepare_temporary_copy(&vault, &linked).is_err());
    }
    use crate::storage::{create_document_at, initialize_vault_at, save_document_at};

    #[test]
    fn file_snapshot_v24_migration_preserves_v23_documents_and_rolls_back_failure() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        fs::create_dir_all(&vault).unwrap();
        let connection = open_database(&vault).unwrap();
        // Run the same forward migrations as the desktop app, with a real
        // document already present when aggregate membership/draft state migrate.
        let hash = format!("{:x}", Sha256::digest("已有正文保持".as_bytes()));
        connection.execute_batch(&format!(
            "CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
             CREATE TRIGGER seed_existing_doc AFTER INSERT ON schema_migrations WHEN NEW.version=1 BEGIN
                 INSERT INTO documents(id,title,title_origin,body,folder_id,created_at,updated_at,content_hash)
                 VALUES('018f0000-0000-7000-8000-000000000023','原有标题','manual','已有正文保持','inbox',1,1,'{hash}');
             END;
             CREATE TRIGGER reject_v24 BEFORE INSERT ON schema_migrations WHEN NEW.version=24 BEGIN
                 SELECT RAISE(ABORT,'test migration failure');
             END;"
        )).unwrap();
        let error = initialize_vault_at(&vault).expect_err("the v24 ledger fault should abort the migration");
        assert!(error.contains("test migration failure"), "{error}");
        connection.execute_batch("DROP TRIGGER seed_existing_doc;").unwrap();
        assert_eq!(connection.query_row::<i64,_,_>("SELECT MAX(version) FROM schema_migrations", [], |row| row.get(0)).unwrap(), 23);
        let doc_id = "018f0000-0000-7000-8000-000000000023";
        let legacy_doc = || connection.query_row(
            "SELECT body,draft_visible,draft_closed,blank_draft_recyclable FROM documents WHERE id=?1",
            [doc_id], |row| Ok((row.get::<_,String>(0)?, row.get::<_,i64>(1)?, row.get::<_,i64>(2)?, row.get::<_,i64>(3)?)),
        ).unwrap();
        let before = legacy_doc();
        assert_eq!(before, ("已有正文保持".to_string(), 1, 1, 0));
        let manifest_path = vault.join("manifest.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        manifest["schemaVersion"] = 23.into();
        fs::write(
            &manifest_path,
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .unwrap();
        let error = initialize_vault_at(&vault).expect_err("the v23 vault must stay retryable");
        assert!(error.contains("test migration failure"), "{error}");
        assert_eq!(legacy_doc(), before);
        assert!(!connection
            .query_row::<bool, _, _>(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='file_snapshots')",
                [],
                |row| row.get(0)
            )
            .unwrap());
        connection
            .execute_batch("DROP TRIGGER reject_v24;")
            .unwrap();
        initialize_vault_at(&vault).unwrap();
        let after = legacy_doc();
        assert_eq!(before, after);
        assert_eq!(connection.query_row::<String,_,_>("SELECT content_hash FROM documents WHERE id=?1",
            [doc_id], |row| row.get(0)).unwrap(), hash);
        assert_eq!(
            connection
                .query_row::<i64, _, _>("SELECT COUNT(*) FROM file_snapshots", [], |row| row.get(0))
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row::<i64, _, _>("SELECT MAX(version) FROM schema_migrations", [], |row| row
                    .get(0))
                .unwrap(),
            crate::storage::SCHEMA_VERSION
        );
    }

    #[test]
    fn clipboard_uses_accessible_original_or_verified_independent_copy_never_immutable_path() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("clipboard.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("复制验收.txt");
        fs::write(&source, "snapshot").unwrap();
        let snapshot = import_at(&vault, &source).unwrap();
        let (path, temporary, fallback) = prepare_clipboard_copy(&vault, &snapshot).unwrap();
        assert_eq!(
            fs::canonicalize(path).unwrap(),
            fs::canonicalize(&source).unwrap()
        );
        assert!(temporary.is_none() && !fallback);
        fs::remove_file(&source).unwrap();
        let (copy, temporary, fallback) = prepare_clipboard_copy(&vault, &snapshot).unwrap();
        assert!(fallback && temporary.is_some());
        assert!(!copy.starts_with(&vault));
        fs::write(&copy, "external edit").unwrap();
        assert_eq!(
            fs::read_to_string(verify_at(&vault, &snapshot).unwrap()).unwrap(),
            "snapshot"
        );
        fs::create_dir(&source).unwrap();
        assert!(prepare_clipboard_copy(&vault, &snapshot)
            .unwrap_err()
            .contains("不再是普通文件"));
        let protected = FileSnapshot {
            source_path: verify_at(&vault, &snapshot)
                .unwrap()
                .to_string_lossy()
                .into(),
            ..snapshot
        };
        let (copy, temporary, fallback) = prepare_clipboard_copy(&vault, &protected).unwrap();
        assert!(temporary.is_some() && fallback && !copy.starts_with(vault));
    }

    #[test]
    fn immutable_file_snapshots_keep_complete_bytes_source_changes_and_temporary_edits_separate() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("原稿 [甲].txt");
        let bytes = b"complete snapshot\0\xff\x7f\n";
        fs::write(&source, bytes).unwrap();
        let first = import_at(&vault, &source).unwrap();
        assert_eq!(fs::read(verify_at(&vault, &first).unwrap()).unwrap(), bytes);
        fs::write(&source, "new complete version").unwrap();
        assert_eq!(fs::read(verify_at(&vault, &first).unwrap()).unwrap(), bytes);
        let updated = import_at(&vault, Path::new(&first.source_path)).unwrap();
        assert_ne!(first.id, updated.id);
        assert_eq!(
            fs::read(verify_at(&vault, &updated).unwrap()).unwrap(),
            b"new complete version"
        );
        let (temporary, copy) = prepare_temporary_copy(&vault, &first).unwrap();
        assert_eq!(copy.file_name(), source.file_name());
        fs::write(&copy, "external editor changes").unwrap();
        assert_eq!(fs::read(verify_at(&vault, &first).unwrap()).unwrap(), bytes);
        drop(temporary);
        fs::remove_file(&source).unwrap();
        assert!(import_at(&vault, &source)
            .unwrap_err()
            .contains("源文件不可访问"));
        assert!(prepare_temporary_copy(&vault, &first).is_ok());
        let moved = root.path().join("moved.idea-vault");
        assert_eq!(vault.parent(), moved.parent());
        fs::rename(&vault, &moved).unwrap();
        assert_eq!(fs::read(verify_at(&moved, &first).unwrap()).unwrap(), bytes);
        let other = root.path().join("other.idea-vault");
        initialize_vault_at(&other).unwrap();
        assert!(get_at(&other, &first.id)
            .unwrap_err()
            .contains("当前想法库"));
    }

    #[test]
    fn content_comparison_distinguishes_same_changed_and_unavailable_without_updating_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("compare.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("comparison.txt");
        fs::write(&source, "aaaa").unwrap();
        let modified = fs::metadata(&source).unwrap().modified().unwrap();
        let snapshot = import_at(&vault, &source).unwrap();
        assert_eq!(compare_at(&vault, &snapshot.id), SnapshotComparison::Equal);
        fs::write(&source, "bbbb").unwrap();
        File::options()
            .write(true)
            .open(&source)
            .unwrap()
            .set_times(std::fs::FileTimes::new().set_modified(modified))
            .unwrap();
        assert_eq!(
            compare_at(&vault, &snapshot.id),
            SnapshotComparison::Changed
        );
        fs::remove_file(&source).unwrap();
        assert!(matches!(
            compare_at(&vault, &snapshot.id),
            SnapshotComparison::Unavailable { .. }
        ));
        assert_eq!(
            fs::read(verify_at(&vault, &snapshot).unwrap()).unwrap(),
            b"aaaa"
        );
        fs::write(&source, "aaaa").unwrap();
        fs::write(vault.join(&snapshot.relative_path), "bad!").unwrap();
        assert!(matches!(
            compare_at(&vault, &snapshot.id),
            SnapshotComparison::Unavailable { .. }
        ));
    }

    #[test]
    fn failed_file_snapshot_copy_or_registration_never_creates_a_success_record() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("sample.txt");
        fs::write(&source, b"original").unwrap();
        fs::write(vault.join("assets/files"), "not a directory").unwrap();
        assert!(import_at(&vault, &source).is_err());
        let connection = open_database(&vault).unwrap();
        assert_eq!(
            connection
                .query_row::<i64, _, _>("SELECT COUNT(*) FROM file_snapshots", [], |row| row.get(0))
                .unwrap(),
            0
        );
        fs::remove_file(vault.join("assets/files")).unwrap();
        connection.execute_batch("CREATE TRIGGER reject_file BEFORE INSERT ON file_snapshots BEGIN SELECT RAISE(ABORT,'test storage failure'); END;").unwrap();
        assert!(import_at(&vault, &source).unwrap_err().contains("未能登记"));
        assert_eq!(fs::read_dir(vault.join("assets/files")).unwrap().count(), 0);
        assert_eq!(fs::read(&source).unwrap(), b"original");
    }

    #[test]
    fn file_snapshot_links_follow_saves_and_history_retains_old_versions() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("empty.txt");
        fs::write(&source, b"").unwrap();
        let snapshot = import_at(&vault, &source).unwrap();
        assert_eq!(snapshot.size_bytes, 0);
        let body = format!("中文[空文件](thoughtrail-file://{})", snapshot.id);
        let document = create_document_at(&vault, &body).unwrap();
        let connection = open_database(&vault).unwrap();
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT COUNT(*) FROM document_file_snapshots WHERE document_id=?1",
                    [&document.id],
                    |row| row.get(0)
                )
                .unwrap(),
            1
        );
        save_document_at(
            &vault,
            &serde_json::from_value(serde_json::json!({"id": document.id,"body": "不再引用"}))
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            connection
                .query_row::<i64, _, _>(
                    "SELECT COUNT(*) FROM document_file_snapshots WHERE document_id=?1",
                    [&document.id],
                    |row| row.get(0)
                )
                .unwrap(),
            0
        );
        assert!(connection
            .query_row::<bool, _, _>(
                "SELECT EXISTS(SELECT 1 FROM revisions WHERE document_id=?1 AND instr(body,?2)>0)",
                params![document.id, snapshot.id],
                |row| row.get(0)
            )
            .unwrap());
        let references = references(&body);
        assert_eq!(references.len(), 1);
        assert_eq!(
            &body[references[0].url_from..references[0].url_to],
            format!("{URI_PREFIX}{}", snapshot.id)
        );
        assert!(super::references("[坏](thoughtrail-file://not-a-uuid)").is_empty());
    }
}
