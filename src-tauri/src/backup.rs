use crate::asset::checked_asset_path;
#[cfg(test)]
use crate::storage::initialize_vault_at;
use crate::storage::{now_millis, open_database};
use rusqlite::{backup::Backup, Connection, OpenFlags, OptionalExtension, MAIN_DB};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::WebviewWindow;
use uuid::Uuid;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
const WEEK_MS: i64 = 7 * DAY_MS;
const DAILY_KEEP: usize = 14;
const WEEKLY_KEEP: usize = 8;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum BackupKind {
    Daily,
    Weekly,
    Manual,
    Migration,
}

impl BackupKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Daily => "daily",
            Self::Weekly => "weekly",
            Self::Manual => "manual",
            Self::Migration => "migration",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupRecord {
    id: String,
    kind: BackupKind,
    created_at: i64,
    period_key: i64,
    file_name: String,
    size_bytes: u64,
    document_count: i64,
    schema_version: i64,
    database_sha256: String,
    #[serde(default)]
    asset_directory: Option<String>,
    #[serde(default)]
    asset_count: i64,
    #[serde(default)]
    asset_size_bytes: u64,
    #[serde(default)]
    asset_manifest_sha256: Option<String>,
    #[serde(default)]
    missing_assets: Vec<MissingBackupAsset>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingBackupAsset {
    relative_path: String,
    reason: String,
}

#[derive(Clone, Debug)]
struct BackupAsset {
    relative_path: String,
    sha256: String,
    size_bytes: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScheduledBackupResult {
    created: Vec<BackupRecord>,
    pruned_count: usize,
    warning: Option<String>,
}

#[derive(Default)]
pub struct BackupScheduleState {
    libraries: Mutex<HashMap<String, Arc<Mutex<Option<LastBackupCheck>>>>>,
}

struct LastBackupCheck {
    checked_at: i64,
    result: ScheduledBackupResult,
}

impl BackupScheduleState {
    fn run_once_at(
        &self,
        library_id: &str,
        vault_path: &Path,
        timestamp: i64,
    ) -> Result<ScheduledBackupResult, String> {
        let library = self
            .libraries
            .lock()
            .map_err(|_| "无法锁定定期备份库状态".to_string())?
            .entry(library_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(None)))
            .clone();
        let mut result = library
            .lock()
            .map_err(|_| "无法锁定当前想法库的定期备份状态".to_string())?;
        if let Some(last) = result.as_ref() {
            let same_day = period_key(BackupKind::Daily, timestamp)
                == period_key(BackupKind::Daily, last.checked_at);
            let same_week = period_key(BackupKind::Weekly, timestamp)
                == period_key(BackupKind::Weekly, last.checked_at);
            let elapsed = timestamp.saturating_sub(last.checked_at);
            if same_day && same_week && elapsed >= 0
                && (last.result.warning.is_none() || elapsed < 300_000)
            {
                return Ok(last.result.clone());
            }
        }
        let created = run_scheduled_backup_at(vault_path, timestamp);
        *result = Some(LastBackupCheck { checked_at: timestamp, result: created.clone() });
        Ok(created)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreDrillResult {
    backup_id: String,
    valid: bool,
    complete: bool,
    message: String,
    document_count: Option<i64>,
    schema_version: Option<i64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupIdInput {
    id: String,
}

fn backup_directory(vault_path: &Path) -> PathBuf {
    vault_path.join("backups")
}

fn period_key(kind: BackupKind, timestamp: i64) -> i64 {
    match kind {
        BackupKind::Daily => timestamp / DAY_MS,
        BackupKind::Weekly => timestamp / WEEK_MS,
        BackupKind::Manual | BackupKind::Migration => timestamp,
    }
}

fn sqlite_sidecar_path(database_path: &Path, suffix: &str) -> PathBuf {
    let mut path = database_path.as_os_str().to_os_string();
    path.push(suffix);
    PathBuf::from(path)
}

fn remove_sqlite_sidecars(database_path: &Path) -> Result<usize, String> {
    let mut removed = 0;
    for suffix in ["-wal", "-shm", "-journal"] {
        let path = sqlite_sidecar_path(database_path, suffix);
        if path.is_file() {
            fs::remove_file(&path)
                .map_err(|error| format!("无法清理备份旁路文件 {}：{error}", path.display()))?;
            removed += 1;
        }
    }
    Ok(removed)
}

// Published online snapshots are self-contained and immutable. Never open a live
// library this way, and never unlink another connection's WAL/SHM while listing.
fn open_backup_database(path: &Path) -> Result<crate::diagnostics::DatabaseConnection, String> {
    let mut uri = tauri::Url::from_file_path(path).map_err(|_| "备份数据库路径无效".to_string())?;
    uri.set_query(Some("immutable=1"));
    crate::diagnostics::open_file(
        path,
        None,
        "backup_immutable",
        std::panic::Location::caller(),
        || {
            crate::diagnostics::sql("backup.connect", || {
                Connection::open_with_flags(
                    uri.as_str(),
                    OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
                )
            })
            .map_err(|error| format!("无法打开备份数据库：{error}"))
        },
    )
}

fn hash_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|error| format!("无法读取备份文件：{error}"))?;
    let mut digest = Sha256::new();
    let mut buffer = [0_u8; 64 * 1024];
    loop {
        let read = file
            .read(&mut buffer)
            .map_err(|error| format!("无法校验备份文件：{error}"))?;
        if read == 0 {
            break;
        }
        digest.update(&buffer[..read]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

fn inspect_database(connection: &Connection) -> Result<(i64, i64), String> {
    let integrity: String = connection
        .query_row("PRAGMA integrity_check", [], |row| row.get(0))
        .map_err(|error| format!("无法执行备份完整性检查：{error}"))?;
    if integrity != "ok" {
        return Err(format!("SQLite 完整性检查失败：{integrity}"));
    }
    let schema_version = connection
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("备份缺少有效迁移记录：{error}"))?;
    let document_count = connection
        .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
        .map_err(|error| format!("无法读取备份文档：{error}"))?;
    Ok((schema_version, document_count))
}

fn inspect_database_file(path: &Path) -> Result<(i64, i64), String> {
    inspect_database(&*open_backup_database(path)?)
}

fn record_metadata_path(backups_path: &Path, record: &BackupRecord) -> Result<PathBuf, String> {
    let file_name = Path::new(&record.file_name);
    if file_name.file_name().and_then(|name| name.to_str()) != Some(record.file_name.as_str()) {
        return Err("备份元数据包含无效文件名".to_string());
    }
    Ok(backups_path.join(file_name).with_extension("json"))
}

fn record_database_path(backups_path: &Path, record: &BackupRecord) -> Result<PathBuf, String> {
    let file_name = Path::new(&record.file_name);
    if file_name.file_name().and_then(|name| name.to_str()) != Some(record.file_name.as_str()) {
        return Err("备份元数据包含无效文件名".to_string());
    }
    Ok(backups_path.join(file_name))
}

fn record_asset_directory_path(
    backups_path: &Path,
    record: &BackupRecord,
) -> Result<Option<PathBuf>, String> {
    let Some(directory) = &record.asset_directory else {
        return Ok(None);
    };
    let directory_name = Path::new(directory);
    if directory_name.file_name().and_then(|name| name.to_str()) != Some(directory.as_str()) {
        return Err("备份元数据包含无效资源目录名".to_string());
    }
    Ok(Some(backups_path.join(directory_name)))
}

fn list_database_assets(connection: &Connection) -> Result<Vec<BackupAsset>, String> {
    let assets_table_exists: bool = connection
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'assets')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查备份资源表：{error}"))?;
    if !assets_table_exists {
        return Ok(Vec::new());
    }
    let mut statement = connection
        .prepare("SELECT relative_path, sha256, size_bytes FROM assets ORDER BY relative_path ASC")
        .map_err(|error| format!("无法准备备份资源查询：{error}"))?;
    let rows = statement
        .query_map([], |row| {
            Ok(BackupAsset {
                relative_path: row.get(0)?,
                sha256: row.get(1)?,
                size_bytes: row.get(2)?,
            })
        })
        .map_err(|error| format!("无法读取备份资源清单：{error}"))?;
    let mut assets = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析备份资源清单：{error}"))?;
    assets.extend(
        crate::file_snapshot::resource_rows(connection)?
            .into_iter()
            .map(|(relative_path, sha256, size_bytes)| BackupAsset {
                relative_path,
                sha256,
                size_bytes,
            }),
    );
    assets.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(assets)
}

fn asset_manifest_hash(assets: &[BackupAsset]) -> String {
    let mut digest = Sha256::new();
    for asset in assets {
        digest.update(asset.relative_path.as_bytes());
        digest.update([0]);
        digest.update(asset.sha256.as_bytes());
        digest.update([0]);
        digest.update(asset.size_bytes.to_le_bytes());
    }
    format!("{:x}", digest.finalize())
}

fn snapshot_assets_for_backup(
    vault_path: &Path,
    database_path: &Path,
    backups_path: &Path,
    database_file_name: &str,
) -> Result<AssetSnapshot, String> {
    let connection = open_backup_database(database_path)?;
    let assets = list_database_assets(&connection)?;
    if assets.is_empty() {
        return Ok(AssetSnapshot::default());
    }
    let directory_name = format!("{database_file_name}.assets");
    let final_directory = backups_path.join(&directory_name);
    let temporary_directory = backups_path.join(format!("{directory_name}.tmp-{}", Uuid::now_v7()));
    fs::create_dir(&temporary_directory)
        .map_err(|error| format!("无法创建备份资源临时目录：{error}"))?;

    let prior_directories: Vec<_> = read_backup_records(backups_path)?
        .iter()
        .filter_map(|record| {
            record_asset_directory_path(backups_path, record)
                .ok()
                .flatten()
        })
        .collect();
    let mut missing_assets = Vec::new();
    let copy_result = (|| -> Result<u64, String> {
        let mut total_size = 0_u64;
        for asset in &assets {
            if asset.size_bytes < 0 || asset.sha256.len() != 64 {
                return Err("资源清单包含无效大小或散列".to_string());
            }
            let source = checked_asset_path(vault_path, &asset.relative_path)?;
            let relative_inside_assets = Path::new(&asset.relative_path)
                .strip_prefix("assets")
                .map_err(|_| "资源资源不在 assets 目录中".to_string())?;
            let destination = temporary_directory.join(relative_inside_assets);
            let parent = destination
                .parent()
                .ok_or_else(|| "备份资源目标目录无效".to_string())?;
            fs::create_dir_all(parent)
                .map_err(|error| format!("无法创建备份资源子目录：{error}"))?;
            let copied = (|| -> Result<(), String> {
                let metadata =
                    fs::metadata(&source).map_err(|error| format!("无法读取资源：{error}"))?;
                if !metadata.is_file() || metadata.len() != asset.size_bytes as u64 {
                    return Err("资源大小与记录不一致".into());
                }
                // A reused file belongs to a prior backup, never to working assets.
                // Verify both sources before linking; unsupported volumes fall back
                // to an independent copy without changing the portable layout.
                let prior = prior_directories
                    .iter()
                    .map(|directory| directory.join(relative_inside_assets))
                    .find(|path| {
                        fs::metadata(path).is_ok_and(|m| m.is_file() && m.len() == metadata.len())
                            && hash_file(path).is_ok_and(|hash| hash == asset.sha256)
                    });
                if let Some(prior) = prior {
                    if hash_file(&source)? != asset.sha256 {
                        return Err("资源内容校验失败".into());
                    }
                    if fs::hard_link(prior, &destination).is_ok() {
                        return Ok(());
                    }
                }
                fs::copy(&source, &destination)
                    .map_err(|error| format!("无法复制备份资源：{error}"))?;
                if hash_file(&destination)? != asset.sha256 {
                    return Err("资源复制后校验失败".into());
                }
                Ok(())
            })();
            if let Err(reason) = copied {
                let _ = fs::remove_file(&destination);
                missing_assets.push(MissingBackupAsset {
                    relative_path: asset.relative_path.clone(),
                    reason,
                });
                continue;
            }
            total_size = total_size.saturating_add(asset.size_bytes as u64);
        }
        Ok(total_size)
    })();

    let total_size = match copy_result {
        Ok(size) => size,
        Err(error) => {
            let _ = fs::remove_dir_all(&temporary_directory);
            return Err(error);
        }
    };
    if let Err(error) = fs::rename(&temporary_directory, &final_directory) {
        let _ = fs::remove_dir_all(&temporary_directory);
        return Err(format!("无法提交备份资源目录：{error}"));
    }
    Ok(AssetSnapshot {
        directory: Some(directory_name),
        count: assets.len() as i64,
        size_bytes: total_size,
        manifest: Some(asset_manifest_hash(&assets)),
        missing_assets,
    })
}

#[derive(Default)]
struct AssetSnapshot {
    directory: Option<String>,
    count: i64,
    size_bytes: u64,
    manifest: Option<String>,
    missing_assets: Vec<MissingBackupAsset>,
}

fn write_record(backups_path: &Path, record: &BackupRecord) -> Result<(), String> {
    let metadata_path = record_metadata_path(backups_path, record)?;
    atomic_json(&metadata_path, record)
}

fn atomic_json(path: &Path, value: &impl Serialize) -> Result<(), String> {
    use std::io::Write;
    let mut file = tempfile::NamedTempFile::new_in(path.parent().ok_or("备份清单路径无效")?)
        .map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec_pretty(value).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    file.as_file().sync_all().map_err(|e| e.to_string())?;
    file.persist(path)
        .map_err(|e| format!("备份清单未能提交：{}", e.error))?;
    Ok(())
}

fn list_backups_at(vault_path: &Path) -> Result<Vec<BackupRecord>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let backups_path = backup_directory(vault_path);
    recover_resource_releases(vault_path)?;
    read_backup_records(&backups_path)
}

fn read_backup_records(backups_path: &Path) -> Result<Vec<BackupRecord>, String> {
    let entries =
        fs::read_dir(backups_path).map_err(|error| format!("无法读取备份目录：{error}"))?;
    let mut records = Vec::new();
    for entry in entries {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) != Some("json") {
            continue;
        }
        let text = match fs::read_to_string(&path) {
            Ok(text) => text,
            Err(_) => continue,
        };
        let record: BackupRecord = match serde_json::from_str(&text) {
            Ok(record) => record,
            Err(_) => continue,
        };
        let database_path = match record_database_path(backups_path, &record) {
            Ok(path) => path,
            Err(_) => continue,
        };
        if database_path.is_file() {
            records.push(record);
        }
    }
    records.sort_by_key(|record| std::cmp::Reverse(record.created_at));
    Ok(records)
}

fn visible_backup_resource(db: &Connection, relative: &str) -> Result<bool, String> {
    let supports_privacy: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_documents')",
        [], |row| row.get(0),
    ).map_err(|error| error.to_string())?;
    if !supports_privacy { return Ok(true); }
    let resource: Option<(String, String)> = db.query_row(
        "SELECT id,'image' FROM assets WHERE relative_path=?1
         UNION ALL SELECT id,'file' FROM file_snapshots WHERE relative_path=?1 LIMIT 1",
        [relative], |row| Ok((row.get(0)?, row.get(1)?)),
    ).optional().map_err(|error| error.to_string())?;
    if let Some((id, kind)) = resource {
        return crate::resource_maintenance::public_resource(db, &kind, &id);
    }
    Ok(false)
}

// Manifest paths/reasons are archival data. Only return a resource path to the
// ordinary UI if both the live vault and this backup allow it to be disclosed.
fn present_missing_assets(vault: &Path, record: &BackupRecord, missing: &mut [MissingBackupAsset]) {
    if missing.is_empty() { return; }
    let live = open_database(vault).ok();
    let archived = record_database_path(&backup_directory(vault), record)
        .and_then(|path| open_backup_database(&path)).ok();
    for (index, item) in missing.iter_mut().enumerate() {
        let visible = live.as_ref().zip(archived.as_ref()).is_some_and(|(live, archived)| {
            visible_backup_resource(live, &item.relative_path).unwrap_or(false) &&
                visible_backup_resource(archived, &item.relative_path).unwrap_or(false)
        });
        if visible { continue; }
        item.relative_path = format!("资源 {}", index + 1);
        item.reason = match item.reason.as_str() {
            "资源大小与记录不一致" => "资源大小与记录不一致",
            "资源内容校验失败" | "资源复制后校验失败" => "资源内容校验失败",
            reason if reason.starts_with("无法复制") => "无法复制资源",
            _ => "资源缺失或无法读取",
        }.into();
    }
}

fn backup_record_for_display(vault: &Path, mut record: BackupRecord) -> BackupRecord {
    let mut missing = std::mem::take(&mut record.missing_assets);
    present_missing_assets(vault, &record, &mut missing);
    record.missing_assets = missing;
    record
}

fn create_backup_from_source_at(
    vault_path: &Path,
    source: &Connection,
    kind: BackupKind,
    timestamp: i64,
    file_prefix: &str,
) -> Result<BackupRecord, String> {
    let backups_path = backup_directory(vault_path);
    recover_resource_releases(vault_path)?;
    let gate = crate::resource_maintenance::gate(vault_path)?;
    let _guard = gate.read().map_err(|_| "无法锁定备份资源")?;
    let id = Uuid::now_v7().to_string();
    let key = period_key(kind, timestamp);
    let file_name = format!("{file_prefix}-{key}-{id}.sqlite3");
    let final_path = backups_path.join(&file_name);
    let temporary_path = backups_path.join(format!("{file_name}.tmp"));
    if let Err(error) = crate::diagnostics::measure("backup.database", || {
        source
            .backup(MAIN_DB, &temporary_path, None)
            .map_err(|e| e.to_string())
    }) {
        let _ = fs::remove_file(&temporary_path);
        let _ = remove_sqlite_sidecars(&temporary_path);
        return Err(format!("SQLite 在线备份失败：{error}"));
    }
    let (schema_version, document_count) = match inspect_database_file(&temporary_path) {
        Ok(result) => result,
        Err(error) => {
            let _ = fs::remove_file(&temporary_path);
            let _ = remove_sqlite_sidecars(&temporary_path);
            return Err(error);
        }
    };
    remove_sqlite_sidecars(&temporary_path)?;
    fs::rename(&temporary_path, &final_path)
        .map_err(|error| format!("无法提交备份数据库：{error}"))?;
    let metadata =
        fs::metadata(&final_path).map_err(|error| format!("无法读取备份大小：{error}"))?;
    let database_sha256 = match hash_file(&final_path) {
        Ok(hash) => hash,
        Err(error) => {
            let _ = fs::remove_file(&final_path);
            let _ = remove_sqlite_sidecars(&final_path);
            return Err(error);
        }
    };
    let media = match crate::diagnostics::measure("backup.media", || {
        snapshot_assets_for_backup(vault_path, &final_path, &backups_path, &file_name)
    }) {
        Ok(snapshot) => snapshot,
        Err(error) => {
            let _ = fs::remove_file(&final_path);
            let _ = remove_sqlite_sidecars(&final_path);
            return Err(format!("资源资源备份失败：{error}"));
        }
    };
    let record = BackupRecord {
        id,
        kind,
        created_at: timestamp,
        period_key: key,
        file_name,
        size_bytes: metadata.len(),
        document_count,
        schema_version,
        database_sha256,
        asset_directory: media.directory,
        asset_count: media.count,
        asset_size_bytes: media.size_bytes,
        asset_manifest_sha256: media.manifest,
        missing_assets: media.missing_assets,
    };
    if let Err(error) = write_record(&backups_path, &record) {
        let _ = fs::remove_file(&final_path);
        let _ = remove_sqlite_sidecars(&final_path);
        if let Ok(Some(asset_path)) = record_asset_directory_path(&backups_path, &record) {
            let _ = fs::remove_dir_all(asset_path);
        }
        return Err(error);
    }
    Ok(record)
}

pub(crate) fn create_backup_at(
    vault_path: &Path,
    kind: BackupKind,
    timestamp: i64,
) -> Result<BackupRecord, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let source = open_database(vault_path)?;
    create_backup_from_source_at(vault_path, &source, kind, timestamp, kind.as_str())
}

pub(crate) fn create_migration_backup_at(
    vault_path: &Path,
    source: &Connection,
    from_version: i64,
    to_version: i64,
) -> Result<BackupRecord, String> {
    let timestamp = now_millis()?;
    create_backup_from_source_at(
        vault_path,
        source,
        BackupKind::Migration,
        timestamp,
        &format!("migration-v{from_version}-to-v{to_version}"),
    )
    .map_err(|error| format!("迁移前保护备份失败，数据库未升级：{error}"))
}

fn validate_backup_assets_at(
    backups_path: &Path,
    record: &BackupRecord,
    database_path: &Path,
    live_vault: Option<&Path>,
) -> Result<Vec<MissingBackupAsset>, String> {
    let connection = open_backup_database(database_path)?;
    let assets = list_database_assets(&connection)?;
    if assets.len() as i64 != record.asset_count {
        return Err("备份资源数量与数据库清单不一致".to_string());
    }
    if assets.is_empty() {
        if record.asset_directory.is_some()
            || record.asset_size_bytes != 0
            || record.asset_manifest_sha256.is_some()
        {
            return Err("空资源备份包含不一致的资源元数据".to_string());
        }
        if !record.missing_assets.is_empty() {
            return Err("空资源备份包含无效缺件记录".into());
        }
        return Ok(Vec::new());
    }
    let directory = record_asset_directory_path(backups_path, record)?
        .ok_or_else(|| "备份缺少资源资源目录记录".to_string())?;
    let expected_manifest = asset_manifest_hash(&assets);
    if record.asset_manifest_sha256.as_deref() != Some(expected_manifest.as_str()) {
        return Err("备份资源清单校验和不匹配".to_string());
    }
    let mut total_size = 0_u64;
    let mut missing = record.missing_assets.clone();
    let missing_paths: std::collections::HashSet<_> =
        missing.iter().map(|item| &item.relative_path).collect();
    if missing_paths.len() != missing.len()
        || missing_paths
            .iter()
            .any(|path| !assets.iter().any(|asset| &asset.relative_path == *path))
    {
        return Err("备份缺件记录与数据库资源清单不一致".into());
    }
    for asset in &assets {
        if record
            .missing_assets
            .iter()
            .any(|item| item.relative_path == asset.relative_path)
        {
            continue;
        }
        let safe_relative = checked_asset_path(Path::new(""), &asset.relative_path)?;
        let relative_inside_assets = safe_relative
            .strip_prefix("assets")
            .map_err(|_| "备份资源路径不在 assets 目录中".to_string())?;
        let path = directory.join(relative_inside_assets);
        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) => {
                missing.push(MissingBackupAsset {
                    relative_path: asset.relative_path.clone(),
                    reason: format!("备份资源无法读取：{error}"),
                });
                total_size = total_size.saturating_add(asset.size_bytes as u64);
                continue;
            }
        };
        if metadata.len() != asset.size_bytes as u64 || hash_file(&path)? != asset.sha256 {
            let visible = live_vault.and_then(|vault| open_database(vault).ok()).is_some_and(|db| {
                visible_backup_resource(&db, &asset.relative_path).unwrap_or(false) &&
                    visible_backup_resource(&connection, &asset.relative_path).unwrap_or(false)
            });
            return Err(if visible {
                format!("备份资源 {} 校验失败", asset.relative_path)
            } else {
                "备份资源内容校验失败".into()
            });
        }
        total_size = total_size.saturating_add(metadata.len());
    }
    if total_size != record.asset_size_bytes {
        return Err("备份资源总大小与元数据不一致".to_string());
    }
    Ok(missing)
}

fn validate_backup_record_at(
    backups_path: &Path,
    record: &BackupRecord,
    live_vault: Option<&Path>,
) -> Result<(i64, i64, Vec<MissingBackupAsset>), String> {
    let database_path = record_database_path(backups_path, record)?;
    let metadata =
        fs::metadata(&database_path).map_err(|error| format!("无法读取备份大小：{error}"))?;
    if metadata.len() != record.size_bytes {
        return Err("备份大小与记录不一致".to_string());
    }
    let actual_hash = hash_file(&database_path)?;
    if actual_hash != record.database_sha256 {
        return Err("备份校验和不匹配".to_string());
    }
    let (schema_version, document_count) = inspect_database_file(&database_path)?;
    if schema_version != record.schema_version || document_count != record.document_count {
        return Err("备份内容与元数据不一致".to_string());
    }
    let missing = validate_backup_assets_at(backups_path, record, &database_path, live_vault)?;
    Ok((schema_version, document_count, missing))
}

fn prune_backups_at(vault_path: &Path) -> Result<usize, String> {
    let backups_path = backup_directory(vault_path);
    let records = list_backups_at(vault_path)?;
    let gate = crate::resource_maintenance::gate(vault_path)?;
    let _guard = gate.write().map_err(|_| "无法保护备份清理")?;
    let mut removed = 0;
    for (kind, keep) in [
        (BackupKind::Daily, DAILY_KEEP),
        (BackupKind::Weekly, WEEKLY_KEEP),
    ] {
        let matching: Vec<_> = records
            .iter()
            .filter(|record| record.kind == kind)
            .skip(keep)
            .collect();
        for record in matching {
            let database_path = record_database_path(&backups_path, record)?;
            let metadata_path = record_metadata_path(&backups_path, record)?;
            if let Some(asset_directory) = record_asset_directory_path(&backups_path, record)? {
                if asset_directory.is_dir() {
                    fs::remove_dir_all(&asset_directory)
                        .map_err(|error| format!("无法删除过期备份资源：{error}"))?;
                }
            }
            if database_path.is_file() {
                fs::remove_file(&database_path)
                    .map_err(|error| format!("无法删除过期备份：{error}"))?;
            }
            remove_sqlite_sidecars(&database_path)?;
            if metadata_path.is_file() {
                fs::remove_file(&metadata_path)
                    .map_err(|error| format!("无法删除过期备份元数据：{error}"))?;
            }
            removed += 1;
        }
    }
    Ok(removed)
}

fn run_scheduled_backup_at(vault_path: &Path, timestamp: i64) -> ScheduledBackupResult {
    let mut created = Vec::new();
    let mut warnings = Vec::new();
    let records = match list_backups_at(vault_path) {
        Ok(records) => records,
        Err(error) => {
            return ScheduledBackupResult {
                created,
                pruned_count: 0,
                warning: Some(error),
            };
        }
    };
    for kind in [BackupKind::Daily, BackupKind::Weekly] {
        let key = period_key(kind, timestamp);
        let mut valid_period_backup_exists = false;
        for record in records
            .iter()
            .filter(|record| record.kind == kind && record.period_key == key)
        {
            // The scheduler caches warnings across windows and privacy changes.
            // File-specific detail is resolved when a user verifies the backup.
            match validate_backup_record_at(&backup_directory(vault_path), record, None) {
                Ok((_, _, missing)) => {
                    valid_period_backup_exists = true;
                    if !missing.is_empty() {
                        warnings.push(format!(
                            "不完整备份 {}：{} 项资源缺失，数据库仍可恢复",
                            record.id,
                            missing.len()
                        ));
                    }
                    break;
                }
                Err(error) => warnings.push(format!(
                    "{}备份 {} 已损坏，将创建替代备份：{error}",
                    kind.as_str(),
                    record.id
                )),
            }
        }
        if valid_period_backup_exists {
            continue;
        }
        match create_backup_at(vault_path, kind, timestamp) {
            Ok(record) => {
                if !record.missing_assets.is_empty() {
                    warnings.push(format!(
                        "不完整备份 {}：{} 项资源未备份，数据库已保存",
                        record.id,
                        record.missing_assets.len()
                    ));
                }
                created.push(record);
            }
            Err(error) => warnings.push(error),
        }
    }
    let pruned_count = match prune_backups_at(vault_path) {
        Ok(count) => count,
        Err(error) => {
            warnings.push(error);
            0
        }
    };
    ScheduledBackupResult {
        created,
        pruned_count,
        warning: (!warnings.is_empty()).then(|| warnings.join("；")),
    }
}

pub(crate) fn run_restore_drill_at(
    vault_path: &Path,
    backup_id: &str,
) -> Result<RestoreDrillResult, String> {
    Uuid::parse_str(backup_id).map_err(|_| "备份 UUID 无效".to_string())?;
    let records = list_backups_at(vault_path)?;
    let gate = crate::resource_maintenance::gate(vault_path)?;
    let _guard = gate.read().map_err(|_| "无法保护恢复验证")?;
    let record = records
        .into_iter()
        .find(|record| record.id == backup_id)
        .ok_or_else(|| "备份不存在".to_string())?;
    let database_path = record_database_path(&backup_directory(vault_path), &record)?;
    let asset_count = record.asset_count;
    let verification = (|| -> Result<(i64, i64, Vec<MissingBackupAsset>), String> {
        let (_, _, mut missing) = validate_backup_record_at(&backup_directory(vault_path), &record, Some(vault_path))?;
        let source = open_backup_database(&database_path)?;
        let mut restored = crate::diagnostics::open_file(
            Path::new(&Uuid::now_v7().to_string()),
            None,
            "restore_memory",
            std::panic::Location::caller(),
            || {
                crate::diagnostics::sql("backup.memory_connect", Connection::open_in_memory)
                    .map_err(|error| format!("无法创建隔离恢复库：{error}"))
            },
        )?;
        {
            let backup = Backup::new(&source, &mut restored)
                .map_err(|error| format!("无法开始隔离恢复：{error}"))?;
            backup
                .run_to_completion(100, Duration::from_millis(1), None)
                .map_err(|error| format!("隔离恢复失败：{error}"))?;
        }
        let (schema, documents) = inspect_database(&restored)?;
        present_missing_assets(vault_path, &record, &mut missing);
        Ok((schema, documents, missing))
    })();
    Ok(match verification {
        Ok((schema_version, document_count, missing)) => RestoreDrillResult {
            backup_id: record.id,
            valid: true,
            complete: missing.is_empty(),
            message: if missing.is_empty() {
                format!("隔离恢复成功；已校验 {asset_count} 个资源，当前想法库未被修改")
            } else {
                format!(
                    "不完整备份：数据库隔离恢复成功，{} 个资源不可恢复：{}。当前想法库未被修改",
                    missing.len(),
                    missing
                        .iter()
                        .map(|item| format!("{}（{}）", item.relative_path, item.reason))
                        .collect::<Vec<_>>()
                        .join("；")
                )
            },
            document_count: Some(document_count),
            schema_version: Some(schema_version),
        },
        Err(error) => RestoreDrillResult {
            backup_id: record.id,
            valid: false,
            complete: false,
            message: error,
            document_count: None,
            schema_version: None,
        },
    })
}

#[tauri::command]
pub async fn run_scheduled_backup(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
) -> Result<ScheduledBackupResult, String> {
    use tauri::Manager;
    let binding = window.state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    let app = window.app_handle().clone();
    crate::diagnostics::blocking_request(
        window,
        "run_scheduled_backup",
        diagnostic,
        move |vault_path| {
            if vault_path != Path::new(&binding.library_path) {
                return Err("窗口已切换想法库，请在当前库重新检查备份".into());
            }
            crate::storage::ensure_vault_ready_at(&vault_path)?;
            let mut result = app.state::<BackupScheduleState>()
                .run_once_at(&binding.library_id, &vault_path, now_millis()?)?;
            result.created = result.created.into_iter().map(|record| backup_record_for_display(&vault_path, record)).collect();
            Ok(result)
        },
    )
    .await
}

#[derive(Deserialize, Serialize)]
struct ResourceReleaseJournal {
    previous_hash: String,
    staged_file: String,
    record: BackupRecord,
    payload_directory: Option<String>,
    payloads: Vec<String>,
}

fn journal_paths(backups: &Path) -> Result<Vec<PathBuf>, String> {
    let mut paths = Vec::new();
    for entry in fs::read_dir(backups).map_err(|e| e.to_string())? {
        let path = entry.map_err(|e| e.to_string())?.path();
        if path
            .extension()
            .is_some_and(|ext| ext == "resource-release")
        {
            paths.push(path);
        }
    }
    Ok(paths)
}

#[cfg(test)]
thread_local! { static RELEASE_INTERRUPTION: std::cell::Cell<u8> = const { std::cell::Cell::new(0) }; }

fn finish_resource_release(
    backups: &Path,
    journal_path: &Path,
    report: &mut crate::resource_maintenance::ResourceCleanupReport,
) -> Result<(), String> {
    let journal: ResourceReleaseJournal =
        serde_json::from_slice(&fs::read(journal_path).map_err(|e| e.to_string())?)
            .map_err(|e| format!("资源释放记录损坏，未继续删除：{e}"))?;
    if Path::new(&journal.staged_file)
        .file_name()
        .and_then(|n| n.to_str())
        != Some(&journal.staged_file)
        || !journal.staged_file.ends_with(".release.sqlite3")
    {
        return Err("资源释放暂存路径无效".into());
    }
    let database = record_database_path(backups, &journal.record)?;
    let staged = backups.join(&journal.staged_file);
    let current_hash = hash_file(&database)?;
    if current_hash != journal.record.database_sha256 {
        if current_hash != journal.previous_hash
            || hash_file(&staged)? != journal.record.database_sha256
        {
            return Err("备份在资源释放期间发生变化，未覆盖或删除".into());
        }
        fs::rename(&staged, &database).map_err(|e| format!("无法提交释放状态：{e}"))?;
    }
    inspect_database_file(&database)?;
    #[cfg(test)]
    if RELEASE_INTERRUPTION.get() == 1 {
        RELEASE_INTERRUPTION.set(0);
        return Err("test: interrupted before manifest".into());
    }
    write_record(backups, &journal.record)?;
    #[cfg(test)]
    if RELEASE_INTERRUPTION.get() == 2 {
        RELEASE_INTERRUPTION.set(0);
        return Err("test: interrupted before unlink".into());
    }
    if let Some(directory) = &journal.payload_directory {
        let mut path_record = journal.record.clone();
        path_record.asset_directory = Some(directory.clone());
        let directory =
            record_asset_directory_path(backups, &path_record)?.ok_or("备份资源目录无效")?;
        let root = fs::canonicalize(backups).map_err(|e| e.to_string())?;
        for relative in &journal.payloads {
            let safe = checked_asset_path(Path::new(""), relative)?;
            let payload = directory.join(safe.strip_prefix("assets").map_err(|_| "无效资源路径")?);
            if payload.exists() {
                let resolved = fs::canonicalize(&payload).map_err(|e| e.to_string())?;
                if !resolved.starts_with(&root) {
                    return Err("备份资源越出备份目录，未删除".into());
                }
            }
            let (bytes, freed) = crate::resource_maintenance::unlink_payload(&payload)?;
            report.removed_logical_bytes += bytes;
            report.freed_bytes += freed;
        }
    }
    fs::remove_file(journal_path).map_err(|e| e.to_string())?;
    if staged.is_file() && hash_file(&staged)? == journal.record.database_sha256 {
        fs::remove_file(&staged).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn recover_resource_releases(vault: &Path) -> Result<(), String> {
    let backups = backup_directory(vault);
    let pending = journal_paths(&backups)?;
    if pending.is_empty() {
        return Ok(());
    }
    let gate = crate::resource_maintenance::gate(vault)?;
    let _guard = gate.write().map_err(|_| "无法恢复资源释放记录")?;
    for journal in journal_paths(&backups)? {
        finish_resource_release(&backups, &journal, &mut Default::default())?;
    }
    Ok(())
}

// Caller holds the library's exclusive resource-maintenance guard. A small
// durable intent record makes database/manifest replacement retryable; bytes
// are removed only after both authoritative files describe the release.
pub(crate) fn release_snapshot_payloads_at(
    vault: &Path,
    snapshots: &[crate::file_snapshot::FileSnapshot],
    report: &mut crate::resource_maintenance::ResourceCleanupReport,
) {
    let backups = backup_directory(vault);
    let result = (|| -> Result<(), String> {
        for journal in journal_paths(&backups)? {
            finish_resource_release(&backups, &journal, report)?;
        }
        for record in read_backup_records(&backups)? {
            let update = (|| -> Result<(), String> {
                let database = record_database_path(&backups, &record)?;
                if hash_file(&database)? != record.database_sha256 {
                    return Err("备份数据库校验失败，未修改".into());
                }
                let source = open_backup_database(&database)?;
                let exists: bool = source.query_row("SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='file_snapshots' AND type='table')",[],|r|r.get(0)).map_err(|e|e.to_string())?;
                if !exists {
                    return Ok(());
                }
                // Inspect this snapshot as it stood at backup time. Older schemas
                // have no privacy records and remain readable without migration.
                let has_private_table: bool = source.query_row(
                    "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_documents')",
                    [], |r| r.get(0),
                ).map_err(|e| e.to_string())?;
                let mut selected = Vec::new();
                let mut protected = false;
                for snapshot in snapshots {
                    let matches: bool = source.query_row("SELECT EXISTS(SELECT 1 FROM file_snapshots WHERE id=?1 AND sha256=?2 AND size_bytes=?3 AND relative_path=?4)", rusqlite::params![snapshot.id,snapshot.sha256,snapshot.size_bytes,snapshot.relative_path],|r|r.get(0)).map_err(|e|e.to_string())?;
                    if !matches || crate::file_snapshot::content_state(&source, &snapshot.id)? != "snapshot" {
                        continue;
                    }
                    if has_private_table && crate::resource_maintenance::privately_referenced(&source, "file", &snapshot.id)? {
                        protected = true;
                        continue;
                    }
                    selected.push(snapshot);
                }
                if protected {
                    report.failures.push(format!("备份 {}：部分文件快照仍受保护，已保留其内容。", record.id));
                }
                if selected.is_empty() {
                    return Ok(());
                }
                let staged_file = format!("{}.release.sqlite3", Uuid::now_v7());
                let staged = backups.join(&staged_file);
                source
                    .backup(MAIN_DB, &staged, None)
                    .map_err(|e| format!("无法准备备份释放副本：{e}"))?;
                drop(source);
                let mut connection = crate::diagnostics::open_file(
                    &staged,
                    Some(vault),
                    "backup_staging",
                    std::panic::Location::caller(),
                    || {
                        crate::diagnostics::sql("backup.staging_connect", || {
                            Connection::open(&staged)
                        })
                        .map_err(|e| e.to_string())
                    },
                )?;
                connection
                    .pragma_update(None, "journal_mode", "DELETE")
                    .map_err(|e| e.to_string())?;
                connection
                    .pragma_update(None, "synchronous", "FULL")
                    .map_err(|e| e.to_string())?;
                {
                    let tx = connection
                        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
                        .map_err(|e| e.to_string())?;
                    tx.execute_batch("CREATE TABLE IF NOT EXISTS file_snapshot_states (snapshot_id TEXT PRIMARY KEY REFERENCES file_snapshots(id) ON DELETE CASCADE,state TEXT NOT NULL CHECK(state IN ('pathOnly','released')),changed_at INTEGER NOT NULL)").map_err(|e|e.to_string())?;
                    for snapshot in &selected {
                        tx.execute("INSERT INTO file_snapshot_states VALUES(?1,'released',?2) ON CONFLICT(snapshot_id) DO UPDATE SET state='released',changed_at=excluded.changed_at", rusqlite::params![snapshot.id,now_millis()?]).map_err(|e|e.to_string())?;
                    }
                    tx.commit().map_err(|e| e.to_string())?;
                }
                let assets = list_database_assets(&connection)?;
                let (schema, documents) = inspect_database(&connection)?;
                drop(connection);
                let mut updated = record.clone();
                updated.size_bytes = fs::metadata(&staged).map_err(|e| e.to_string())?.len();
                updated.database_sha256 = hash_file(&staged)?;
                updated.schema_version = schema;
                updated.document_count = documents;
                updated.asset_count = assets.len() as i64;
                updated.missing_assets.retain(|missing| {
                    assets
                        .iter()
                        .any(|a| a.relative_path == missing.relative_path)
                });
                updated.asset_size_bytes = assets
                    .iter()
                    .filter(|asset| {
                        !updated
                            .missing_assets
                            .iter()
                            .any(|m| m.relative_path == asset.relative_path)
                    })
                    .map(|a| a.size_bytes.max(0) as u64)
                    .sum();
                updated.asset_manifest_sha256 =
                    (!assets.is_empty()).then(|| asset_manifest_hash(&assets));
                if assets.is_empty() {
                    updated.asset_directory = None;
                }
                let journal = ResourceReleaseJournal {
                    previous_hash: record.database_sha256.clone(),
                    staged_file,
                    record: updated,
                    payload_directory: record.asset_directory.clone(),
                    payloads: selected.iter().map(|s| s.relative_path.clone()).collect(),
                };
                let journal_path = backups.join(format!("{}.resource-release", record.id));
                atomic_json(&journal_path, &journal)?;
                finish_resource_release(&backups, &journal_path, report)?;
                Ok(())
            })();
            if let Err(error) = update {
                report.failures.push(format!("备份 {}：{error}", record.id));
            }
        }
        Ok(())
    })();
    if let Err(error) = result {
        report
            .failures
            .push(format!("旧备份资源处理未完成：{error}"));
    }
}

#[tauri::command]
pub async fn create_manual_backup(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
) -> Result<BackupRecord, String> {
    crate::diagnostics::blocking_request(window, "create_manual_backup", diagnostic, |path| {
        create_backup_at(&path, BackupKind::Manual, now_millis()?).map(|record| backup_record_for_display(&path, record))
    })
    .await
}

#[tauri::command]
pub async fn list_backups(window: WebviewWindow) -> Result<Vec<BackupRecord>, String> {
    crate::diagnostics::blocking(window, "list_backups", |path| {
        Ok(list_backups_at(&path)?.into_iter().map(|record| backup_record_for_display(&path, record)).collect())
    }).await
}

#[tauri::command]
pub async fn run_restore_drill(
    window: WebviewWindow,
    input: BackupIdInput,
) -> Result<RestoreDrillResult, String> {
    crate::diagnostics::blocking(window, "run_restore_drill", move |path| {
        run_restore_drill_at(&path, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn open_backup_directory(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<String, String> {
    crate::diagnostics::blocking_request(
        window,
        "open_backup_directory",
        diagnostic,
        move |vault_path| {
            crate::storage::ensure_vault_ready_at(&vault_path)?;
            let path = backup_directory(&vault_path);
            if !path.is_dir() {
                return Err("备份位置不是有效目录".into());
            }
            crate::file_snapshot::open_default(&path)
                .map_err(|error| format!("无法打开备份目录：{error}"))?;
            Ok(path.to_string_lossy().into_owned())
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_release_recovers_manifest_before_removing_backup_bytes() {
        for interruption in [1, 2] {
            let root = tempfile::tempdir().unwrap();
            let vault = root.path().join("vault");
            initialize_vault_at(&vault).unwrap();
            let original = root.path().join("chosen-test.txt");
            fs::write(&original, b"saved test payload").unwrap();
            let snapshot = crate::file_snapshot::import_at(&vault, &original).unwrap();
            let backup = create_backup_at(&vault, BackupKind::Manual, 1).unwrap();
            let copied = record_asset_directory_path(&backup_directory(&vault), &backup)
                .unwrap()
                .unwrap()
                .join(
                    Path::new(&snapshot.relative_path)
                        .strip_prefix("assets")
                        .unwrap(),
                );
            RELEASE_INTERRUPTION.set(interruption);
            let mut report = Default::default();
            release_snapshot_payloads_at(&vault, std::slice::from_ref(&snapshot), &mut report);
            assert_eq!(report.failures.len(), 1);
            assert!(
                copied.exists(),
                "bytes must survive an unpublished or interrupted release"
            );
            assert_eq!(journal_paths(&backup_directory(&vault)).unwrap().len(), 1);
            let result = run_restore_drill_at(&vault, &backup.id).unwrap();
            assert!(result.complete, "{}", result.message);
            assert!(!copied.exists());
            assert!(journal_paths(&backup_directory(&vault)).unwrap().is_empty());
            assert!(
                vault.join(&snapshot.relative_path).exists(),
                "backup-only fixture must not alter working assets"
            );
        }
    }

    #[test]
    fn media_is_reused_between_backups_but_independent_of_working_assets_and_portable() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("test.txt");
        fs::write(&source, b"retained content").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        let first = create_backup_at(&vault, BackupKind::Manual, 1).unwrap();
        let second = create_backup_at(&vault, BackupKind::Manual, 2).unwrap();
        let relative = Path::new(&snapshot.relative_path)
            .strip_prefix("assets")
            .unwrap();
        let first_file = record_asset_directory_path(&backup_directory(&vault), &first)
            .unwrap()
            .unwrap()
            .join(relative);
        let second_file = record_asset_directory_path(&backup_directory(&vault), &second)
            .unwrap()
            .unwrap()
            .join(relative);
        // This disposable fixture proves shared backup bytes and no working-library link.
        fs::write(&first_file, b"changed backup").unwrap();
        assert_eq!(fs::read(&second_file).unwrap(), b"changed backup");
        assert_eq!(
            fs::read(vault.join(&snapshot.relative_path)).unwrap(),
            b"retained content"
        );
        fs::write(&first_file, b"retained content").unwrap();
        fs::remove_file(&first_file).unwrap();
        fs::remove_file(vault.join(&snapshot.relative_path)).unwrap();
        assert!(run_restore_drill_at(&vault, &second.id).unwrap().complete);
        let portable = root.path().join("portable");
        fs::create_dir(&portable).unwrap();
        fs::copy(
            record_database_path(&backup_directory(&vault), &second).unwrap(),
            portable.join(&second.file_name),
        )
        .unwrap();
        write_record(&portable, &second).unwrap();
        let destination = portable
            .join(second.asset_directory.as_ref().unwrap())
            .join(relative);
        fs::create_dir_all(destination.parent().unwrap()).unwrap();
        fs::copy(second_file, destination).unwrap();
        assert!(validate_backup_record_at(&portable, &second, None)
            .unwrap()
            .2
            .is_empty());
    }

    #[test]
    fn path_references_do_not_copy_external_files_or_count_as_missing_in_backups() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("oversize.bin");
        File::create(&source).unwrap().set_len(67108865).unwrap();
        let reference = crate::file_snapshot::import_at(&vault, &source).unwrap();
        fs::remove_file(source).unwrap();
        let record = create_backup_at(&vault, BackupKind::Manual, 1).unwrap();
        assert_eq!(record.asset_count, 0);
        assert!(record.missing_assets.is_empty());
        let connection = open_backup_database(
            &record_database_path(&backup_directory(&vault), &record).unwrap(),
        )
        .unwrap();
        assert_eq!(
            crate::file_snapshot::content_state(&connection, &reference.id).unwrap(),
            "pathOnly"
        );
        assert!(run_restore_drill_at(&vault, &record.id).unwrap().complete);
    }

    #[test]
    #[ignore = "bounded M17 investigation; requires an explicit independent workspace copy"]
    fn m17_independent_save_backup_timeline() {
        use std::time::Instant;
        let path = fs::canonicalize(std::env::var("THOUGHTRAIL_M17_COPY").expect("copy required"))
            .unwrap();
        assert!(path.ends_with(Path::new("target/m17-evidence/library-copy")));
        initialize_vault_at(&path).unwrap();
        let start = Instant::now();
        let mut workers = Vec::new();
        for worker in 0..4 {
            let path = path.clone();
            let document =
                crate::storage::create_document_at(&path, "M17 isolated timing sample").unwrap();
            let id = serde_json::to_value(document).unwrap()["id"]
                .as_str()
                .unwrap()
                .to_string();
            workers.push(std::thread::spawn(move || {
                let mut body = "M17 isolated timing sample".to_string();
                let mut timings = Vec::new();
                for step in 0..15 {
                    let next = format!("M17 isolated timing sample {worker} / {step}");
                    let input = serde_json::from_value(serde_json::json!({"id":id,"body":next,"expectedBody":body})).unwrap();
                    let now = Instant::now();
                    let result = crate::storage::save_document_checked_at(&path, &input);
                    timings.push(serde_json::json!({"atMs":start.elapsed().as_millis(),"ms":now.elapsed().as_millis(),"error":result.as_ref().err()}));
                    if result.is_ok() { body = next; }
                    std::thread::sleep(Duration::from_millis(25));
                }
                let actual: String = open_database(&path).unwrap().query_row("SELECT body FROM documents WHERE id=?1", [&id], |row| row.get(0)).unwrap();
                assert_eq!(actual, body);
                timings
            }));
        }
        let backup_start = Instant::now();
        let backup = create_backup_at(&path, BackupKind::Manual, now_millis().unwrap());
        let backup_ms = backup_start.elapsed().as_millis();
        let timings: Vec<_> = workers
            .into_iter()
            .map(|worker| worker.join().unwrap())
            .collect();
        let report = serde_json::json!({"backupMs":backup_ms,"backupError":backup.as_ref().err(),"saves":timings});
        fs::write(
            path.parent().unwrap().join("save-backup-baseline.json"),
            serde_json::to_vec_pretty(&report).unwrap(),
        )
        .unwrap();
        println!(
            "M17 backup {backup_ms} ms, error {:?}; measured 60 saves",
            backup.err()
        );
    }

    fn test_vault(name: &str) -> PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-backup-{name}-{}", Uuid::now_v7()))
    }

    fn seed_document(vault_path: &Path, title: &str) {
        initialize_vault_at(vault_path).expect("vault should initialize");
        let connection = open_database(vault_path).expect("database should open");
        let timestamp = now_millis().expect("time should be valid");
        connection
            .execute(
                "INSERT INTO documents (id, title, title_origin, body, status, document_type, folder_id, created_at, updated_at, content_hash, sequence) \
                 VALUES (?1, ?2, 'temporary', ?2, 'inbox', '未分类', 'inbox', ?3, ?3, ?4, 0)",
                rusqlite::params![Uuid::now_v7().to_string(), title, timestamp, "test-hash"],
            )
            .expect("seed document should be inserted");
    }

    #[test]
    fn file_snapshot_backup_preserves_full_and_empty_files_and_rejects_corrupt_copies() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("sample.txt");
        fs::write(&source, "完整备份快照").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        fs::write(&source, b"").unwrap();
        crate::file_snapshot::import_at(&vault, &source).unwrap();
        let record = create_backup_at(&vault, BackupKind::Manual, 1_700_000_000_000).unwrap();
        assert_eq!(record.asset_count, 2);
        assert!(run_restore_drill_at(&vault, &record.id).unwrap().valid);
        let copy = record_asset_directory_path(&backup_directory(&vault), &record)
            .unwrap()
            .unwrap()
            .join(
                Path::new(&snapshot.relative_path)
                    .strip_prefix("assets")
                    .unwrap(),
            );
        fs::remove_file(vault.join(&snapshot.relative_path)).unwrap();
        assert!(run_restore_drill_at(&vault, &record.id).unwrap().valid);
        let partial = create_backup_at(&vault, BackupKind::Manual, 1_700_000_000_100).unwrap();
        assert_eq!(partial.missing_assets.len(), 1);
        let restored = run_restore_drill_at(&vault, &partial.id).unwrap();
        assert!(restored.valid);
        assert!(!restored.complete);
        fs::write(copy, "corrupt backup").unwrap();
        assert!(!run_restore_drill_at(&vault, &record.id).unwrap().valid);
    }

    #[test]
    fn privacy_missing_backup_details_use_live_and_historical_ownership() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("report.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("私密附件名称.txt");
        fs::write(&source, "合成字节").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        let doc = crate::storage::create_document_at(&vault, &format!("[附件](thoughtrail-file://{})",snapshot.id)).unwrap();
        fs::remove_file(vault.join(&snapshot.relative_path)).unwrap();
        let from_public = create_backup_at(&vault,BackupKind::Manual,1).unwrap();
        let displayed = backup_record_for_display(&vault, from_public.clone());
        assert_eq!(displayed.missing_assets[0].relative_path, snapshot.relative_path);
        let db = open_database(&vault).unwrap();
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&doc.id]).unwrap();
        let mut legacy_report = from_public.clone();
        legacy_report.missing_assets[0].reason = "无法读取资源：私密附件名称.txt".into();
        let redacted = backup_record_for_display(&vault,legacy_report);
        assert_eq!(redacted.document_count, from_public.document_count);
        assert_eq!(redacted.asset_count, from_public.asset_count);
        assert_eq!(redacted.missing_assets[0].relative_path,"资源 1");
        assert!(!redacted.missing_assets[0].reason.contains("私密附件"));
        let restored = run_restore_drill_at(&vault,&from_public.id).unwrap();
        assert!(restored.valid && !restored.complete);
        assert!(!restored.message.contains(&snapshot.id));
        let from_hidden = create_backup_at(&vault,BackupKind::Manual,2).unwrap();
        db.execute("DELETE FROM private_documents WHERE document_id=?1", [&doc.id]).unwrap();
        let redacted = backup_record_for_display(&vault,from_hidden.clone());
        assert_eq!(redacted.missing_assets[0].relative_path,"资源 1");
        let persisted = list_backups_at(&vault).unwrap().into_iter().find(|r|r.id==from_hidden.id).unwrap();
        assert_eq!(persisted.missing_assets[0].relative_path,snapshot.relative_path);
    }

    #[test]
    fn manual_backup_passes_isolated_restore_drill() {
        let path = test_vault("manual");
        seed_document(&path, "备份测试文档");
        crate::asset::import_image_asset_for_test(
            &path,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "备份图片.png",
        )
        .expect("backup image should import");
        let record = create_backup_at(&path, BackupKind::Manual, 1_700_000_000_000)
            .expect("manual backup should succeed");
        let listed = list_backups_at(&path).expect("backups should list");
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].document_count, 1);
        assert_eq!(listed[0].asset_count, 1);
        assert!(
            record_asset_directory_path(&backup_directory(&path), &listed[0])
                .unwrap()
                .is_some_and(|directory| directory.is_dir())
        );
        let drill = run_restore_drill_at(&path, &record.id).expect("drill should run");
        assert!(drill.valid);
        assert!(drill.message.contains("1 个资源"));
        assert_eq!(drill.document_count, Some(1));
        assert_eq!(drill.schema_version, Some(crate::storage::SCHEMA_VERSION));
        assert!(!sqlite_sidecar_path(
            &record_database_path(&backup_directory(&path), &record).unwrap(),
            "-wal"
        )
        .exists());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn legacy_backup_metadata_defaults_to_no_image_snapshot() {
        let record: BackupRecord = serde_json::from_str(
            r#"{
                "id":"018f0000-0000-7000-8000-000000000000",
                "kind":"daily",
                "createdAt":1,
                "periodKey":1,
                "fileName":"legacy.sqlite3",
                "sizeBytes":10,
                "documentCount":2,
                "schemaVersion":10,
                "databaseSha256":"legacy-hash"
            }"#,
        )
        .expect("legacy metadata should remain readable");
        assert_eq!(record.asset_count, 0);
        assert_eq!(record.asset_size_bytes, 0);
        assert!(record.asset_directory.is_none());
        assert!(record.asset_manifest_sha256.is_none());
    }

    #[test]
    fn scheduled_backup_runs_once_per_period() {
        let path = test_vault("scheduled");
        seed_document(&path, "自动备份测试");
        let timestamp = 1_700_000_000_000;
        let first = run_scheduled_backup_at(&path, timestamp);
        assert!(first.warning.is_none());
        assert_eq!(first.created.len(), 2);
        let second = run_scheduled_backup_at(&path, timestamp + 60_000);
        assert!(second.warning.is_none());
        assert!(second.created.is_empty());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn schedule_retries_a_temporary_failure_only_after_the_backoff() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("unavailable.idea-vault");
        fs::write(&path, b"temporary obstruction").unwrap();
        let timestamp = 1_700_000_000_000;
        let scheduler = BackupScheduleState::default();
        let check = |offset: i64| scheduler.run_once_at("fixture", &path, timestamp + offset).unwrap();
        assert!(check(0).warning.is_some());
        fs::rename(&path, dir.path().join("obstruction")).unwrap();
        seed_document(&path, "恢复备份");
        assert!(check(299_999).warning.is_some());
        assert!(list_backups_at(&path).unwrap().is_empty());
        let recovered = check(300_000);
        assert!(recovered.warning.is_none());
        assert_eq!(recovered.created.len(), 2);
        assert_eq!(list_backups_at(&path).unwrap().len(), 2);
    }

    #[test]
    fn backup_schedule_is_shared_by_same_library_but_isolated_between_libraries() {
        const LIBRARY_A: &str = "018f0000-0000-7000-8000-000000000101";
        const LIBRARY_B: &str = "018f0000-0000-7000-8000-000000000102";
        let path = test_vault("scheduled-library-a");
        let other_path = test_vault("scheduled-library-b");
        seed_document(&path, "多窗口备份测试");
        seed_document(&other_path, "第二想法库备份测试");
        let schedule = BackupScheduleState::default();
        let first = schedule
            .run_once_at(LIBRARY_A, &path, 1_700_000_000_000)
            .unwrap();
        let second = schedule
            .run_once_at(LIBRARY_A, &path, 1_700_000_060_000)
            .unwrap();
        let other = schedule
            .run_once_at(LIBRARY_B, &other_path, 1_700_000_060_000)
            .unwrap();

        assert_eq!(first.created.len(), 2);
        assert_eq!(
            first
                .created
                .iter()
                .map(|record| &record.id)
                .collect::<Vec<_>>(),
            second
                .created
                .iter()
                .map(|record| &record.id)
                .collect::<Vec<_>>()
        );
        assert_eq!(list_backups_at(&path).unwrap().len(), 2);
        assert_eq!(other.created.len(), 2);
        assert_eq!(list_backups_at(&other_path).unwrap().len(), 2);
        assert_ne!(first.created[0].id, other.created[0].id);
        let tomorrow = schedule.run_once_at(LIBRARY_A, &path, 1_700_000_000_000 + DAY_MS).unwrap();
        assert!(tomorrow.created.iter().any(|r| r.kind == BackupKind::Daily));
        assert_ne!(tomorrow.created[0].id, first.created[0].id);
        fs::remove_dir_all(path).expect("test vault should be removable");
        fs::remove_dir_all(other_path).expect("second test vault should be removable");
    }

    #[test]
    fn identical_backup_uuid_restores_only_from_the_selected_library() {
        let first_path = test_vault("same-backup-id-a");
        let second_path = test_vault("same-backup-id-b");
        seed_document(&first_path, "第一库唯一文档");
        seed_document(&second_path, "第二库文档一");
        seed_document(&second_path, "第二库文档二");
        let first = create_backup_at(&first_path, BackupKind::Manual, 1_700_000_000_000)
            .expect("first backup should succeed");
        let mut second = create_backup_at(&second_path, BackupKind::Manual, 1_700_000_000_100)
            .expect("second backup should succeed");
        second.id.clone_from(&first.id);
        write_record(&backup_directory(&second_path), &second)
            .expect("second metadata should accept the same library-local backup UUID");

        let first_drill = run_restore_drill_at(&first_path, &first.id).unwrap();
        let second_drill = run_restore_drill_at(&second_path, &first.id).unwrap();
        assert!(first_drill.valid);
        assert!(second_drill.valid);
        assert_eq!(first_drill.document_count, Some(1));
        assert_eq!(second_drill.document_count, Some(2));

        let first_database = record_database_path(&backup_directory(&first_path), &first).unwrap();
        fs::write(first_database, b"corrupted first library backup").unwrap();
        assert!(!run_restore_drill_at(&first_path, &first.id).unwrap().valid);
        let preserved_second = run_restore_drill_at(&second_path, &first.id).unwrap();
        assert!(preserved_second.valid);
        assert_eq!(preserved_second.document_count, Some(2));
        fs::remove_dir_all(first_path).unwrap();
        fs::remove_dir_all(second_path).unwrap();
    }

    #[test]
    fn corrupted_period_backup_is_replaced_and_no_longer_suppresses_schedule() {
        let path = test_vault("scheduled-corrupt-replacement");
        seed_document(&path, "损坏周期备份替代测试");
        let timestamp = 1_700_000_000_000;
        let first = run_scheduled_backup_at(&path, timestamp);
        assert_eq!(first.created.len(), 2);
        let daily = first
            .created
            .iter()
            .find(|record| record.kind == BackupKind::Daily)
            .expect("daily backup should exist")
            .clone();
        let daily_path = record_database_path(&backup_directory(&path), &daily)
            .expect("daily backup path should resolve");
        fs::write(&daily_path, b"corrupted").expect("daily backup should be corrupted");

        let replacement = run_scheduled_backup_at(&path, timestamp + 60_000);
        assert_eq!(replacement.created.len(), 1);
        assert_eq!(replacement.created[0].kind, BackupKind::Daily);
        assert!(replacement
            .warning
            .as_deref()
            .is_some_and(|warning| warning.contains("已损坏")));

        let stable = run_scheduled_backup_at(&path, timestamp + 120_000);
        assert!(stable.created.is_empty());
        assert!(stable.warning.is_none());
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn listing_backups_does_not_unlink_other_connections_sidecars() {
        let path = test_vault("sidecar-cleanup");
        seed_document(&path, "旁路文件清理测试");
        let record = create_backup_at(&path, BackupKind::Manual, 1_700_000_000_000)
            .expect("manual backup should succeed");
        let database_path = record_database_path(&backup_directory(&path), &record)
            .expect("backup path should resolve");
        let wal_path = sqlite_sidecar_path(&database_path, "-wal");
        let temporary_shm_path = sqlite_sidecar_path(
            &backup_directory(&path).join(format!("{}.tmp", record.file_name)),
            "-shm",
        );
        fs::write(&wal_path, b"orphaned wal").expect("orphaned wal should be created");
        fs::write(&temporary_shm_path, b"orphaned shm")
            .expect("orphaned temporary shm should be created");

        list_backups_at(&path).expect("backups should list without modifying sidecars");
        assert_eq!(fs::read(&wal_path).unwrap(), b"orphaned wal");
        assert_eq!(fs::read(&temporary_shm_path).unwrap(), b"orphaned shm");
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn retention_keeps_fourteen_daily_and_eight_weekly_backups() {
        let path = test_vault("retention");
        seed_document(&path, "保留策略测试");
        for index in 0..16 {
            create_backup_at(&path, BackupKind::Daily, 1_600_000_000_000 + index * DAY_MS)
                .expect("daily backup should succeed");
        }
        for index in 0..10 {
            create_backup_at(
                &path,
                BackupKind::Weekly,
                1_600_000_000_000 + index * WEEK_MS,
            )
            .expect("weekly backup should succeed");
        }
        assert_eq!(prune_backups_at(&path).expect("pruning should succeed"), 4);
        let records = list_backups_at(&path).expect("backups should list");
        assert_eq!(
            records
                .iter()
                .filter(|record| record.kind == BackupKind::Daily)
                .count(),
            DAILY_KEEP
        );
        assert_eq!(
            records
                .iter()
                .filter(|record| record.kind == BackupKind::Weekly)
                .count(),
            WEEKLY_KEEP
        );
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn corrupted_backup_fails_restore_drill_without_touching_vault() {
        let path = test_vault("corrupt");
        seed_document(&path, "损坏备份测试");
        let record = create_backup_at(&path, BackupKind::Manual, 1_700_000_000_000)
            .expect("manual backup should succeed");
        let database_path = record_database_path(&backup_directory(&path), &record)
            .expect("backup path should resolve");
        fs::write(&database_path, b"corrupted").expect("test backup should be corrupted");
        let drill = run_restore_drill_at(&path, &record.id).expect("drill should return a result");
        assert!(!drill.valid);
        let current = open_database(&path).expect("current vault should still open");
        assert_eq!(
            current
                .query_row("SELECT COUNT(*) FROM documents", [], |row| row
                    .get::<_, i64>(0))
                .expect("current vault should remain readable"),
            1
        );
        drop(current);
        fs::remove_dir_all(path).expect("test vault should be removable");
    }

    #[test]
    fn corrupted_backup_image_fails_restore_drill_without_touching_source_asset() {
        let path = test_vault("corrupt-image");
        seed_document(&path, "图片备份损坏测试");
        let asset = crate::asset::import_image_asset_for_test(
            &path,
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "源图片.png",
        )
        .unwrap();
        let source_path = checked_asset_path(&path, &asset.relative_path).unwrap();
        let source_bytes = fs::read(&source_path).unwrap();
        let record = create_backup_at(&path, BackupKind::Manual, 1_700_000_000_000).unwrap();
        let directory = record_asset_directory_path(&backup_directory(&path), &record)
            .unwrap()
            .unwrap();
        let inside_assets = Path::new(&asset.relative_path)
            .strip_prefix("assets")
            .unwrap();
        fs::write(directory.join(inside_assets), b"corrupted image").unwrap();

        let drill = run_restore_drill_at(&path, &record.id).unwrap();
        assert!(!drill.valid);
        assert_eq!(fs::read(&source_path).unwrap(), source_bytes);
        fs::remove_dir_all(path).unwrap();
    }
}
