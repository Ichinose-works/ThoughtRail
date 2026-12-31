use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::WebviewWindow;
use tauri::{AppHandle, Emitter, Manager};
use tempfile::NamedTempFile;
use uuid::Uuid;

use crate::library_registry::{
    LibraryBindingReservation, LibraryRegistry, LibraryRenameReservation, WindowLibraryContext,
};
use crate::storage::{
    create_vault_at_empty_path, default_vault_path, initialize_vault_at, inspect_existing_vault_at,
    rename_vault_manifest_at, validate_vault_name, ExistingVaultIdentity, VaultInfo,
};
use crate::window_title::{TitleOverrides, WindowTitles};

const CATALOG_FILE_NAME: &str = "libraries.json";
const CATALOG_VERSION: i64 = 1;
const MAX_CATALOG_BYTES: u64 = 1024 * 1024;
const MAX_KNOWN_LIBRARIES: usize = 100;
const MAX_LIBRARY_NAME_CHARACTERS: usize = 80;
static CATALOG_WRITE_LOCK: Mutex<()> = Mutex::new(());
pub const LIBRARY_RENAMED_EVENT: &str = "thoughtrail-library-renamed";

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct KnownLibraryRecord {
    library_id: String,
    name: String,
    path: String,
    last_opened_at: i64,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryCatalogFile {
    catalog_version: i64,
    last_opened_library_id: Option<String>,
    libraries: Vec<KnownLibraryRecord>,
}

impl Default for LibraryCatalogFile {
    fn default() -> Self {
        Self {
            catalog_version: CATALOG_VERSION,
            last_opened_library_id: None,
            libraries: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectLibraryPathInput {
    path: String,
    expected_library_id: Option<String>,
    #[serde(default)]
    relocating: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenLibraryInput {
    path: String,
    expected_library_id: Option<String>,
    #[serde(default)]
    relocating: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateLibraryInput {
    path: String,
    name: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectLibraryCreationPathInput {
    path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameLibraryInput {
    name: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickLibraryDirectoryInput {
    purpose: String,
}

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LibraryStartupRequest {
    pub(crate) library_id: Option<String>,
    pub(crate) path: Option<String>,
    #[serde(default)]
    pub(crate) options: crate::launch_requests::StartupWindowOptions,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KnownLibraryView {
    library_id: Option<String>,
    name: Option<String>,
    path: String,
    last_opened_at: Option<i64>,
    status: String,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryStartupState {
    source: String,
    status: String,
    requested_library_id: Option<String>,
    requested_path: Option<String>,
    candidate: KnownLibraryView,
    known_libraries: Vec<KnownLibraryView>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryOpenReceipt {
    vault: VaultInfo,
    context: WindowLibraryContext,
    created: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryCreationTargetView {
    path: String,
    suggested_name: String,
    status: String,
    existing_library: Option<KnownLibraryView>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryRenameReceipt {
    context: WindowLibraryContext,
    name: String,
    renamed: bool,
    warnings: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LibraryRenamedPayload {
    library_id: String,
    name: String,
    target_binding_generation: u64,
}

#[derive(Debug)]
struct PreparedLibrarySwitch {
    vault: VaultInfo,
    old_context: WindowLibraryContext,
    reservation: Option<LibraryBindingReservation>,
}

fn now_millis() -> Result<i64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .map_err(|error| format!("系统时间早于 Unix epoch：{error}"))
}

fn catalog_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_config_dir()
        .map(|directory| directory.join(CATALOG_FILE_NAME))
        .map_err(|error| format!("无法定位 ThoughtRail 应用配置目录：{error}"))
}

fn path_key(path: &Path) -> String {
    let value = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value
    }
}

fn validate_cached_name(value: &str) -> Result<String, String> {
    let name = value.trim();
    if name.is_empty()
        || name.chars().count() > MAX_LIBRARY_NAME_CHARACTERS
        || name.chars().any(char::is_control)
    {
        return Err("最近想法库记录中的名称无效".to_string());
    }
    Ok(name.to_string())
}

fn validate_catalog(mut catalog: LibraryCatalogFile) -> Result<LibraryCatalogFile, String> {
    if catalog.catalog_version != CATALOG_VERSION {
        return Err(format!(
            "最近想法库记录版本 {} 不受当前应用支持",
            catalog.catalog_version
        ));
    }
    if catalog.libraries.len() > MAX_KNOWN_LIBRARIES {
        return Err("最近想法库记录数量异常".to_string());
    }
    let mut ids = HashSet::new();
    let mut paths = HashSet::new();
    for record in &mut catalog.libraries {
        Uuid::parse_str(&record.library_id)
            .map_err(|_| "最近想法库记录中的库 UUID 无效".to_string())?;
        record.name = validate_cached_name(&record.name)?;
        let path = PathBuf::from(record.path.trim());
        if !path.is_absolute() || record.path.chars().any(char::is_control) {
            return Err("最近想法库记录中的路径无效".to_string());
        }
        if record.last_opened_at < 0 {
            return Err("最近想法库记录中的打开时间无效".to_string());
        }
        if !ids.insert(record.library_id.clone()) {
            return Err("最近想法库记录包含重复库 UUID".to_string());
        }
        if !paths.insert(path_key(&path)) {
            return Err("最近想法库记录包含重复路径".to_string());
        }
    }
    if let Some(last_opened_library_id) = catalog.last_opened_library_id.as_deref() {
        Uuid::parse_str(last_opened_library_id)
            .map_err(|_| "最近打开的库 UUID 无效".to_string())?;
        if !ids.contains(last_opened_library_id) {
            return Err("最近打开的库不在已知想法库记录中".to_string());
        }
    }
    Ok(catalog)
}

fn load_catalog_at(path: &Path) -> Result<LibraryCatalogFile, String> {
    if !path.exists() {
        return Ok(LibraryCatalogFile::default());
    }
    let metadata =
        fs::metadata(path).map_err(|error| format!("无法读取最近想法库记录：{error}"))?;
    if !metadata.is_file() || metadata.len() > MAX_CATALOG_BYTES {
        return Err("最近想法库记录文件无效或过大".to_string());
    }
    let bytes = fs::read(path).map_err(|error| format!("无法读取最近想法库记录：{error}"))?;
    let catalog = serde_json::from_slice::<LibraryCatalogFile>(&bytes)
        .map_err(|error| format!("最近想法库记录损坏：{error}"))?;
    validate_catalog(catalog)
}

fn persist_catalog_at(path: &Path, catalog: &LibraryCatalogFile) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| "最近想法库记录没有有效父目录".to_string())?;
    fs::create_dir_all(parent).map_err(|error| format!("无法创建应用配置目录：{error}"))?;
    let serialized = serde_json::to_vec_pretty(catalog)
        .map_err(|error| format!("无法生成最近想法库记录：{error}"))?;
    let mut temporary = NamedTempFile::new_in(parent)
        .map_err(|error| format!("无法创建最近想法库记录临时文件：{error}"))?;
    temporary
        .write_all(&serialized)
        .map_err(|error| format!("无法写入最近想法库记录：{error}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|error| format!("无法同步最近想法库记录：{error}"))?;
    temporary
        .persist(path)
        .map_err(|error| format!("无法提交最近想法库记录：{}", error.error))?;
    Ok(())
}

fn record_successful_open_at(
    catalog_file: &Path,
    library_id: &str,
    name: &str,
    library_root: &Path,
    opened_at: i64,
) -> Result<(), String> {
    let _write_guard = CATALOG_WRITE_LOCK
        .lock()
        .map_err(|_| "最近想法库记录写锁不可用".to_string())?;
    Uuid::parse_str(library_id).map_err(|_| "想法库 UUID 无效".to_string())?;
    if opened_at < 0 {
        return Err("想法库打开时间无效".to_string());
    }
    let name = validate_cached_name(name)?;
    let canonical_root = fs::canonicalize(library_root)
        .map_err(|error| format!("无法解析已打开想法库的规范路径：{error}"))?;
    let canonical_key = path_key(&canonical_root);
    let mut catalog = load_catalog_at(catalog_file)?;

    for record in &catalog.libraries {
        let record_path = PathBuf::from(&record.path);
        let record_key = fs::canonicalize(&record_path)
            .map(|path| path_key(&path))
            .unwrap_or_else(|_| path_key(&record_path));
        if record.library_id != library_id && record_key == canonical_key {
            return Err("同一想法库路径已记录为其他库 UUID".to_string());
        }
        if record.library_id == library_id && record_key != canonical_key && record_path.exists() {
            return Err("同一库 UUID仍指向另一个存在的想法库路径".to_string());
        }
    }

    catalog
        .libraries
        .retain(|record| record.library_id != library_id);
    catalog.libraries.sort_by(|left, right| {
        right
            .last_opened_at
            .cmp(&left.last_opened_at)
            .then_with(|| left.library_id.cmp(&right.library_id))
    });
    catalog
        .libraries
        .truncate(MAX_KNOWN_LIBRARIES.saturating_sub(1));
    catalog.libraries.push(KnownLibraryRecord {
        library_id: library_id.to_string(),
        name,
        path: canonical_root.to_string_lossy().into_owned(),
        last_opened_at: opened_at,
    });
    catalog.libraries.sort_by(|left, right| {
        right
            .last_opened_at
            .cmp(&left.last_opened_at)
            .then_with(|| left.library_id.cmp(&right.library_id))
    });
    catalog.libraries.truncate(MAX_KNOWN_LIBRARIES);
    catalog.last_opened_library_id = Some(library_id.to_string());
    let catalog = validate_catalog(catalog)?;
    persist_catalog_at(catalog_file, &catalog)
}

pub(crate) fn record_successful_library_open(
    app: &AppHandle,
    library_id: &str,
    name: &str,
    library_root: &Path,
) -> Result<(), String> {
    record_successful_open_at(
        &catalog_path(app)?,
        library_id,
        name,
        library_root,
        now_millis()?,
    )
}

fn record_library_rename_at(
    catalog_file: &Path,
    library_id: &str,
    name: &str,
    library_root: &Path,
) -> Result<bool, String> {
    let _write_guard = CATALOG_WRITE_LOCK
        .lock()
        .map_err(|_| "最近想法库记录写锁不可用".to_string())?;
    Uuid::parse_str(library_id).map_err(|_| "想法库 UUID 无效".to_string())?;
    let name = validate_cached_name(name)?;
    let canonical_root = fs::canonicalize(library_root)
        .map_err(|error| format!("无法解析改名想法库的规范路径：{error}"))?;
    let canonical_key = path_key(&canonical_root);
    let mut catalog = load_catalog_at(catalog_file)?;
    let Some(record) = catalog
        .libraries
        .iter_mut()
        .find(|record| record.library_id == library_id)
    else {
        return Ok(false);
    };
    let record_path = PathBuf::from(&record.path);
    let record_key = fs::canonicalize(&record_path)
        .map(|path| path_key(&path))
        .unwrap_or_else(|_| path_key(&record_path));
    if record_key != canonical_key {
        return Err("最近想法库记录中的路径与当前改名库不一致".to_string());
    }
    record.name = name;
    let catalog = validate_catalog(catalog)?;
    persist_catalog_at(catalog_file, &catalog)?;
    Ok(true)
}

fn record_library_rename(
    app: &AppHandle,
    library_id: &str,
    name: &str,
    library_root: &Path,
) -> Result<bool, String> {
    record_library_rename_at(&catalog_path(app)?, library_id, name, library_root)
}

fn available_view(
    identity: ExistingVaultIdentity,
    last_opened_at: Option<i64>,
) -> KnownLibraryView {
    KnownLibraryView {
        library_id: Some(identity.library_id),
        name: Some(identity.name),
        path: identity.canonical_root.to_string_lossy().into_owned(),
        last_opened_at,
        status: if identity.requires_upgrade {
            "upgradeRequired".to_string()
        } else {
            "available".to_string()
        },
        error: None,
    }
}

fn inspect_path(
    path: &Path,
    expected_library_id: Option<&str>,
    last_opened_at: Option<i64>,
) -> KnownLibraryView {
    let path_text = path.to_string_lossy().into_owned();
    if !path.exists() {
        return KnownLibraryView {
            library_id: expected_library_id.map(str::to_string),
            name: None,
            path: path_text,
            last_opened_at,
            status: "missing".to_string(),
            error: Some("想法库路径不存在；不会在该位置自动创建空库".to_string()),
        };
    }
    match inspect_existing_vault_at(path) {
        Ok(identity)
            if expected_library_id.is_some_and(|expected| expected != identity.library_id) =>
        {
            KnownLibraryView {
                library_id: Some(identity.library_id),
                name: Some(identity.name),
                path: identity.canonical_root.to_string_lossy().into_owned(),
                last_opened_at,
                status: "identityMismatch".to_string(),
                error: Some("路径中的 manifest UUID 与请求或最近记录不一致".to_string()),
            }
        }
        Ok(identity) => available_view(identity, last_opened_at),
        Err(error) => KnownLibraryView {
            library_id: expected_library_id.map(str::to_string),
            name: None,
            path: path_text,
            last_opened_at,
            status: "invalid".to_string(),
            error: Some(error),
        },
    }
}

fn suggested_library_name(path: &Path) -> String {
    let raw = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("")
        .trim();
    let lower = raw.to_lowercase();
    let without_extension = lower
        .strip_suffix(".idea-vault")
        .map(|suffixless| &raw[..suffixless.len()])
        .unwrap_or(raw)
        .trim();
    let suggested = without_extension
        .chars()
        .filter(|character| !character.is_control())
        .take(MAX_LIBRARY_NAME_CHARACTERS)
        .collect::<String>();
    if suggested.is_empty() {
        crate::language::pick("新想法库", "New library").to_string()
    } else {
        suggested
    }
}

fn inspect_library_creation_target(path: &Path) -> LibraryCreationTargetView {
    let path_text = path.to_string_lossy().into_owned();
    if !path.is_dir() {
        return LibraryCreationTargetView {
            path: path_text,
            suggested_name: crate::language::pick("新想法库", "New library").to_string(),
            status: "missing".to_string(),
            existing_library: None,
            error: Some("新想法库目标必须是已经存在的空文件夹".to_string()),
        };
    }
    let canonical_root = match fs::canonicalize(path) {
        Ok(path) => path,
        Err(error) => {
            return LibraryCreationTargetView {
                path: path_text,
                suggested_name: crate::language::pick("新想法库", "New library").to_string(),
                status: "invalid".to_string(),
                existing_library: None,
                error: Some(format!("无法解析新想法库目标的规范路径：{error}")),
            };
        }
    };
    let suggested_name = suggested_library_name(&canonical_root);
    let canonical_text = canonical_root.to_string_lossy().into_owned();
    let first_entry = match fs::read_dir(&canonical_root) {
        Ok(mut entries) => entries.next(),
        Err(error) => {
            return LibraryCreationTargetView {
                path: canonical_text,
                suggested_name,
                status: "invalid".to_string(),
                existing_library: None,
                error: Some(format!("无法检查目标文件夹：{error}")),
            };
        }
    };
    match first_entry {
        None => {
            return LibraryCreationTargetView {
                path: canonical_text,
                suggested_name,
                status: "empty".to_string(),
                existing_library: None,
                error: None,
            };
        }
        Some(Err(error)) => {
            return LibraryCreationTargetView {
                path: canonical_text,
                suggested_name,
                status: "invalid".to_string(),
                existing_library: None,
                error: Some(format!("无法检查目标文件夹内容：{error}")),
            };
        }
        Some(Ok(_)) => {}
    }
    if let Ok(identity) = inspect_existing_vault_at(&canonical_root) {
        return LibraryCreationTargetView {
            path: canonical_text,
            suggested_name,
            status: "existingLibrary".to_string(),
            existing_library: Some(available_view(identity, None)),
            error: Some(
                "所选文件夹已经是 ThoughtRail 想法库；请改用打开／切换，不会覆盖该库。".to_string(),
            ),
        };
    }
    LibraryCreationTargetView {
        path: canonical_text,
        suggested_name,
        status: "nonEmpty".to_string(),
        existing_library: None,
        error: Some(
            "所选文件夹不是空文件夹；ThoughtRail 不会删除、覆盖或合并其中内容。".to_string(),
        ),
    }
}

fn cancel_reservation_after_error(
    registry: &LibraryRegistry,
    reservation: &LibraryBindingReservation,
    error: String,
) -> String {
    match registry.cancel_window_binding(reservation) {
        Ok(_) => error,
        Err(cancel_error) => format!("{error}；同时无法撤销窗口绑定预留：{cancel_error}"),
    }
}

/// Explicit relocation only. Ordinary startup/listing keeps its existing cheap inspection.
fn validate_relocated_library_at(path: &Path, expected_id: Option<&str>) -> Result<(), String> {
    let expected_id = expected_id.ok_or("重新定位需要原想法库 UUID")?;
    let identity = inspect_existing_vault_at(path)?;
    if identity.library_id != expected_id {
        return Err("所选位置的 UUID 与原想法库不一致；没有更改原记录".to_string());
    }
    let connection = crate::diagnostics::open_file(
        &path.join("vault.sqlite3"),
        Some(path),
        "working_readonly_inspection",
        std::panic::Location::caller(),
        || {
            crate::diagnostics::sql("library.relocation_connect", || {
                rusqlite::Connection::open_with_flags(
                    path.join("vault.sqlite3"),
                    rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
                )
            })
            .map_err(|error| format!("无法只读检查重新定位的数据库：{error}"))
        },
    )?;
    let integrity: String = connection
        .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
        .map_err(|error| format!("重新定位的数据库检查失败：{error}"))?;
    if integrity != "ok" {
        return Err(format!("重新定位的数据库不完整：{integrity}"));
    }
    let has_assets: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='assets')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查资源清单：{error}"))?;
    if !has_assets {
        return Ok(());
    } // Older schemas may predate image support.
    let mut statement = connection
        .prepare("SELECT relative_path, size_bytes, sha256 FROM assets")
        .map_err(|error| format!("无法检查资源清单：{error}"))?;
    let mut assets = statement
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| format!("无法读取资源清单：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("资源清单损坏：{error}"))?;
    assets.extend(
        crate::file_snapshot::resource_rows(&connection)?
            .into_iter()
            .map(|(path, hash, size)| (path, size, hash)),
    );
    let mut buffer = [0_u8; 64 * 1024];
    for (relative, size, expected_hash) in assets {
        let resource = crate::asset::checked_asset_path(path, &relative)?;
        let mut file = fs::File::open(&resource)
            .map_err(|_| format!("想法库目录不完整，缺少或无法读取资源：{relative}"))?;
        let metadata = file
            .metadata()
            .map_err(|error| format!("无法检查资源 {relative}：{error}"))?;
        if !metadata.is_file() || size < 0 || metadata.len() != size as u64 {
            return Err(format!("想法库目录不完整，资源大小不符：{relative}"));
        }
        let mut digest = Sha256::new();
        loop {
            let count = file
                .read(&mut buffer)
                .map_err(|error| format!("无法检查资源 {relative}：{error}"))?;
            if count == 0 {
                break;
            }
            digest.update(&buffer[..count]);
        }
        if format!("{:x}", digest.finalize()) != expected_hash {
            return Err(format!("想法库资源校验失败：{relative}"));
        }
    }
    Ok(())
}

fn initialize_and_commit_existing_library_at(
    registry: &LibraryRegistry,
    window_label: &str,
    library_root: &Path,
    expected_library_id: Option<&str>,
) -> Result<(VaultInfo, WindowLibraryContext), String> {
    let identity = inspect_existing_vault_at(library_root)?;
    if expected_library_id.is_some_and(|expected| expected != identity.library_id) {
        return Err("路径中的 manifest UUID 与打开请求不一致".to_string());
    }
    let reservation = registry.reserve_window_binding(
        window_label,
        &identity.canonical_root,
        &identity.library_id,
        &identity.name,
    )?;
    let info = initialize_vault_at(&identity.canonical_root)
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    let context = registry
        .commit_window_binding(
            &reservation,
            &identity.canonical_root,
            &info.vault_id,
            &info.name,
        )
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    Ok((info, context))
}

fn create_and_commit_library_at(
    registry: &LibraryRegistry,
    window_label: &str,
    library_root: &Path,
    name: &str,
) -> Result<(VaultInfo, WindowLibraryContext), String> {
    let name = validate_vault_name(name)?;
    let canonical_root = fs::canonicalize(library_root)
        .map_err(|error| format!("无法解析新想法库目标的规范路径：{error}"))?;
    let library_id = Uuid::now_v7().to_string();
    let reservation =
        registry.reserve_window_binding(window_label, &canonical_root, &library_id, &name)?;
    let info = create_vault_at_empty_path(&canonical_root, &library_id, &name)
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    let context = registry
        .commit_window_binding(&reservation, &canonical_root, &info.vault_id, &info.name)
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    Ok((info, context))
}

fn prepare_new_library_switch_at(
    registry: &LibraryRegistry,
    window_label: &str,
    library_root: &Path,
    name: &str,
) -> Result<PreparedLibrarySwitch, String> {
    let name = validate_vault_name(name)?;
    let canonical_root = fs::canonicalize(library_root)
        .map_err(|error| format!("无法解析新想法库目标的规范路径：{error}"))?;
    let library_id = Uuid::now_v7().to_string();
    let old_context = registry.context_for_window(window_label)?;
    let reservation =
        registry.reserve_window_switch(window_label, &canonical_root, &library_id, &name)?;
    let vault = create_vault_at_empty_path(&canonical_root, &library_id, &name)
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    if vault.vault_id != library_id || vault.name != name {
        return Err(cancel_reservation_after_error(
            registry,
            &reservation,
            "创建后的新想法库身份与切换预留不一致".to_string(),
        ));
    }
    Ok(PreparedLibrarySwitch {
        vault,
        old_context,
        reservation: Some(reservation),
    })
}

fn initialize_bound_library_at(
    registry: &LibraryRegistry,
    window_label: &str,
) -> Result<(VaultInfo, WindowLibraryContext), String> {
    let root = registry.library_root_for_window(window_label)?;
    let context = registry.context_for_window(window_label)?;
    let info = initialize_vault_at(&root)?;
    if info.vault_id != context.library_id || info.name != context.library_name {
        return Err("已绑定窗口的想法库身份与磁盘 manifest 不一致".to_string());
    }
    Ok((info, context))
}

fn prepare_existing_library_switch_at(
    registry: &LibraryRegistry,
    window_label: &str,
    library_root: &Path,
    expected_library_id: Option<&str>,
) -> Result<PreparedLibrarySwitch, String> {
    let identity = inspect_existing_vault_at(library_root)?;
    if expected_library_id.is_some_and(|expected| expected != identity.library_id) {
        return Err("路径中的 manifest UUID 与切换请求不一致".to_string());
    }
    let old_context = registry.context_for_window(window_label)?;
    let same_library = old_context.library_id == identity.library_id
        && Path::new(&old_context.library_path) == identity.canonical_root;
    if same_library {
        if old_context.library_name != identity.name {
            return Err("当前库在磁盘上的名称与已绑定上下文不一致".to_string());
        }
        let vault = initialize_vault_at(&identity.canonical_root)?;
        return Ok(PreparedLibrarySwitch {
            vault,
            old_context,
            reservation: None,
        });
    }

    let reservation = registry.reserve_window_switch(
        window_label,
        &identity.canonical_root,
        &identity.library_id,
        &identity.name,
    )?;
    let vault = initialize_vault_at(&identity.canonical_root)
        .map_err(|error| cancel_reservation_after_error(registry, &reservation, error))?;
    if vault.vault_id != identity.library_id || vault.name != identity.name {
        return Err(cancel_reservation_after_error(
            registry,
            &reservation,
            "初始化后的目标想法库身份与只读检查结果不一致".to_string(),
        ));
    }
    Ok(PreparedLibrarySwitch {
        vault,
        old_context,
        reservation: Some(reservation),
    })
}

fn switch_commit_error(
    registry: &LibraryRegistry,
    reservation: &LibraryBindingReservation,
    window: &WebviewWindow,
    old_title: &str,
    error: String,
) -> String {
    let cancel_error = registry.cancel_window_binding(reservation).err();
    let title_error = window.set_title(old_title).err();
    match (cancel_error, title_error) {
        (None, None) => error,
        (Some(cancel), None) => format!("{error}；同时无法撤销目标库预留：{cancel}"),
        (None, Some(title)) => format!("{error}；同时无法恢复旧库窗口标题：{title}"),
        (Some(cancel), Some(title)) => {
            format!("{error}；同时无法撤销目标库预留：{cancel}；无法恢复旧库窗口标题：{title}")
        }
    }
}

fn complete_prepared_library_switch(
    app: &AppHandle,
    window: &WebviewWindow,
    prepared: PreparedLibrarySwitch,
    created: bool,
) -> Result<LibraryOpenReceipt, String> {
    let title_state = app.state::<WindowTitles>();
    let mut titles = title_state.lock();
    let registry = app.state::<LibraryRegistry>();
    let Some(reservation) = prepared.reservation.as_ref() else {
        return Ok(LibraryOpenReceipt {
            vault: prepared.vault,
            context: prepared.old_context,
            created,
        });
    };

    let target_title = format!("{} - ThoughtRail", prepared.vault.name);
    let old_title = titles.title(window.label(), &prepared.old_context);
    window.set_title(&target_title).map_err(|error| {
        cancel_reservation_after_error(
            registry.inner(),
            reservation,
            format!("无法设置目标库窗口标题：{error}"),
        )
    })?;
    let context = registry
        .commit_window_switch(
            reservation,
            Path::new(&prepared.vault.path),
            &prepared.vault.vault_id,
            &prepared.vault.name,
        )
        .map_err(|error| {
            switch_commit_error(registry.inner(), reservation, window, &old_title, error)
        })?;
    titles.clear(window.label());
    if let Err(error) = record_successful_library_open(
        app,
        &prepared.vault.vault_id,
        &prepared.vault.name,
        Path::new(&prepared.vault.path),
    ) {
        eprintln!(
            "想法库已{}，但无法更新最近想法库记录：{error}",
            if created { "创建并切换" } else { "切换" }
        );
    }
    Ok(LibraryOpenReceipt {
        vault: prepared.vault,
        context,
        created,
    })
}

fn restore_library_window_titles(
    app: &AppHandle,
    window_labels: &[String],
    name: &str,
    titles: &TitleOverrides,
) -> Vec<String> {
    window_labels
        .iter()
        .filter_map(|label| {
            let target = app.get_webview_window(label)?;
            let mut context = match app.state::<LibraryRegistry>().context_for_window(label) {
                Ok(context) => context,
                Err(error) => return Some(format!("{label}：{error}")),
            };
            context.library_name = name.to_string();
            target
                .set_title(&titles.title(label, &context))
                .err()
                .map(|error| format!("{label}：{error}"))
        })
        .collect()
}

fn cancel_rename_after_error(
    registry: &LibraryRegistry,
    reservation: &LibraryRenameReservation,
    app: &AppHandle,
    titled_windows: &[String],
    titles: &TitleOverrides,
    error: String,
) -> String {
    let title_errors =
        restore_library_window_titles(app, titled_windows, &reservation.old_name, titles);
    let cancel_error = registry.cancel_library_rename(reservation).err();
    let mut details = vec![error];
    if !title_errors.is_empty() {
        details.push(format!(
            "无法恢复部分旧窗口标题：{}",
            title_errors.join("；")
        ));
    }
    if let Some(cancel_error) = cancel_error {
        details.push(format!("无法撤销库改名预留：{cancel_error}"));
    }
    details.join("；")
}

fn complete_window_open(
    app: &AppHandle,
    window: &WebviewWindow,
    result: (VaultInfo, WindowLibraryContext),
    created: bool,
) -> Result<LibraryOpenReceipt, String> {
    let title_state = app.state::<WindowTitles>();
    let titles = title_state.lock();
    let (vault, context) = result;
    if let Err(error) = window.set_title(&titles.title(window.label(), &context)) {
        let release_error = app
            .state::<LibraryRegistry>()
            .release_window(window.label())
            .err();
        return Err(match release_error {
            Some(release_error) => format!(
                "无法更新 ThoughtRail 窗口标题：{error}；同时无法撤销窗口绑定：{release_error}"
            ),
            None => format!("无法更新 ThoughtRail 窗口标题：{error}"),
        });
    }
    if let Err(error) =
        record_successful_library_open(app, &vault.vault_id, &vault.name, Path::new(&vault.path))
    {
        eprintln!("想法库已打开，但无法更新最近想法库记录：{error}");
    }
    Ok(LibraryOpenReceipt {
        vault,
        context,
        created,
    })
}

fn known_library_views(catalog: &LibraryCatalogFile) -> Vec<KnownLibraryView> {
    catalog
        .libraries
        .iter()
        .map(|record| {
            let mut view = inspect_path(
                Path::new(&record.path),
                Some(&record.library_id),
                Some(record.last_opened_at),
            );
            // The disk name is unavailable precisely when the user needs to relocate a library.
            if view.name.is_none() {
                view.name = Some(record.name.clone());
            }
            view
        })
        .collect()
}

pub(crate) fn parse_startup_request<I, S>(arguments: I) -> Result<LibraryStartupRequest, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut request = LibraryStartupRequest::default();
    let mut arguments = arguments.into_iter().skip(1).peekable();
    while let Some(argument) = arguments.next() {
        let argument = argument.as_ref();
        let (name, inline_value) = argument
            .split_once('=')
            .map_or((argument, None), |(name, value)| (name, Some(value)));
        let target = match name {
            "--library-id" => &mut request.library_id,
            "--library-path" => &mut request.path,
            "--mode" => &mut request.options.mode,
            "--sidebar" => &mut request.options.sidebar,
            "--folder-path" => &mut request.options.folder_path,
            "--new-document" => {
                if inline_value.is_some() || request.options.new_document {
                    return Err("启动参数 --new-document 无效或重复".to_string());
                }
                request.options.new_document = true;
                continue;
            }
            _ => return Err(format!("未知启动参数：{argument}")),
        };
        if target.is_some() {
            return Err(format!("启动参数 {name} 不能重复"));
        }
        let value = match inline_value {
            Some(value) => value.to_string(),
            None => arguments
                .next()
                .map(|value| value.as_ref().to_string())
                .ok_or_else(|| format!("启动参数 {name} 缺少值"))?,
        };
        let value = value.trim();
        if value.is_empty() || value.chars().any(char::is_control) {
            return Err(format!("启动参数 {name} 的值无效"));
        }
        *target = Some(value.to_string());
    }
    if let Some(library_id) = request.library_id.as_deref() {
        Uuid::parse_str(library_id).map_err(|_| "启动参数中的库 UUID 无效".to_string())?;
    }
    if let Some(path) = request.path.as_deref() {
        if !Path::new(path).is_absolute() {
            return Err("启动参数中的想法库路径必须是绝对路径".to_string());
        }
    }
    if request
        .options
        .mode
        .as_deref()
        .is_some_and(|mode| !matches!(mode, "single" | "quick" | "flow"))
    {
        return Err("启动参数 --mode 仅支持 single、quick、flow".to_string());
    }
    if request
        .options
        .sidebar
        .as_deref()
        .is_some_and(|sidebar| !matches!(sidebar, "show" | "hide"))
    {
        return Err("启动参数 --sidebar 仅支持 show、hide".to_string());
    }
    request.options.normalize_new_document(false);
    if let Some(path) = &request.options.folder_path {
        crate::launch_requests::validate_folder_path(path)?;
    }
    Ok(request)
}

fn resolve_startup_state(
    catalog: LibraryCatalogFile,
    default_path: &Path,
    request: LibraryStartupRequest,
) -> LibraryStartupState {
    let known_libraries = known_library_views(&catalog);
    let requested_library_id = request.library_id.clone();
    let requested_path = request.path.clone();
    let (source, candidate) = if let Some(path) = request.path.as_deref() {
        (
            "explicitPath",
            inspect_path(Path::new(path), request.library_id.as_deref(), None),
        )
    } else if let Some(library_id) = request.library_id.as_deref() {
        match catalog
            .libraries
            .iter()
            .find(|record| record.library_id == library_id)
        {
            Some(record) => (
                "explicitId",
                inspect_path(
                    Path::new(&record.path),
                    Some(&record.library_id),
                    Some(record.last_opened_at),
                ),
            ),
            None => (
                "explicitId",
                KnownLibraryView {
                    library_id: Some(library_id.to_string()),
                    name: None,
                    path: String::new(),
                    last_opened_at: None,
                    status: "notFound".to_string(),
                    error: Some("请求的库 UUID不在已知想法库记录中".to_string()),
                },
            ),
        }
    } else if let Some(last_opened_library_id) = catalog.last_opened_library_id.as_deref() {
        let record = catalog
            .libraries
            .iter()
            .find(|record| record.library_id == last_opened_library_id)
            .expect("validated catalog keeps the last opened record");
        (
            "recent",
            inspect_path(
                Path::new(&record.path),
                Some(&record.library_id),
                Some(record.last_opened_at),
            ),
        )
    } else {
        (
            "defaultCompatibility",
            KnownLibraryView {
                library_id: None,
                name: Some(crate::language::name(crate::language::DEFAULT_LIBRARY).to_string()),
                path: default_path.to_string_lossy().into_owned(),
                last_opened_at: None,
                status: "defaultCompatibility".to_string(),
                error: None,
            },
        )
    };
    LibraryStartupState {
        source: source.to_string(),
        status: candidate.status.clone(),
        requested_library_id,
        requested_path,
        candidate,
        known_libraries,
    }
}

#[tauri::command]
pub async fn list_known_libraries(
    window: WebviewWindow,
    app: AppHandle,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Vec<KnownLibraryView>, String> {
    crate::diagnostics::unbound_request(window, "list_known_libraries", diagnostic, move || {
        Ok(known_library_views(&load_catalog_at(&catalog_path(&app)?)?))
    })
    .await
}

#[tauri::command]
pub async fn inspect_library_path(
    window: WebviewWindow,
    input: InspectLibraryPathInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<KnownLibraryView, String> {
    crate::diagnostics::unbound_request(window, "inspect_library_path", diagnostic, move || {
        let path_text = input.path.trim();
        if path_text.is_empty() || path_text.chars().any(char::is_control) {
            return Err("想法库路径无效".to_string());
        }
        let path = PathBuf::from(path_text);
        if !path.is_absolute() {
            return Err("想法库路径必须是绝对路径".to_string());
        }
        if let Some(library_id) = input.expected_library_id.as_deref() {
            Uuid::parse_str(library_id).map_err(|_| "预期库 UUID 无效".to_string())?;
        }
        let mut view = inspect_path(&path, input.expected_library_id.as_deref(), None);
        if input.relocating && matches!(view.status.as_str(), "available" | "upgradeRequired") {
            if let Err(error) =
                validate_relocated_library_at(&path, input.expected_library_id.as_deref())
            {
                view.status = "invalid".to_string();
                view.error = Some(error);
            }
        }
        Ok(view)
    })
    .await
}

#[tauri::command]
pub async fn inspect_library_creation_path(
    window: WebviewWindow,
    input: InspectLibraryCreationPathInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<LibraryCreationTargetView, String> {
    crate::diagnostics::unbound_request(
        window,
        "inspect_library_creation_path",
        diagnostic,
        move || {
            let path_text = input.path.trim();
            if path_text.is_empty() || path_text.chars().any(char::is_control) {
                return Err("新想法库路径无效".to_string());
            }
            let path = PathBuf::from(path_text);
            if !path.is_absolute() {
                return Err("新想法库路径必须是绝对路径".to_string());
            }
            Ok(inspect_library_creation_target(&path))
        },
    )
    .await
}

#[tauri::command]
pub async fn get_library_startup_state(
    window: WebviewWindow,
    app: AppHandle,
    arguments: Option<Vec<String>>,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<LibraryStartupState, String> {
    let recovery = crate::window_sessions::startup_request(&app, window.label());
    crate::diagnostics::unbound_request(
        window,
        "get_library_startup_state",
        diagnostic,
        move || {
            let catalog = load_catalog_at(&catalog_path(&app)?)?;
            let request = recovery.unwrap_or(parse_startup_request(
                arguments.unwrap_or_else(|| std::env::args().collect()),
            )?);
            Ok(resolve_startup_state(
                catalog,
                &default_vault_path(&app)?,
                request,
            ))
        },
    )
    .await
}

#[tauri::command]
pub async fn open_library_in_window(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    app: AppHandle,
    window: WebviewWindow,
    input: OpenLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    crate::diagnostics::unbound_request(
        window.clone(),
        "open_library_in_window",
        diagnostic,
        move || open_library_in_window_blocking(app, window, input),
    )
    .await
}

fn open_library_in_window_blocking(
    app: AppHandle,
    window: WebviewWindow,
    input: OpenLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    let path_text = input.path.trim();
    if path_text.is_empty() || path_text.chars().any(char::is_control) {
        return Err("想法库路径无效".to_string());
    }
    let path = PathBuf::from(path_text);
    if !path.is_absolute() {
        return Err("想法库路径必须是绝对路径".to_string());
    }
    if let Some(library_id) = input.expected_library_id.as_deref() {
        Uuid::parse_str(library_id).map_err(|_| "预期库 UUID 无效".to_string())?;
    }
    if input.relocating {
        validate_relocated_library_at(&path, input.expected_library_id.as_deref())?;
    }
    let result = initialize_and_commit_existing_library_at(
        app.state::<LibraryRegistry>().inner(),
        window.label(),
        &path,
        input.expected_library_id.as_deref(),
    )?;
    complete_window_open(&app, &window, result, false)
}

#[tauri::command]
pub async fn create_library_in_window(
    app: AppHandle,
    window: WebviewWindow,
    input: CreateLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    crate::diagnostics::unbound(window.clone(), "create_library_in_window", move || {
        create_library_in_window_blocking(app, window, input)
    })
    .await
}

fn create_library_in_window_blocking(
    app: AppHandle,
    window: WebviewWindow,
    input: CreateLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    let path_text = input.path.trim();
    if path_text.is_empty() || path_text.chars().any(char::is_control) {
        return Err("新想法库路径无效".to_string());
    }
    let path = PathBuf::from(path_text);
    if !path.is_absolute() {
        return Err("新想法库路径必须是绝对路径".to_string());
    }
    let registry = app.state::<LibraryRegistry>();
    if registry.has_window_binding(window.label())? {
        let prepared =
            prepare_new_library_switch_at(registry.inner(), window.label(), &path, &input.name)?;
        complete_prepared_library_switch(&app, &window, prepared, true)
    } else {
        let result =
            create_and_commit_library_at(registry.inner(), window.label(), &path, &input.name)?;
        complete_window_open(&app, &window, result, true)
    }
}

#[tauri::command]
pub async fn switch_library_in_window(
    app: AppHandle,
    window: WebviewWindow,
    input: OpenLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    crate::diagnostics::unbound(window.clone(), "switch_library_in_window", move || {
        switch_library_in_window_blocking(app, window, input)
    })
    .await
}

fn switch_library_in_window_blocking(
    app: AppHandle,
    window: WebviewWindow,
    input: OpenLibraryInput,
) -> Result<LibraryOpenReceipt, String> {
    let path_text = input.path.trim();
    if path_text.is_empty() || path_text.chars().any(char::is_control) {
        return Err("目标想法库路径无效".to_string());
    }
    let path = PathBuf::from(path_text);
    if !path.is_absolute() {
        return Err("目标想法库路径必须是绝对路径".to_string());
    }
    if let Some(library_id) = input.expected_library_id.as_deref() {
        Uuid::parse_str(library_id).map_err(|_| "预期库 UUID 无效".to_string())?;
    }
    if input.relocating {
        validate_relocated_library_at(&path, input.expected_library_id.as_deref())?;
    }
    let registry = app.state::<LibraryRegistry>();
    let prepared = prepare_existing_library_switch_at(
        registry.inner(),
        window.label(),
        &path,
        input.expected_library_id.as_deref(),
    )?;
    complete_prepared_library_switch(&app, &window, prepared, false)
}

#[tauri::command]
pub async fn rename_library_in_window(
    app: AppHandle,
    window: WebviewWindow,
    input: RenameLibraryInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<LibraryRenameReceipt, String> {
    let worker_window = window.clone();
    crate::diagnostics::unbound_request(window, "rename_library_in_window", diagnostic, move || {
        let name = validate_vault_name(&input.name)?;
        let title_state = app.state::<WindowTitles>();
        let titles = title_state.lock();
        let registry = app.state::<LibraryRegistry>();
        let old_context = registry.context_for_window(worker_window.label())?;
        if old_context.library_name == name {
            return Ok(LibraryRenameReceipt {
                context: old_context,
                name,
                renamed: false,
                warnings: Vec::new(),
            });
        }

        let reservation = registry.reserve_library_rename(worker_window.label(), &name)?;
        let labels = registry
            .window_labels_for_library_rename(&reservation)
            .map_err(|error| {
                cancel_rename_after_error(registry.inner(), &reservation, &app, &[], &titles, error)
            })?;
        let mut titled_windows = Vec::new();
        for label in &labels {
            let Some(target) = app.get_webview_window(label) else {
                continue;
            };
            let mut target_context = registry.context_for_window(label).map_err(|error| {
                cancel_rename_after_error(
                    registry.inner(),
                    &reservation,
                    &app,
                    &titled_windows,
                    &titles,
                    error,
                )
            })?;
            target_context.library_name = reservation.new_name.clone();
            let new_title = titles.title(label, &target_context);
            if let Err(error) = target.set_title(&new_title) {
                return Err(cancel_rename_after_error(
                    registry.inner(),
                    &reservation,
                    &app,
                    &titled_windows,
                    &titles,
                    format!("无法更新同库窗口 {label} 的标题：{error}"),
                ));
            }
            titled_windows.push(label.clone());
        }

        if let Err(error) = rename_vault_manifest_at(
            &reservation.canonical_root,
            &reservation.library_id,
            &reservation.old_name,
            &reservation.new_name,
        ) {
            return Err(cancel_rename_after_error(
                registry.inner(),
                &reservation,
                &app,
                &titled_windows,
                &titles,
                error,
            ));
        }

        let contexts = match registry.commit_library_rename(&reservation) {
            Ok(contexts) => contexts,
            Err(error) => {
                let manifest_rollback = rename_vault_manifest_at(
                    &reservation.canonical_root,
                    &reservation.library_id,
                    &reservation.new_name,
                    &reservation.old_name,
                )
                .err();
                let mut error = cancel_rename_after_error(
                    registry.inner(),
                    &reservation,
                    &app,
                    &titled_windows,
                    &titles,
                    error,
                );
                if let Some(rollback) = manifest_rollback {
                    error.push_str(&format!("；同时无法恢复旧 manifest 名称：{rollback}"));
                }
                return Err(error);
            }
        };
        let context = contexts
            .iter()
            .find_map(|(label, context)| (label == worker_window.label()).then(|| context.clone()))
            .unwrap_or_else(|| WindowLibraryContext {
                library_name: reservation.new_name.clone(),
                ..old_context
            });
        let mut warnings = Vec::new();
        if let Err(error) = record_library_rename(
            &app,
            &reservation.library_id,
            &reservation.new_name,
            &reservation.canonical_root,
        ) {
            warnings.push(format!("最近想法库记录未能同步名称：{error}"));
        }
        for (label, target_context) in &contexts {
            let Some(target) = app.get_webview_window(label) else {
                continue;
            };
            let payload = LibraryRenamedPayload {
                library_id: reservation.library_id.clone(),
                name: reservation.new_name.clone(),
                target_binding_generation: target_context.binding_generation,
            };
            if let Err(error) = target.emit(LIBRARY_RENAMED_EVENT, payload) {
                warnings.push(format!("窗口 {label} 未能立即刷新库名：{error}"));
            }
        }
        Ok(LibraryRenameReceipt {
            context,
            name: reservation.new_name,
            renamed: true,
            warnings,
        })
    })
    .await
}

#[tauri::command]
pub async fn resume_bound_library_in_window(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    app: AppHandle,
    window: WebviewWindow,
) -> Result<LibraryOpenReceipt, String> {
    let action_window = window.clone();
    crate::diagnostics::blocking_request(
        window,
        "resume_bound_library_in_window",
        diagnostic,
        move |_| resume_bound_library_in_window_blocking(app, action_window),
    )
    .await
}

fn resume_bound_library_in_window_blocking(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<LibraryOpenReceipt, String> {
    let result =
        initialize_bound_library_at(app.state::<LibraryRegistry>().inner(), window.label())?;
    complete_window_open(&app, &window, result, false)
}

#[tauri::command]
pub fn pick_library_directory(input: PickLibraryDirectoryInput) -> Result<Option<String>, String> {
    let title = match input.purpose.as_str() {
        "open" => crate::language::pick("选择已有 ThoughtRail 想法库", "Choose an existing ThoughtRail library"),
        "create" => crate::language::pick("选择用于新想法库的空文件夹", "Choose an empty folder for the new library"),
        _ => return Err("想法库文件夹选择用途无效".to_string()),
    };
    Ok(rfd::FileDialog::new()
        .set_title(title)
        .pick_folder()
        .map(|path| path.to_string_lossy().into_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::initialize_vault_at;
    use tempfile::tempdir;

    fn create_library(root: &Path) -> ExistingVaultIdentity {
        initialize_vault_at(root).unwrap();
        inspect_existing_vault_at(root).unwrap()
    }

    #[test]
    fn relocation_retains_identity_and_resources_and_updates_one_catalog_record() {
        let directory = tempdir().unwrap();
        let old = directory.path().join("old.idea-vault");
        let new = directory.path().join("new.idea-vault");
        let catalog_file = directory.path().join("libraries.json");
        let identity = create_library(&old);
        let asset = crate::asset::import_image_asset_for_test(&old,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "样本.png").unwrap();
        record_successful_open_at(&catalog_file, &identity.library_id, &identity.name, &old, 1)
            .unwrap();
        let manifest = fs::read(old.join("manifest.json")).unwrap();
        let registry = LibraryRegistry::default();
        initialize_and_commit_existing_library_at(
            &registry,
            "main",
            &old,
            Some(&identity.library_id),
        )
        .unwrap();
        registry.release_window("main").unwrap();
        assert_eq!(registry.counts().unwrap(), (0, 0));
        // Both paths are fixed children of this test's own canonical temporary root.
        assert!(fs::canonicalize(&old)
            .unwrap()
            .starts_with(fs::canonicalize(directory.path()).unwrap()));
        assert_eq!(new.parent(), Some(directory.path()));
        fs::rename(&old, &new).unwrap();
        assert_eq!(
            inspect_path(&old, Some(&identity.library_id), None).status,
            "missing"
        );
        assert_eq!(
            known_library_views(&load_catalog_at(&catalog_file).unwrap())[0]
                .name
                .as_deref(),
            Some(identity.name.as_str())
        );
        validate_relocated_library_at(&new, Some(&identity.library_id)).unwrap();
        let (_, context) = initialize_and_commit_existing_library_at(
            &registry,
            "main",
            &new,
            Some(&identity.library_id),
        )
        .unwrap();
        record_successful_open_at(
            &catalog_file,
            &context.library_id,
            &context.library_name,
            &new,
            2,
        )
        .unwrap();
        let catalog = load_catalog_at(&catalog_file).unwrap();
        assert_eq!(catalog.libraries.len(), 1);
        assert_eq!(catalog.libraries[0].library_id, identity.library_id);
        assert_eq!(
            PathBuf::from(&catalog.libraries[0].path),
            fs::canonicalize(&new).unwrap()
        );
        assert!(!old.exists());
        assert_eq!(fs::read(new.join("manifest.json")).unwrap(), manifest);
        assert_eq!(
            fs::metadata(new.join(asset.relative_path)).unwrap().len(),
            asset.size_bytes as u64
        );
    }

    #[test]
    fn relocation_rejects_wrong_identity_and_incomplete_or_changed_resources_without_writing() {
        let directory = tempdir().unwrap();
        let root = directory.path().join("sample.idea-vault");
        let identity = create_library(&root);
        let before = fs::read(root.join("manifest.json")).unwrap();
        assert!(validate_relocated_library_at(&root, None).is_err());
        assert!(
            validate_relocated_library_at(&root, Some(&Uuid::now_v7().to_string()))
                .unwrap_err()
                .contains("UUID")
        );
        let asset = crate::asset::import_image_asset_for_test(&root,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "样本.png").unwrap();
        let path = root.join(&asset.relative_path);
        let bytes = fs::read(&path).unwrap();
        fs::write(&path, vec![0; bytes.len()]).unwrap();
        assert!(
            validate_relocated_library_at(&root, Some(&identity.library_id))
                .unwrap_err()
                .contains("校验失败")
        );
        fs::remove_file(&path).unwrap();
        assert!(
            validate_relocated_library_at(&root, Some(&identity.library_id))
                .unwrap_err()
                .contains("目录不完整")
        );
        assert_eq!(fs::read(root.join("manifest.json")).unwrap(), before);
        assert!(!path.exists());
        let partial = directory.path().join("partial.idea-vault");
        fs::create_dir(&partial).unwrap();
        fs::write(partial.join("manifest.json"), before).unwrap();
        assert!(
            validate_relocated_library_at(&partial, Some(&identity.library_id))
                .unwrap_err()
                .contains("数据库")
        );
        assert!(!partial.join("vault.sqlite3").exists());
    }

    #[test]
    fn successful_open_is_atomic_deduplicated_and_updates_recency() {
        let directory = tempdir().unwrap();
        let catalog_file = directory.path().join("config").join(CATALOG_FILE_NAME);
        let first_root = directory.path().join("first.idea-vault");
        let second_root = directory.path().join("second.idea-vault");
        let first = create_library(&first_root);
        let second = create_library(&second_root);

        record_successful_open_at(
            &catalog_file,
            &first.library_id,
            &first.name,
            &first_root,
            10,
        )
        .unwrap();
        record_successful_open_at(
            &catalog_file,
            &second.library_id,
            &second.name,
            &second_root,
            20,
        )
        .unwrap();
        record_successful_open_at(
            &catalog_file,
            &first.library_id,
            &first.name,
            &first_root,
            30,
        )
        .unwrap();

        let catalog = load_catalog_at(&catalog_file).unwrap();
        assert_eq!(catalog.libraries.len(), 2);
        assert_eq!(
            catalog.last_opened_library_id.as_deref(),
            Some(first.library_id.as_str())
        );
        assert_eq!(catalog.libraries[0].library_id, first.library_id);
        assert_eq!(catalog.libraries[0].last_opened_at, 30);
    }

    #[test]
    fn catalog_rename_updates_only_the_cached_name_and_keeps_recency() {
        let directory = tempdir().unwrap();
        let catalog_file = directory.path().join("config").join(CATALOG_FILE_NAME);
        let root = directory.path().join("rename-catalog.idea-vault");
        let identity = create_library(&root);
        record_successful_open_at(
            &catalog_file,
            &identity.library_id,
            &identity.name,
            &root,
            42,
        )
        .unwrap();

        assert!(
            record_library_rename_at(&catalog_file, &identity.library_id, "改名后的库", &root)
                .unwrap()
        );
        let catalog = load_catalog_at(&catalog_file).unwrap();
        assert_eq!(catalog.libraries[0].name, "改名后的库");
        assert_eq!(catalog.libraries[0].last_opened_at, 42);
        assert_eq!(
            catalog.last_opened_library_id.as_deref(),
            Some(identity.library_id.as_str())
        );

        let before = fs::read(&catalog_file).unwrap();
        let error = record_library_rename_at(
            &catalog_file,
            &identity.library_id,
            "不应提交",
            &directory.path().join("other.idea-vault"),
        )
        .expect_err("mismatched path should fail");
        assert!(error.contains("规范路径") || error.contains("路径"));
        assert_eq!(fs::read(&catalog_file).unwrap(), before);
    }

    #[test]
    fn inherited_window_resumes_its_bound_library_instead_of_the_default_path() {
        let directory = tempdir().unwrap();
        let root = directory.path().join("alternate.idea-vault");
        let identity = create_library(&root);
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, &identity.library_id, &identity.name)
            .unwrap();

        let (info, context) = initialize_bound_library_at(&registry, "main").unwrap();

        assert_eq!(info.path, identity.canonical_root.to_string_lossy());
        assert_eq!(info.vault_id, identity.library_id);
        assert_eq!(
            context.library_path,
            identity.canonical_root.to_string_lossy()
        );
    }

    #[test]
    fn switch_preparation_keeps_the_source_bound_when_target_initialization_fails() {
        let directory = tempdir().unwrap();
        let source_root = directory.path().join("switch-source.idea-vault");
        let target_root = directory.path().join("switch-broken.idea-vault");
        let source = create_library(&source_root);
        let target = create_library(&target_root);
        fs::remove_dir_all(target_root.join("assets")).unwrap();
        fs::write(target_root.join("assets"), b"not-a-directory").unwrap();
        let registry = LibraryRegistry::default();
        let source_context = registry
            .bind_window("main", &source_root, &source.library_id, &source.name)
            .unwrap();

        let error = prepare_existing_library_switch_at(
            &registry,
            "main",
            &target_root,
            Some(&target.library_id),
        )
        .unwrap_err();

        assert!(error.contains("无法创建资源目录"));
        assert_eq!(registry.context_for_window("main").unwrap(), source_context);
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn switching_to_the_current_identity_is_an_idempotent_no_op() {
        let directory = tempdir().unwrap();
        let root = directory.path().join("switch-current.idea-vault");
        let identity = create_library(&root);
        let registry = LibraryRegistry::default();
        let source_context = registry
            .bind_window("main", &root, &identity.library_id, &identity.name)
            .unwrap();

        let prepared = prepare_existing_library_switch_at(
            &registry,
            "main",
            &root,
            Some(&identity.library_id),
        )
        .unwrap();

        assert!(prepared.reservation.is_none());
        assert_eq!(prepared.old_context, source_context);
        assert_eq!(prepared.vault.vault_id, identity.library_id);
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn prepared_switch_commits_to_the_target_without_an_unbound_interval() {
        let directory = tempdir().unwrap();
        let source_root = directory.path().join("prepared-source.idea-vault");
        let target_root = directory.path().join("prepared-target.idea-vault");
        let source = create_library(&source_root);
        let target = create_library(&target_root);
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &source_root, &source.library_id, &source.name)
            .unwrap();

        let prepared = prepare_existing_library_switch_at(
            &registry,
            "main",
            &target_root,
            Some(&target.library_id),
        )
        .unwrap();
        assert_eq!(
            registry.context_for_window("main").unwrap().library_id,
            source.library_id
        );
        let reservation = prepared.reservation.as_ref().unwrap();
        let switched = registry
            .commit_window_switch(
                reservation,
                Path::new(&prepared.vault.path),
                &prepared.vault.vault_id,
                &prepared.vault.name,
            )
            .unwrap();

        assert_eq!(switched.library_id, target.library_id);
        assert_eq!(registry.context_for_window("main").unwrap(), switched);
        assert_eq!(registry.counts().unwrap(), (1, 1));
    }

    #[test]
    fn missing_and_invalid_paths_are_reported_without_creating_them() {
        let directory = tempdir().unwrap();
        let missing = directory.path().join("missing.idea-vault");
        let missing_view = inspect_path(&missing, None, None);
        assert_eq!(missing_view.status, "missing");
        assert!(!missing.exists());

        let invalid = directory.path().join("invalid.idea-vault");
        fs::create_dir(&invalid).unwrap();
        let invalid_view = inspect_path(&invalid, None, None);
        assert_eq!(invalid_view.status, "invalid");
        assert!(!invalid.join("manifest.json").exists());
        assert!(!invalid.join("vault.sqlite3").exists());
    }

    #[test]
    fn startup_resolution_checks_path_and_uuid_as_one_identity() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("requested.idea-vault");
        let identity = create_library(&library_root);
        let request = LibraryStartupRequest {
            library_id: Some(identity.library_id.clone()),
            path: Some(library_root.to_string_lossy().into_owned()),
            ..Default::default()
        };
        let resolved = resolve_startup_state(
            LibraryCatalogFile::default(),
            &directory.path().join("default.idea-vault"),
            request,
        );
        assert_eq!(resolved.source, "explicitPath");
        assert_eq!(resolved.status, "available");

        let mismatch = resolve_startup_state(
            LibraryCatalogFile::default(),
            &directory.path().join("default.idea-vault"),
            LibraryStartupRequest {
                library_id: Some(Uuid::now_v7().to_string()),
                path: Some(library_root.to_string_lossy().into_owned()),
                ..Default::default()
            },
        );
        assert_eq!(mismatch.status, "identityMismatch");
    }

    #[test]
    fn explicit_open_reuses_one_context_for_two_unbound_windows() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("shared-open.idea-vault");
        let identity = create_library(&library_root);
        let registry = LibraryRegistry::default();
        let child_id = Uuid::now_v7().to_string();
        let child_label = format!("workspace-{child_id}");

        let (_, main) = initialize_and_commit_existing_library_at(
            &registry,
            "main",
            &library_root,
            Some(&identity.library_id),
        )
        .unwrap();
        let (_, child) = initialize_and_commit_existing_library_at(
            &registry,
            &child_label,
            &library_root,
            Some(&identity.library_id),
        )
        .unwrap();

        assert_eq!(main.library_id, identity.library_id);
        assert_eq!(child.library_id, main.library_id);
        assert_ne!(main.window_id, child.window_id);
        assert_eq!(registry.counts().unwrap(), (1, 2));
    }

    #[test]
    fn a_bound_window_cannot_upgrade_or_replace_its_library_through_open() {
        let directory = tempdir().unwrap();
        let first_root = directory.path().join("bound.idea-vault");
        let second_root = directory.path().join("upgrade-candidate.idea-vault");
        create_library(&first_root);
        create_library(&second_root);
        let registry = LibraryRegistry::default();
        initialize_and_commit_existing_library_at(&registry, "main", &first_root, None).unwrap();

        let manifest_path = second_root.join("manifest.json");
        let mut manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&manifest_path).unwrap()).unwrap();
        manifest["manifestVersion"] = serde_json::json!(1);
        manifest["name"] = serde_json::json!("");
        let legacy = serde_json::to_vec_pretty(&manifest).unwrap();
        fs::write(&manifest_path, &legacy).unwrap();

        let error =
            initialize_and_commit_existing_library_at(&registry, "main", &second_root, None)
                .unwrap_err();

        assert!(error.contains("已绑定想法库"));
        assert_eq!(fs::read(&manifest_path).unwrap(), legacy);
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn initialization_failure_cancels_the_pending_window_binding() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("broken-assets.idea-vault");
        create_library(&library_root);
        fs::remove_dir_all(library_root.join("assets")).unwrap();
        fs::write(library_root.join("assets"), b"not-a-directory").unwrap();
        let registry = LibraryRegistry::default();

        let error =
            initialize_and_commit_existing_library_at(&registry, "main", &library_root, None)
                .unwrap_err();

        assert!(error.contains("无法创建资源目录"));
        assert_eq!(registry.counts().unwrap(), (0, 0));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn explicit_creation_publishes_a_complete_named_library_then_binds() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("new.idea-vault");
        let sibling = directory.path().join("同级保留.txt");
        fs::write(&sibling, b"keep sibling").unwrap();
        fs::create_dir(&library_root).unwrap();
        #[cfg(windows)]
        let _selected_directory_guard = {
            use std::os::windows::fs::OpenOptionsExt;

            // Windows folder pickers may retain a handle without delete sharing
            // after returning the selected empty directory. Publishing must not
            // require removing that directory itself.
            fs::OpenOptions::new()
                .read(true)
                .share_mode(0x0000_0001 | 0x0000_0002)
                .custom_flags(0x0200_0000)
                .open(&library_root)
                .expect("selected directory guard should open")
        };
        let registry = LibraryRegistry::default();

        let (info, context) =
            create_and_commit_library_at(&registry, "main", &library_root, "写作资料库").unwrap();

        assert_eq!(info.name, "写作资料库");
        assert_eq!(context.library_id, info.vault_id);
        assert_eq!(context.library_name, "写作资料库");
        assert!(library_root.join("manifest.json").is_file());
        assert!(library_root.join("vault.sqlite3").is_file());
        assert!(library_root.join("assets").is_dir());
        assert_eq!(fs::read(&sibling).unwrap(), b"keep sibling");
        assert!(!fs::read_dir(directory.path())
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry
                .file_name()
                .to_string_lossy()
                .starts_with(".thoughtrail-create-")));
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(
            inspect_existing_vault_at(&library_root).unwrap().library_id,
            info.vault_id
        );
    }

    #[test]
    fn explicit_creation_rejects_nonempty_targets_without_touching_them() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("nonempty.idea-vault");
        fs::create_dir(&library_root).unwrap();
        let marker = library_root.join("保留.txt");
        fs::write(&marker, b"keep").unwrap();
        let registry = LibraryRegistry::default();

        let error =
            create_and_commit_library_at(&registry, "main", &library_root, "不应创建").unwrap_err();

        assert!(error.contains("空文件夹"));
        assert_eq!(fs::read(&marker).unwrap(), b"keep");
        assert!(!library_root.join("manifest.json").exists());
        assert_eq!(registry.counts().unwrap(), (0, 0));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn creation_target_inspection_distinguishes_empty_existing_and_nonempty_directories() {
        let directory = tempdir().unwrap();
        let empty = directory.path().join("第二资料库.idea-vault");
        fs::create_dir(&empty).unwrap();
        let empty_view = inspect_library_creation_target(&empty);
        assert_eq!(empty_view.status, "empty");
        assert_eq!(empty_view.suggested_name, "第二资料库");
        assert!(empty_view.existing_library.is_none());
        assert!(empty_view.error.is_none());

        let existing = directory.path().join("已有库.idea-vault");
        let identity = create_library(&existing);
        let existing_view = inspect_library_creation_target(&existing);
        assert_eq!(existing_view.status, "existingLibrary");
        assert_eq!(
            existing_view
                .existing_library
                .as_ref()
                .and_then(|library| library.library_id.as_deref()),
            Some(identity.library_id.as_str())
        );
        assert!(existing_view.error.unwrap().contains("打开／切换"));

        let nonempty = directory.path().join("普通非空目录");
        fs::create_dir(&nonempty).unwrap();
        let marker = nonempty.join("保留.txt");
        fs::write(&marker, b"keep").unwrap();
        let nonempty_view = inspect_library_creation_target(&nonempty);
        assert_eq!(nonempty_view.status, "nonEmpty");
        assert!(nonempty_view.existing_library.is_none());
        assert!(nonempty_view
            .error
            .unwrap()
            .contains("不会删除、覆盖或合并"));
        assert_eq!(fs::read(marker).unwrap(), b"keep");
    }

    #[test]
    fn runtime_creation_switches_only_the_requesting_window_after_publication() {
        let directory = tempdir().unwrap();
        let source_root = directory.path().join("source.idea-vault");
        let target_root = directory.path().join("target.idea-vault");
        fs::create_dir(&target_root).unwrap();
        let source = create_library(&source_root);
        let registry = LibraryRegistry::default();
        let child_id = Uuid::now_v7().to_string();
        let child_label = format!("workspace-{child_id}");
        initialize_and_commit_existing_library_at(
            &registry,
            "main",
            &source_root,
            Some(&source.library_id),
        )
        .unwrap();
        initialize_and_commit_existing_library_at(
            &registry,
            &child_label,
            &source_root,
            Some(&source.library_id),
        )
        .unwrap();

        let prepared =
            prepare_new_library_switch_at(&registry, "main", &target_root, "新运行库").unwrap();
        assert_eq!(
            registry.context_for_window("main").unwrap().library_id,
            source.library_id
        );
        assert_eq!(
            registry
                .context_for_window(&child_label)
                .unwrap()
                .library_id,
            source.library_id
        );
        assert_eq!(
            inspect_existing_vault_at(&target_root).unwrap().library_id,
            prepared.vault.vault_id
        );

        let reservation = prepared.reservation.as_ref().unwrap();
        let switched = registry
            .commit_window_switch(
                reservation,
                Path::new(&prepared.vault.path),
                &prepared.vault.vault_id,
                &prepared.vault.name,
            )
            .unwrap();
        assert_eq!(switched.library_id, prepared.vault.vault_id);
        assert_eq!(switched.library_name, "新运行库");
        assert_eq!(
            registry
                .context_for_window(&child_label)
                .unwrap()
                .library_id,
            source.library_id
        );
        assert_eq!(registry.counts().unwrap(), (2, 2));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn rejected_runtime_creation_preserves_the_source_binding_and_target_contents() {
        let directory = tempdir().unwrap();
        let source_root = directory.path().join("source.idea-vault");
        let target_root = directory.path().join("nonempty");
        let source = create_library(&source_root);
        fs::create_dir(&target_root).unwrap();
        let marker = target_root.join("保留.txt");
        fs::write(&marker, b"keep").unwrap();
        let registry = LibraryRegistry::default();
        initialize_and_commit_existing_library_at(
            &registry,
            "main",
            &source_root,
            Some(&source.library_id),
        )
        .unwrap();

        let error =
            prepare_new_library_switch_at(&registry, "main", &target_root, "不应创建").unwrap_err();

        assert!(error.contains("空文件夹"));
        assert_eq!(fs::read(marker).unwrap(), b"keep");
        assert!(!target_root.join("manifest.json").exists());
        assert_eq!(
            registry.context_for_window("main").unwrap().library_id,
            source.library_id
        );
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn duplicate_uuid_at_another_path_is_rejected_before_initialization() {
        let directory = tempdir().unwrap();
        let first_root = directory.path().join("identity-first.idea-vault");
        let second_root = directory.path().join("identity-second.idea-vault");
        let first = create_library(&first_root);
        create_library(&second_root);
        let second_manifest_path = second_root.join("manifest.json");
        let mut second_manifest: serde_json::Value =
            serde_json::from_slice(&fs::read(&second_manifest_path).unwrap()).unwrap();
        second_manifest["vaultId"] = serde_json::json!(first.library_id);
        let duplicate_identity = serde_json::to_vec_pretty(&second_manifest).unwrap();
        fs::write(&second_manifest_path, &duplicate_identity).unwrap();
        let registry = LibraryRegistry::default();
        initialize_and_commit_existing_library_at(&registry, "main", &first_root, None).unwrap();

        let error =
            initialize_and_commit_existing_library_at(&registry, "secondary", &second_root, None)
                .unwrap_err();

        assert!(error.contains("其他规范路径"));
        assert_eq!(fs::read(&second_manifest_path).unwrap(), duplicate_identity);
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn a_missing_recent_library_becomes_recoverable_state_without_recreation() {
        let directory = tempdir().unwrap();
        let library_id = Uuid::now_v7().to_string();
        let missing = directory.path().join("moved.idea-vault");
        let catalog = validate_catalog(LibraryCatalogFile {
            catalog_version: CATALOG_VERSION,
            last_opened_library_id: Some(library_id.clone()),
            libraries: vec![KnownLibraryRecord {
                library_id,
                name: "已移动的库".to_string(),
                path: missing.to_string_lossy().into_owned(),
                last_opened_at: 100,
            }],
        })
        .unwrap();

        let resolved = resolve_startup_state(
            catalog,
            &directory.path().join("default.idea-vault"),
            LibraryStartupRequest::default(),
        );

        assert_eq!(resolved.source, "recent");
        assert_eq!(resolved.status, "missing");
        assert!(!missing.exists());
    }

    #[test]
    fn future_manifest_is_rejected_without_modifying_the_library() {
        let directory = tempdir().unwrap();
        let library_root = directory.path().join("future.idea-vault");
        create_library(&library_root);
        let manifest_path = library_root.join("manifest.json");
        let original = fs::read(&manifest_path).unwrap();
        let mut manifest: serde_json::Value = serde_json::from_slice(&original).unwrap();
        manifest["schemaVersion"] = serde_json::json!(i64::MAX);
        let future = serde_json::to_vec_pretty(&manifest).unwrap();
        fs::write(&manifest_path, &future).unwrap();

        let view = inspect_path(&library_root, None, None);

        assert_eq!(view.status, "invalid");
        assert_eq!(fs::read(&manifest_path).unwrap(), future);
    }

    #[test]
    fn invalid_catalog_is_never_overwritten_by_a_successful_open_attempt() {
        let directory = tempdir().unwrap();
        let catalog_file = directory.path().join(CATALOG_FILE_NAME);
        fs::write(&catalog_file, b"{not-json").unwrap();
        let original = fs::read(&catalog_file).unwrap();
        let library_root = directory.path().join("library.idea-vault");
        let identity = create_library(&library_root);

        assert!(record_successful_open_at(
            &catalog_file,
            &identity.library_id,
            &identity.name,
            &library_root,
            42,
        )
        .is_err());
        assert_eq!(fs::read(&catalog_file).unwrap(), original);
    }

    #[test]
    fn the_just_opened_library_is_retained_when_the_catalog_is_full() {
        let directory = tempdir().unwrap();
        let catalog_file = directory.path().join(CATALOG_FILE_NAME);
        let mut libraries = Vec::new();
        for index in 0..MAX_KNOWN_LIBRARIES {
            libraries.push(KnownLibraryRecord {
                library_id: Uuid::now_v7().to_string(),
                name: format!("旧库 {index}"),
                path: directory
                    .path()
                    .join(format!("old-{index}.idea-vault"))
                    .to_string_lossy()
                    .into_owned(),
                last_opened_at: 1_000 + index as i64,
            });
        }
        let catalog = validate_catalog(LibraryCatalogFile {
            catalog_version: CATALOG_VERSION,
            last_opened_library_id: Some(libraries[0].library_id.clone()),
            libraries,
        })
        .unwrap();
        persist_catalog_at(&catalog_file, &catalog).unwrap();
        let new_root = directory.path().join("new.idea-vault");
        let identity = create_library(&new_root);

        record_successful_open_at(
            &catalog_file,
            &identity.library_id,
            &identity.name,
            &new_root,
            1,
        )
        .unwrap();

        let catalog = load_catalog_at(&catalog_file).unwrap();
        assert_eq!(catalog.libraries.len(), MAX_KNOWN_LIBRARIES);
        assert_eq!(
            catalog.last_opened_library_id.as_deref(),
            Some(identity.library_id.as_str())
        );
        assert!(catalog
            .libraries
            .iter()
            .any(|library| library.library_id == identity.library_id));
    }

    #[test]
    fn launch_presentation_rejects_invalid_options_and_normalizes_new_flow_only() {
        let parsed = parse_startup_request([
            "ThoughtRail",
            "--mode=flow",
            "--sidebar=hide",
            "--new-document",
        ])
        .unwrap();
        assert!(parsed.options.new_document);
        assert_eq!(parsed.options.mode.as_deref(), Some("quick"));
        assert_eq!(parsed.options.sidebar.as_deref(), Some("hide"));
        let flow = parse_startup_request(["ThoughtRail", "--mode=flow"]).unwrap();
        assert!(!flow.options.new_document);
        assert_eq!(flow.options.mode.as_deref(), Some("flow"));
        for args in [
            vec!["--mode=invalid"],
            vec!["--sidebar=maybe"],
            vec!["--new-document=false"],
            vec!["--mode=quick", "--mode=flow"],
            vec!["--sidebar"],
            vec!["--unknown"],
            vec!["--folder-path=父//子"],
            vec!["--folder-path=父", "--folder-path=子"],
            vec!["--new-document", "--new-document"],
        ] {
            let mut values = vec!["ThoughtRail"];
            values.extend(args);
            assert!(parse_startup_request(values).is_err());
        }
    }

    #[test]
    fn startup_argument_parser_is_strict_for_recognized_options() {
        let id = Uuid::now_v7().to_string();
        let parsed = parse_startup_request([
            "thoughtrail.exe",
            "--library-id",
            &id,
            "--library-path=C:\\Libraries\\Writer.idea-vault",
        ])
        .unwrap();
        assert_eq!(parsed.library_id.as_deref(), Some(id.as_str()));
        assert_eq!(
            parsed.path.as_deref(),
            Some("C:\\Libraries\\Writer.idea-vault")
        );
        assert!(parse_startup_request(["thoughtrail.exe", "--library-id=invalid"]).is_err());
        assert!(parse_startup_request([
            "thoughtrail.exe",
            "--library-path",
            "relative.idea-vault"
        ])
        .is_err());
    }
}
