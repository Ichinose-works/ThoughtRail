//! Synthetic data for the isolated developer build. No command accepts a caller-supplied library path.
mod delivery;
mod seed;
#[cfg(test)]
mod tests;

use crate::{diagnostics, library_registry::LibraryRegistry, storage};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::error::Error;
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Component, Path, PathBuf};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

type FixtureResult<T> = Result<T, Box<dyn Error + Send + Sync>>;
const LIBRARY_NAME: &str = "ThoughtRail 人工验收";
const DIRECTORY: &str = "ThoughtRail 人工验收.idea-vault";
const MARKER: &str = ".thoughtrail-manual-acceptance.json";
const KIND: &str = "thoughtrail.manual-acceptance.v1";
const APP_ID: &str = "com.thoughtrail.development";
const SANDBOX_DIR: &str = "ThoughtRailAcceptanceSandbox";

fn project() -> &'static Path {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("src-tauri project root")
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Marker {
    kind: String,
    vault_id: String,
    location: PathBuf,
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    vault_id: String,
    batch: &'static str,
    batch_folder_id: String,
    home_id: String,
    overview_id: String,
    draft_id: String,
    idle_draft_id: Option<String>,
    pending_upgrade: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Scope {
    Batch,
    All,
}

#[derive(Clone)]
struct Location {
    root: PathBuf,
    relative: PathBuf,
    daily: bool,
}

struct Owner {
    vault_id: String,
    requires_upgrade: bool,
}

// Reject reparse points (including Windows junctions) before reading/writing an owned path.
// A missing suffix is allowed when preparing a brand-new fixture.
fn checked_path(base: &Path, relative: &Path) -> FixtureResult<PathBuf> {
    let mut path = base.to_path_buf();
    for component in relative.components() {
        let Component::Normal(part) = component else {
            return Err("人工验收相对路径无效".into());
        };
        path.push(part);
        match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                #[cfg(windows)]
                let redirected = {
                    use std::os::windows::fs::MetadataExt;
                    metadata.file_attributes() & 0x400 != 0
                };
                #[cfg(not(windows))]
                let redirected = metadata.file_type().is_symlink();
                if redirected {
                    return Err(
                        format!("人工验收路径经过链接或重解析点：{}", path.display()).into(),
                    );
                }
            }
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(path)
}

impl Location {
    fn resolve(project: &Path, path: &Path) -> FixtureResult<Self> {
        #[cfg(windows)]
        let local_data = dirs::data_local_dir();
        #[cfg(not(windows))]
        let local_data: Option<PathBuf> = None;
        Self::resolve_in(project, local_data.as_deref(), path)
    }

    fn resolve_in(project: &Path, local_data: Option<&Path>, path: &Path) -> FixtureResult<Self> {
        let invalid = "仅支持本项目人工验收库或明确的 QA 副本路径";
        if !path.is_absolute()
            || path.components().any(|c| c == Component::ParentDir)
            || path.file_name() != Some(DIRECTORY.as_ref())
        {
            return Err(invalid.into());
        }
        let parent = path.parent().ok_or(invalid)?;
        let qa = parent
            .parent()
            .filter(|p| p.file_name() == Some("qa".as_ref()));
        let daily = qa.is_none();
        let (base, relative) = if let Some(qa) = qa {
            let run = parent.file_name().and_then(|s| s.to_str()).ok_or(invalid)?;
            // Exclude NTFS alternate data streams and names normalized by the Windows shell.
            if run.contains([':', '/', '\\']) || run.ends_with(['.', ' ']) {
                return Err(invalid.into());
            }
            (
                qa.parent().ok_or(invalid)?,
                PathBuf::from("qa").join(run).join(DIRECTORY),
            )
        } else {
            (parent, PathBuf::from(DIRECTORY))
        };
        let local = base.parent().ok_or(invalid)?;
        if base.file_name() != Some("manual-acceptance".as_ref())
            || local.file_name() != Some(".local".as_ref())
        {
            return Err(invalid.into());
        }
        let container = local.parent().ok_or(invalid)?;
        let tail = Path::new(".local/manual-acceptance").join(&relative);
        // A guest only needs the portable development binaries. Anchor this one
        // additional QA tree in the OS user's known folder, even if the host
        // checkout and the new sandbox directory are both absent on the guest.
        if !daily && container.file_name() == Some(SANDBOX_DIR.as_ref()) {
            let actual_parent = fs::canonicalize(container.parent().ok_or(invalid)?)?;
            if local_data.and_then(|p| fs::canonicalize(p).ok()).as_ref() == Some(&actual_parent) {
                return Ok(Self {
                    root: checked_path(&actual_parent, &Path::new(SANDBOX_DIR).join(tail))?,
                    relative: Path::new("sandbox").join(relative),
                    daily: false,
                });
            }
        }
        let project = fs::canonicalize(project)?;
        if fs::canonicalize(container)? != project {
            return Err(invalid.into());
        }
        let root = checked_path(&project, &tail)?;
        Ok(Self {
            root,
            relative,
            daily,
        })
    }

    fn owner(&self) -> FixtureResult<Owner> {
        for file in [
            MARKER,
            "manifest.json",
            "vault.sqlite3",
            "vault.sqlite3-wal",
            "vault.sqlite3-shm",
            "vault.sqlite3-journal",
        ] {
            checked_path(&self.root, Path::new(file))?;
        }
        let marker: Marker = serde_json::from_slice(&read_limited(&self.root.join(MARKER), 4096)?)?;
        if marker.kind != KIND
            || marker.location != self.relative
            || Uuid::parse_str(&marker.vault_id).is_err()
        {
            return Err("人工验收标记与此位置不符".into());
        }
        let identity = storage::inspect_existing_vault_at(&self.root)?;
        if identity.library_id != marker.vault_id {
            return Err("人工验收标记与想法库身份不符".into());
        }
        let db = readonly(&self.root)?;
        verify_database(&db, &marker.vault_id)?;
        Ok(Owner {
            vault_id: marker.vault_id,
            requires_upgrade: identity.requires_upgrade,
        })
    }
}

fn verify_database(db: &Connection, vault_id: &str) -> FixtureResult<()> {
    let stored: String = db.query_row(
        "SELECT vault_id FROM manual_acceptance_owner WHERE singleton=1",
        [],
        |row| row.get(0),
    )?;
    if stored != vault_id {
        return Err("人工验收数据库与标记身份不符".into());
    }
    Ok(())
}

fn readonly(root: &Path) -> rusqlite::Result<Connection> {
    Connection::open_with_flags(root.join("vault.sqlite3"), OpenFlags::SQLITE_OPEN_READ_ONLY)
}

fn read_limited(path: &Path, limit: usize) -> FixtureResult<Vec<u8>> {
    let file = fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err("人工验收配置必须是普通文件".into());
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err("人工验收配置超过大小限制".into());
    }
    Ok(bytes)
}

#[cfg(test)]
fn prepare_at(project: &Path, path: &Path) -> FixtureResult<Status> {
    prepare_location(Location::resolve(project, path)?)
}

fn prepare_location(location: Location) -> FixtureResult<Status> {
    if location.root.try_exists()? {
        let owner = location
            .owner()
            .map_err(|e| format!("已有目标未通过人工验收库身份校验，保留原内容：{e}"))?;
        // Only the application that owns the edit session performs migrations,
        // migration backups and abandoned-draft reconciliation. It installs the
        // new batch immediately afterwards, before resolving the launch target.
        if owner.requires_upgrade {
            return Ok(Status {
                pending_upgrade: true,
                ..seed::status(owner.vault_id)
            });
        }
        seed::install_new_batches(&location.root, &owner.vault_id)?;
        return Ok(seed::status(owner.vault_id));
    }
    let parent = location.root.parent().ok_or("缺少人工验收库父目录")?;
    fs::create_dir_all(parent)?;
    let staging = tempfile::Builder::new()
        .prefix(".creating-manual-acceptance-")
        .tempdir_in(parent)?;
    let vault_id = populate(&location, staging.path())?;
    // Only publish a completed SQLite transaction, resources and matching marker.
    // Concurrent creators race to publish their fully populated, nonempty directory.
    match fs::rename(staging.path(), &location.root) {
        Ok(()) => Ok(seed::status(vault_id)),
        Err(_) if location.root.is_dir() => Ok(seed::status(location.owner()?.vault_id)),
        Err(e) => Err(e.into()),
    }
}

fn populate(location: &Location, staging: &Path) -> FixtureResult<String> {
    let vault_id = Uuid::now_v7().to_string();
    storage::create_vault_at_empty_path(staging, &vault_id, LIBRARY_NAME)?;
    seed::create(staging, &location.root, &vault_id)?;
    let marker = Marker {
        kind: KIND.into(),
        vault_id: vault_id.clone(),
        location: location.relative.clone(),
    };
    fs::write(
        staging.join(MARKER),
        serde_json::to_vec_pretty(&marker)?,
    )?;
    Ok(vault_id)
}

pub fn prepare_manual_acceptance(path: &Path, deliver: bool) -> Result<Status, String> {
    let location = Location::resolve(project(), path).map_err(|e| e.to_string())?;
    if location.daily || deliver {
        delivery::prepare(location).map_err(|e| e.to_string())
    } else {
        prepare_location(location).map_err(|e| e.to_string())
    }
}

fn owned_location(project: &Path, root: &Path, id: &str) -> Option<Location> {
    let location = Location::resolve(project, root).ok()?;
    (location.owner().ok()?.vault_id == id).then_some(location)
}

fn window_library_id(window: &WebviewWindow) -> Option<String> {
    if window.app_handle().config().identifier != APP_ID {
        return None;
    }
    storage::bound_library_id(window).ok()
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WindowStatus {
    #[serde(flatten)]
    sample: Status,
    author_library: bool,
}

#[tauri::command]
pub(crate) async fn manual_acceptance_status(
    window: WebviewWindow,
) -> Result<Option<WindowStatus>, String> {
    let Some(id) = window_library_id(&window) else {
        return Ok(None);
    };
    diagnostics::blocking(window, "manual_acceptance_status", move |root| {
        let Some(location) = owned_location(project(), &root, &id) else {
            return Ok(None);
        };
        if location.daily && !delivery::current(&location).map_err(|e| e.to_string())? {
            return Err("本库尚有上批试写，请正常关闭开发版，再用日常启动器交付新批次".into());
        }
        seed::install_new_batches(&root, &id).map_err(|e| e.to_string())?;
        Ok(Some(WindowStatus {
            sample: seed::status(id),
            author_library: location.daily,
        }))
    })
    .await
}

fn read_preferences(location: &Location) -> FixtureResult<Option<Value>> {
    if !location.daily {
        return Ok(None);
    }
    let path = checked_path(
        location.root.parent().ok_or("缺少偏好目录")?,
        Path::new("author-preferences.json"),
    )?;
    if !path.try_exists()? {
        return Ok(None);
    }
    let bytes = read_limited(&path, 256 * 1024)?;
    let prefs: Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))?;
    if !prefs["values"].is_object() {
        return Err("人工验收偏好缺少 values 对象".into());
    }
    Ok(Some(serde_json::json!({"values": prefs["values"]})))
}

#[tauri::command]
pub(crate) async fn manual_acceptance_author_preferences(
    window: WebviewWindow,
) -> Result<Option<Value>, String> {
    let Some(id) = window_library_id(&window) else {
        return Ok(None);
    };
    diagnostics::blocking(
        window,
        "manual_acceptance_author_preferences",
        move |root| {
            let Some(location) = owned_location(project(), &root, &id) else {
                return Ok(None);
            };
            read_preferences(&location).map_err(|e| e.to_string())
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn restore_manual_acceptance(
    window: WebviewWindow,
    scope: Scope,
) -> Result<Status, String> {
    let id = window_library_id(&window).ok_or("仅限隔离开发版的人工验收库")?;
    let worker = window.clone();
    diagnostics::blocking(window, "restore_manual_acceptance", move |root| {
        let location = owned_location(project(), &root, &id).ok_or("当前库未通过人工验收身份校验")?;
        let restore = || {
            seed::restore(&location.root, &id, scope).map_err(|e| e.to_string())?;
            Ok(seed::status(id.clone()))
        };
        if scope == Scope::All {
            return crate::window_sessions::workspaces::reset_acceptance_samples(&worker, &root, &id, restore);
        }
        worker
            .state::<LibraryRegistry>()
            .with_only_window_in_library(worker.label(), &root, restore)?
            .ok_or_else(|| "请先关闭同一人工验收库的其他窗口，待保存完成后再复位".into())
    })
    .await
}
