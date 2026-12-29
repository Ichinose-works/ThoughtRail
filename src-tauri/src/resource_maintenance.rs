use crate::storage::{now_millis, open_database};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, RwLock, Weak};
use tauri::WebviewWindow;

// Readers copy/import media concurrently; explicit destructive maintenance waits
// for these operations. Body saves do not acquire this resource-only lock.
pub(crate) fn gate(vault: &Path) -> Result<Arc<RwLock<()>>, String> {
    static GATES: OnceLock<Mutex<HashMap<PathBuf, Weak<RwLock<()>>>>> = OnceLock::new();
    let path = fs::canonicalize(vault).map_err(|e| format!("无法定位资源库：{e}"))?;
    let mut gates = GATES
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "资源维护锁不可用")?;
    if let Some(lock) = gates.get(&path).and_then(Weak::upgrade) {
        return Ok(lock);
    }
    gates.retain(|_, lock| lock.strong_count() > 0);
    let lock = Arc::new(RwLock::new(()));
    gates.insert(path, Arc::downgrade(&lock));
    Ok(lock)
}

type Pins = HashSet<(PathBuf, String)>;
fn pins() -> &'static Mutex<Pins> {
    static PINS: OnceLock<Mutex<Pins>> = OnceLock::new();
    PINS.get_or_init(Default::default)
}
pub(crate) fn pin_import(vault: &Path, id: &str) -> Result<(), String> {
    let root = fs::canonicalize(vault).map_err(|e| e.to_string())?;
    pins()
        .lock()
        .map_err(|_| "无法保护正在插入的资源")?
        .insert((root, id.to_owned()));
    Ok(())
}
pub(crate) fn is_pinned(vault: &Path, id: &str) -> Result<bool, String> {
    Ok(pins().lock().map_err(|_| "无法检查待插入资源")?.contains(&(
        fs::canonicalize(vault).map_err(|e| e.to_string())?,
        id.to_owned(),
    )))
}

#[cfg(test)]
pub(crate) fn end_test_session(vault: &Path) {
    let root = fs::canonicalize(vault).unwrap();
    pins().lock().unwrap().retain(|(path, _)| path != &root);
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentReference {
    document_id: String,
    title: String,
    source: String,
    count: i64,
}
fn resource_uri(kind: &str, id: &str) -> String {
    format!(
        "{}{id}",
        if kind == "file" {
            crate::file_snapshot::URI_PREFIX
        } else {
            crate::asset::ASSET_URI_PREFIX
        }
    )
}

fn reference_kind<'a>(kind: &'a str, relative_path: &str) -> &'a str {
    if kind == "pending" && Path::new(relative_path).starts_with("assets/files") { "file" } else { kind }
}

// Older backups are inspected in place without migrating their schema.
fn revision_bodies(connection: &Connection) -> Result<&'static str, String> {
    let has_side_history: bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='view' AND name='recoverable_revision_bodies')",
        [], |row| row.get(0),
    ).map_err(|e| e.to_string())?;
    Ok(if has_side_history { "recoverable_revision_bodies" } else { "revisions" })
}

// Check ownership in the database used for the operation (including a historical
// backup). Keep private document titles and file paths out of the public receipt.
pub(crate) fn privately_referenced(connection: &Connection, kind: &str, id: &str) -> Result<bool, String> {
    let history = revision_bodies(connection)?;
    connection.query_row(
        &format!("SELECT EXISTS(SELECT 1 FROM private_documents p JOIN documents d ON d.id=p.document_id
         WHERE instr(d.body,?1)>0
         OR EXISTS(SELECT 1 FROM side_drafts s WHERE s.document_id=d.id AND instr(s.body,?1)>0)
         OR EXISTS(SELECT 1 FROM {history} r WHERE r.document_id=d.id AND instr(r.body,?1)>0)
         OR EXISTS(SELECT 1 FROM polish_candidates c WHERE c.document_id=d.id AND (
             instr(c.original_body,?1)>0 OR instr(c.revised_text,?1)>0 OR instr(COALESCE(c.applied_body,''),?1)>0)))"),
        [resource_uri(kind, id)], |row| row.get(0),
    ).map_err(|e| format!("无法核对资源引用：{e}"))
}

pub(crate) fn public_resource(connection: &Connection, kind: &str, id: &str) -> Result<bool, String> {
    Ok(!privately_referenced(connection, kind, id)? || !reference_documents(connection, kind, id)?.is_empty())
}

pub(crate) fn excerpt_has_private_resource(db: &Connection, text: &str) -> Result<bool, String> {
    for (kind, prefix) in [("image", crate::asset::ASSET_URI_PREFIX), ("file", crate::file_snapshot::URI_PREFIX)] {
        for (offset, _) in text.match_indices(prefix) {
            let start = offset + prefix.len();
            if let Some(id) = text.get(start..start + 36) {
                if uuid::Uuid::parse_str(id).is_ok() && !public_resource(db, kind, id)? {
                    return Ok(true);
                }
            }
        }
    }
    Ok(false)
}

fn reference_documents(connection: &Connection, kind: &str, id: &str) -> Result<Vec<DocumentReference>, String> {
    let history = revision_bodies(connection)?;
    let mut query = connection.prepare(
        &format!("SELECT id,title,CASE WHEN status='trashed' THEN 'trash' ELSE 'current' END,1
         FROM public_documents WHERE instr(body,?1)>0
         UNION ALL SELECT d.id,d.title,CASE WHEN d.status='trashed' THEN 'trashSideDraft' ELSE 'sideDraft' END,COUNT(*)
         FROM side_drafts s JOIN public_documents d ON d.id=s.document_id WHERE instr(s.body,?1)>0 GROUP BY d.id
         UNION ALL SELECT d.id,d.title,'history',COUNT(*) FROM {history} r
         JOIN public_documents d ON d.id=r.document_id WHERE instr(r.body,?1)>0 GROUP BY d.id
         UNION ALL SELECT d.id,d.title,'candidates',COUNT(*) FROM polish_candidates p
         JOIN public_documents d ON d.id=p.document_id WHERE instr(p.original_body,?1)>0 OR instr(p.revised_text,?1)>0
         OR instr(COALESCE(p.applied_body,''),?1)>0 GROUP BY d.id ORDER BY 1,3")
    ).map_err(|e| e.to_string())?;
    let rows = query
        .query_map([resource_uri(kind, id)], |r| {
            Ok(DocumentReference {
                document_id: r.get(0)?,
                title: r.get(1)?,
                source: r.get(2)?,
                count: r.get(3)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}
fn reference_token(id: &str, documents: &[DocumentReference]) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(id, documents)).map_err(|e| e.to_string())?)
    ))
}

#[derive(Default, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct References {
    current: i64,
    trash: i64,
    history: i64,
    candidates: i64,
}
impl References {
    fn any(&self) -> bool {
        self.current + self.trash + self.history + self.candidates > 0
    }

    fn from_documents(documents: &[DocumentReference]) -> Self {
        let mut refs = Self::default();
        for doc in documents {
            match doc.source.as_str() {
                "current" | "sideDraft" => refs.current += doc.count,
                "trash" | "trashSideDraft" => refs.trash += doc.count,
                "history" => refs.history += doc.count,
                "candidates" => refs.candidates += doc.count,
                _ => unreachable!("reference query returned an unknown source"),
            }
        }
        refs
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceItem {
    id: String,
    kind: String,
    name: String,
    source_path: Option<String>,
    relative_path: String,
    size_bytes: u64,
    stored_bytes: u64,
    content_state: String,
    references: References,
    documents: Vec<DocumentReference>,
    reference_token: String,
    original_status: Option<String>,
    pending_import: bool,
    issue: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceInventory {
    database_bytes: u64,
    image_bytes: u64,
    file_bytes: u64,
    backup_logical_bytes: u64,
    items: Vec<ResourceItem>,
    last_cleanup: Option<ResourceCleanupReport>,
}

pub(crate) fn checked_resource_path(vault: &Path, relative: &str) -> Result<PathBuf, String> {
    let path = crate::asset::checked_asset_path(vault, relative)?;
    let root = fs::canonicalize(vault).map_err(|e| e.to_string())?;
    let mut ancestor = path.as_path();
    loop {
        match fs::canonicalize(ancestor) {
            Ok(resolved) if resolved.starts_with(root.join("assets")) => break,
            Ok(_) => return Err("资源路径越出当前库，未处理".into()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                ancestor = ancestor.parent().ok_or("资源路径无效")?
            }
            Err(e) => return Err(format!("资源不可访问：{e}")),
        }
    }
    Ok(path)
}
fn directory_logical_bytes(path: &Path) -> Result<u64, String> {
    let mut total = 0_u64;
    for entry in fs::read_dir(path).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let kind = entry.file_type().map_err(|e| e.to_string())?;
        if kind.is_symlink() {
            continue;
        }
        total = total.saturating_add(if kind.is_dir() {
            directory_logical_bytes(&entry.path())?
        } else {
            entry.metadata().map_err(|e| e.to_string())?.len()
        });
    }
    Ok(total)
}
fn inventory_at(vault: &Path) -> Result<ResourceInventory, String> {
    inventory_with_backups(vault, true)
}
fn inventory_with_backups(
    vault: &Path,
    include_backups: bool,
) -> Result<ResourceInventory, String> {
    let connection = open_database(vault)?;
    let mut statement = connection.prepare("SELECT id,'image',relative_path,NULL,relative_path,size_bytes FROM assets UNION ALL SELECT id,'file',file_name,source_path,relative_path,size_bytes FROM file_snapshots UNION ALL SELECT resource_id,'pending','待重试清理',NULL,relative_path,0 FROM resource_cleanup_pending WHERE NOT EXISTS(SELECT 1 FROM assets WHERE assets.id=resource_cleanup_pending.resource_id) AND NOT EXISTS(SELECT 1 FROM file_snapshots WHERE file_snapshots.id=resource_cleanup_pending.resource_id)").map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<String>>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut items = Vec::new();
    let mut concealed_ids = HashSet::new();
    let mut concealed_names = Vec::new();
    for row in rows {
        let (id, kind, name, source_path, relative_path, size) = row.map_err(|e| e.to_string())?;
        let owner_kind = reference_kind(&kind, &relative_path);
        let documents = reference_documents(&connection, owner_kind, &id)?;
        if documents.is_empty() && privately_referenced(&connection, owner_kind, &id)? {
            concealed_ids.insert(id);
            concealed_names.push(name);
            continue;
        }
        let state = if kind == "file" {
            crate::file_snapshot::content_state(&connection, &id)?
        } else {
            "snapshot".into()
        };
        let metadata = checked_resource_path(vault, &relative_path)
            .and_then(|path| fs::metadata(path).map_err(|e| e.to_string()));
        let (stored_bytes, issue) = match metadata {
            Ok(m) => (m.len(), None),
            Err(e) if state == "snapshot" => (0, Some(e)),
            Err(_) => (0, None),
        };
        let refs = References::from_documents(&documents);
        let reference_token = reference_token(&id, &documents)?;
        // Automatic cleanup never needs to touch an external original (possibly
        // a sleeping disk/network share). Accessibility belongs to manual review.
        let original_status = source_path
            .as_ref()
            .filter(|_| include_backups)
            .map(|path| match fs::File::open(path) {
                Ok(_) => "原件可访问".to_string(),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => "原件不存在".to_string(),
                Err(e) => format!("原件无法检查：{e}"),
            });
        let pending = is_pinned(vault, &id)?;
        items.push(ResourceItem {
            id,
            kind,
            name,
            source_path,
            relative_path,
            size_bytes: size.max(0) as u64,
            stored_bytes,
            content_state: state,
            references: refs,
            documents,
            reference_token,
            original_status,
            pending_import: pending,
            issue,
        });
    }
    items.sort_by_key(|item| std::cmp::Reverse(item.stored_bytes));
    let mut last_cleanup = fs::read(vault.join("resource-cleanup-result.json"))
        .ok()
        .filter(|data| data.len() <= 1_048_576)
        .and_then(|data| serde_json::from_slice::<ResourceCleanupReport>(&data).ok());
    if let Some(report) = &mut last_cleanup {
        report.processed.retain(|id| !concealed_ids.contains(id));
        report.failures.retain(|failure|
            !concealed_ids.iter().any(|id| failure.contains(id)) &&
            !concealed_names.iter().any(|name| !name.is_empty() && failure.contains(name))
        );
    }
    Ok(ResourceInventory {
        database_bytes: fs::metadata(vault.join("vault.sqlite3"))
            .map_err(|e| e.to_string())?
            .len(),
        image_bytes: items
            .iter()
            .filter(|item| item.kind == "image")
            .map(|item| item.stored_bytes)
            .sum(),
        file_bytes: items
            .iter()
            .filter(|item| item.kind == "file")
            .map(|item| item.stored_bytes)
            .sum(),
        backup_logical_bytes: if include_backups {
            directory_logical_bytes(&vault.join("backups"))?
        } else {
            0
        },
        items,
        last_cleanup,
    })
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceCleanupInput {
    pub ids: Vec<String>,
    pub release_snapshots: bool,
    pub include_backups: bool,
    #[serde(default)]
    pub reference_tokens: HashMap<String, String>,
}
#[derive(Default, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResourceCleanupReport {
    pub processed: Vec<String>,
    pub removed_logical_bytes: u64,
    pub freed_bytes: u64,
    pub failures: Vec<String>,
}

// Physical bytes are only counted when unlinking the last link. Logical sizes
// are reported separately, so backup reuse cannot inflate claimed disk savings.
pub(crate) fn unlink_payload(path: &Path) -> Result<(u64, u64), String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok((0, 0)),
        Err(e) => return Err(e.to_string()),
    };
    let size = file.metadata().map_err(|e| e.to_string())?.len();
    #[cfg(windows)]
    let (links, allocated) = {
        use std::os::windows::io::AsRawHandle;
        let mut info = std::mem::MaybeUninit::uninit();
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandle(
                file.as_raw_handle(),
                info.as_mut_ptr(),
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        let mut standard = std::mem::MaybeUninit::<
            windows_sys::Win32::Storage::FileSystem::FILE_STANDARD_INFO,
        >::uninit();
        if unsafe {
            windows_sys::Win32::Storage::FileSystem::GetFileInformationByHandleEx(
                file.as_raw_handle(),
                windows_sys::Win32::Storage::FileSystem::FileStandardInfo,
                standard.as_mut_ptr().cast(),
                std::mem::size_of_val(&standard) as u32,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().to_string());
        }
        (
            unsafe { info.assume_init() }.nNumberOfLinks as u64,
            unsafe { standard.assume_init() }.AllocationSize.max(0) as u64,
        )
    };
    #[cfg(unix)]
    let (links, allocated) = {
        use std::os::unix::fs::MetadataExt;
        let metadata = file.metadata().map_err(|e| e.to_string())?;
        (metadata.nlink(), metadata.blocks() * 512)
    };
    drop(file);
    fs::remove_file(path).map_err(|e| e.to_string())?;
    Ok((size, if links == 1 { allocated } else { 0 }))
}

#[tauri::command]
pub async fn scan_resources(window: WebviewWindow) -> Result<ResourceInventory, String> {
    crate::diagnostics::blocking(window, "resources.scan", |vault| inventory_at(&vault)).await
}

#[tauri::command]
pub async fn clean_resources(
    window: WebviewWindow,
    input: ResourceCleanupInput,
) -> Result<ResourceCleanupReport, String> {
    crate::diagnostics::blocking(window, "resources.cleanup", move |vault| {
        let report = cleanup_at(&vault, &input)?;
        if input.release_snapshots {
            schedule_cleanup(&vault);
        }
        Ok(report)
    })
    .await
}

fn cleanup_at(vault: &Path, input: &ResourceCleanupInput) -> Result<ResourceCleanupReport, String> {
    if (input.release_snapshots && input.ids.is_empty()) || input.ids.len() > 1000 {
        return Err("请选择 1～1000 个明确资源".into());
    }
    let gate = gate(vault)?;
    let _guard = gate.write().map_err(|_| "无法锁定资源维护")?;
    let inventory = inventory_with_backups(vault, false)?;
    let automatic_ids: Vec<String> = inventory
        .items
        .iter()
        .filter(|item| !item.references.any() && !item.pending_import)
        .map(|item| item.id.clone())
        .collect();
    let ids = if !input.release_snapshots && input.ids.is_empty() {
        &automatic_ids
    } else {
        &input.ids
    };
    let mut seen = HashSet::new();
    let mut report = ResourceCleanupReport::default();
    let mut released = Vec::new();
    for id in ids {
        if !seen.insert(id) {
            continue;
        }
        let result = (|| -> Result<(), String> {
            let item = inventory
                .items
                .iter()
                .find(|item| &item.id == id)
                .ok_or("资源已不存在，请重新扫描")?;
            if input.release_snapshots && item.kind != "file" {
                return Err("有引用图片不能转换为路径引用".into());
            }
            let path = checked_resource_path(vault, &item.relative_path)?;
            let mut connection = open_database(vault)?;
            let tx = connection
                .transaction_with_behavior(TransactionBehavior::Immediate)
                .map_err(|e| e.to_string())?;
            let owner_kind = reference_kind(&item.kind, &item.relative_path);
            if privately_referenced(&tx, owner_kind, id)? {
                return Err("该资源仍有受保护的引用，无法清理".into());
            }
            let documents = reference_documents(&tx, owner_kind, id)?;
            if !input.release_snapshots && (!documents.is_empty() || is_pinned(vault, id)?) {
                return Err("仍有正文/历史/候选引用，或本次运行刚导入，已保护".into());
            }
            if input.release_snapshots {
                if !documents.is_empty()
                    && input.reference_tokens.get(id) != Some(&reference_token(id, &documents)?)
                {
                    return Err("该文件仍有引用或影响范围已变化，请从高级入口重新核对并确认".into());
                }
            }
            let mut released_snapshot = None;
            if input.release_snapshots {
                let snapshot = crate::file_snapshot::get_at(vault, id)?;
                if snapshot.content_state != "pathOnly" {
                    tx.execute("INSERT INTO file_snapshot_states VALUES(?1,'released',?2) ON CONFLICT(snapshot_id) DO UPDATE SET state='released',changed_at=excluded.changed_at", params![id,now_millis()?]).map_err(|e| e.to_string())?;
                    released_snapshot = Some(snapshot);
                }
            } else {
                // Retain a retryable file path if unlink fails after the transaction.
                tx.execute("INSERT OR REPLACE INTO resource_cleanup_pending(resource_id,relative_path) VALUES(?1,?2)", params![id,item.relative_path]).map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM file_snapshots WHERE id=?1", [id])
                    .map_err(|e| e.to_string())?;
                tx.execute("DELETE FROM assets WHERE id=?1", [id])
                    .map_err(|e| e.to_string())?;
            }
            tx.commit()
                .map_err(|e| format!("资源状态保存失败，未删除文件：{e}"))?;
            if let Some(snapshot) = released_snapshot {
                released.push(snapshot);
            }
            let (logical, freed) = unlink_payload(&path)?;
            report.removed_logical_bytes += logical;
            report.freed_bytes += freed;
            if !input.release_snapshots {
                connection
                    .execute(
                        "DELETE FROM resource_cleanup_pending WHERE resource_id=?1",
                        [id],
                    )
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })();
        match result {
            Ok(()) => report.processed.push(id.clone()),
            Err(e) => report.failures.push(format!("{id}：{e}")),
        }
    }
    if input.include_backups && !released.is_empty() {
        crate::backup::release_snapshot_payloads_at(vault, &released, &mut report);
    }
    // Independent of the business database; a failed report write cannot undo
    // successful work or erase partial failures already returned to the caller.
    if let Err(error) = save_cleanup_report(vault, &report) {
        report
            .failures
            .push(format!("处理结果无法持久保存：{error}"));
    }
    Ok(report)
}

fn save_cleanup_report(vault: &Path, report: &ResourceCleanupReport) -> Result<(), String> {
    use std::io::Write;
    let mut temporary = tempfile::NamedTempFile::new_in(vault).map_err(|e| e.to_string())?;
    temporary
        .write_all(&serde_json::to_vec(report).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    temporary
        .persist(vault.join("resource-cleanup-result.json"))
        .map_err(|e| e.to_string())?;
    Ok(())
}

// A single coalesced worker per library. Triggers are startup/maintenance only,
// never body keystrokes; imported/read resources retain their session pins.
pub(crate) fn schedule_cleanup(vault: &Path) {
    static JOBS: OnceLock<Mutex<HashMap<PathBuf, bool>>> = OnceLock::new();
    let Ok(path) = fs::canonicalize(vault) else {
        return;
    };
    let jobs = JOBS.get_or_init(Default::default);
    let Ok(mut active) = jobs.lock() else {
        return;
    };
    if active.insert(path.clone(), true).is_some() {
        return;
    }
    drop(active);
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(3));
        if let Ok(mut active) = jobs.lock() {
            active.insert(path.clone(), false);
        }
        let report = cleanup_at(&path, &ResourceCleanupInput::default()).unwrap_or_else(|error| {
            ResourceCleanupReport {
                failures: vec![error],
                ..Default::default()
            }
        });
        if !report.failures.is_empty() {
            let _ = save_cleanup_report(&path, &report);
            crate::diagnostics::failure_at(
                &path,
                "resources.automatic",
                &report.failures.join("；"),
            );
            std::thread::sleep(std::time::Duration::from_secs(300));
            continue;
        }
        let Ok(mut active) = jobs.lock() else {
            return;
        };
        if active.get(&path) == Some(&true) {
            continue;
        }
        active.remove(&path);
        return;
    });
}

#[tauri::command]
pub async fn schedule_resource_cleanup(window: WebviewWindow) -> Result<(), String> {
    schedule_cleanup(&crate::storage::bound_vault_path(&window)?);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{create_document_at, initialize_vault_at, save_document_at};
    #[test]
    #[ignore = "Creates an independent native acceptance library; run explicitly once"]
    fn create_m18_acceptance_fixture() {
        use base64::Engine;
        let root =
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/m18-evidence/native-fixture");
        assert!(
            !root.exists(),
            "Never overwrite an existing acceptance library"
        );
        fs::create_dir_all(&root).unwrap();
        let vault = root.join("M18 资源与一图流.idea-vault");
        initialize_vault_at(&vault).unwrap();
        let mut image = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut image, 400, 900);
            encoder.set_color(png::ColorType::Rgb);
            let mut writer = encoder.write_header().unwrap();
            writer
                .write_image_data(&[154, 185, 203].repeat(400 * 900))
                .unwrap();
        }
        let asset = crate::asset::import_image_asset_for_test(
            &vault,
            &base64::engine::general_purpose::STANDARD.encode(image),
            "M18图片.png",
        )
        .unwrap();
        let original = root.join("M18共享文件.txt");
        fs::write(&original, "M18 文件原件，不允许资源清理删除。\n".repeat(50)).unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &original).unwrap();
        let image = format!("![图片](thoughtrail-asset://{})", asset.id);
        let file = format!("[共享文件.txt](thoughtrail-file://{})", snapshot.id);
        for i in 0..40 {
            let body = match i % 5 {
                0 => "纯文字，编辑和快速滚动检查 ABCDE\n".repeat(65),
                1 => format!("{image}\n图片之间的文字\n{image}"),
                2 => format!("{file}\n文件之间文字\n{file}"),
                3 => format!("脚注引用[^1]\n\n[^1]: 多段说明\n    {image}\n\n    末尾说明"),
                _ => format!(
                    "混合正文\n{image}\n中间文字\n{file}\n引用[^1]\n\n[^1]: 脚注说明\n    {file}"
                ),
            };
            create_document_at(&vault, &format!("M18 样本 {i:02}\n{body}")).unwrap();
        }
        // An unused path-only record exercises startup cleanup without deleting its original.
        open_database(&vault)
            .unwrap()
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=1048576",
                [],
            )
            .unwrap();
        let unused = root.join("M18无引用原件.bin");
        fs::File::create(&unused)
            .unwrap()
            .set_len(2 * 1048576)
            .unwrap();
        let orphan = crate::file_snapshot::import_at(&vault, &unused).unwrap();
        fs::write(root.join("fixture.json"), serde_json::to_vec_pretty(&serde_json::json!({"vault":vault,"orphan":orphan.id,"original":original,"unusedOriginal":unused,"image":asset.id,"snapshot":snapshot.id})).unwrap()).unwrap();
        println!("M18 fixture: {}", vault.display());
    }
    #[test]
    fn privacy_resource_inventory_cleanup_and_backup_keep_private_and_shared_bytes() {
        let (root, vault, snapshot) = fixture();
        let hidden = create_document_at(&vault, "独有住址正文").unwrap().id;
        let public = create_document_at(&vault, "普通公开正文").unwrap().id;
        let exclusive_file = root.path().join("独有文件名.txt");
        fs::write(&exclusive_file, "独有字节").unwrap();
        let exclusive = crate::file_snapshot::import_at(&vault, &exclusive_file).unwrap();
        let db = open_database(&vault).unwrap();
        let link = |id: &str| format!("[资源](thoughtrail-file://{id})");
        let side = |owner: &str, body: String| {
            db.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
                VALUES(?1,?2,'侧稿',?3,1,1,1)", params![uuid::Uuid::now_v7().to_string(),owner,body]).unwrap();
        };
        side(&hidden, format!("{}\n{}",link(&exclusive.id),link(&snapshot.id)));
        side(&public, link(&snapshot.id));
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&hidden]).unwrap();
        end_test_session(&vault);
        let inventory = inventory_at(&vault).unwrap();
        let serialized = serde_json::to_string(&inventory).unwrap();
        for value in [&hidden, &exclusive.id, "独有"] { assert!(!serialized.contains(value)); }
        assert_eq!(inventory.items.len(), 1);
        let item = &inventory.items[0];
        assert_eq!(item.id, snapshot.id);
        assert_eq!(item.references.current, 1);
        assert_eq!(item.documents[0].document_id, public);
        assert_eq!(item.documents[0].source, "sideDraft");
        assert!(public_resource(&db,"file",&snapshot.id).unwrap());
        assert!(!public_resource(&db,"file",&exclusive.id).unwrap());
        assert!(excerpt_has_private_resource(&db, &link(&exclusive.id)).unwrap());
        assert!(!excerpt_has_private_resource(&db, &link(&snapshot.id)).unwrap());
        assert!(cleanup_at(&vault, &ResourceCleanupInput::default()).unwrap().processed.is_empty());
        let release = ResourceCleanupInput { ids:vec![snapshot.id.clone()], release_snapshots:true, include_backups:true,
            reference_tokens:HashMap::from([(snapshot.id.clone(),item.reference_token.clone())]) };
        assert!(cleanup_at(&vault,&release).unwrap().processed.is_empty());
        for file in [&snapshot,&exclusive] { assert!(crate::file_snapshot::verify_at(&vault,file).unwrap().is_file()); }
        let backup = serde_json::to_value(crate::backup::create_backup_at(&vault,crate::backup::BackupKind::Manual,1).unwrap()).unwrap();
        assert_eq!(backup["documentCount"],2);
        assert_eq!(backup["assetCount"],2);
        let id = backup["id"].as_str().unwrap();
        // Later the file is only public in the live vault. The earlier private backup still owns its bytes.
        db.execute("DELETE FROM side_drafts WHERE document_id=?1", [&hidden]).unwrap();
        let released = cleanup_at(&vault,&release).unwrap();
        assert_eq!(released.failures.len(), 1);
        assert!(released.failures[0].contains("已保留其内容"));
        assert!(!released.failures[0].contains(&hidden));
        assert_eq!(released.processed, [snapshot.id]);
        let drill = serde_json::to_value(crate::backup::run_restore_drill_at(&vault,id).unwrap()).unwrap();
        assert_eq!(drill["complete"],true);
        assert!(drill["message"].as_str().unwrap().contains("2 个资源"));
    }

    #[test]
    fn automatic_cleanup_removes_orphan_records_and_never_external_files_or_backups() {
        let (root, vault, snapshot) = fixture();
        let image=crate::asset::import_image_asset_for_test(&vault,"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=","image.png").unwrap();
        let large = root.path().join("large.bin");
        fs::File::create(&large)
            .unwrap()
            .set_len(2 * 1048576)
            .unwrap();
        open_database(&vault)
            .unwrap()
            .execute(
                "UPDATE resource_preferences SET snapshot_limit_bytes=1048576",
                [],
            )
            .unwrap();
        let linked = crate::file_snapshot::import_at(&vault, &large).unwrap();
        let released_source = root.path().join("released.txt");
        fs::write(&released_source, "released orphan fixture").unwrap();
        let released = crate::file_snapshot::import_at(&vault, &released_source).unwrap();
        assert!(cleanup_at(
            &vault,
            &ResourceCleanupInput {
                ids: vec![released.id.clone()],
                release_snapshots: true,
                ..Default::default()
            }
        )
        .unwrap()
        .failures
        .is_empty());
        assert_eq!(
            crate::file_snapshot::get_at(&vault, &released.id)
                .unwrap()
                .content_state,
            "released"
        );
        assert!(cleanup_at(&vault, &ResourceCleanupInput::default())
            .unwrap()
            .processed
            .is_empty());
        let backup = serde_json::to_value(
            crate::backup::create_backup_at(&vault, crate::backup::BackupKind::Manual, 1).unwrap(),
        )
        .unwrap();
        end_test_session(&vault);
        // An active/reopened editor protects its undo lifetime even without DB references.
        pin_import(&vault, &image.id).unwrap();
        let report = cleanup_at(&vault, &ResourceCleanupInput::default()).unwrap();
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.processed.len(), 3);
        assert!(crate::file_snapshot::get_at(&vault, &released.id).is_err());
        assert!(released_source.exists());
        assert!(crate::file_snapshot::get_at(&vault, &linked.id).is_err());
        assert!(crate::file_snapshot::get_at(&vault, &snapshot.id).is_err());
        assert!(large.exists());
        assert!(Path::new(&snapshot.source_path).exists());
        assert_eq!(inventory_at(&vault).unwrap().items.len(), 1);
        assert_eq!(
            inventory_at(&vault)
                .unwrap()
                .last_cleanup
                .unwrap()
                .processed
                .len(),
            3
        );
        let restored = serde_json::to_value(
            crate::backup::run_restore_drill_at(&vault, backup["id"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(restored["complete"], true);
        end_test_session(&vault);
        assert_eq!(
            cleanup_at(&vault, &ResourceCleanupInput::default())
                .unwrap()
                .processed,
            vec![image.id]
        );
        assert!(inventory_at(&vault).unwrap().items.is_empty());
    }
    #[test]
    fn shared_reference_details_and_advanced_confirmation_are_checked_again_at_execution() {
        let (_root, vault, snapshot) = fixture();
        let uri = format!(
            "[file]({}{})",
            crate::file_snapshot::URI_PREFIX,
            snapshot.id
        );
        let a = create_document_at(&vault, &uri).unwrap();
        let b = create_document_at(&vault, "candidate owner").unwrap();
        let conn = open_database(&vault).unwrap();
        conn.execute("INSERT INTO polish_candidates(id,document_id,created_at,status,original_body,original_text,revised_text,selection_start,selection_end,summary,confidence,provider,model,polish_strength,elapsed_ms) VALUES('candidate',?1,1,'pending','before','before',?2,0,6,'',1,'ollama','model','light',1)",params![b.id,uri]).unwrap();
        let item = inventory_at(&vault).unwrap().items.remove(0);
        assert!(item
            .documents
            .iter()
            .any(|r| r.document_id == a.id && r.source == "current"));
        assert!(item
            .documents
            .iter()
            .any(|r| r.document_id == b.id && r.source == "candidates"));
        end_test_session(&vault);
        assert!(cleanup_at(&vault, &ResourceCleanupInput::default())
            .unwrap()
            .processed
            .is_empty());
        let mut input = ResourceCleanupInput {
            ids: vec![snapshot.id.clone()],
            release_snapshots: true,
            ..Default::default()
        };
        assert_eq!(cleanup_at(&vault, &input).unwrap().failures.len(), 1);
        input
            .reference_tokens
            .insert(snapshot.id.clone(), item.reference_token);
        create_document_at(&vault, &uri).unwrap();
        assert_eq!(cleanup_at(&vault, &input).unwrap().failures.len(), 1);
        input.reference_tokens = inventory_at(&vault)
            .unwrap()
            .items
            .into_iter()
            .map(|item| (item.id, item.reference_token))
            .collect();
        assert!(cleanup_at(&vault, &input).unwrap().failures.is_empty());
        assert_eq!(
            crate::file_snapshot::get_at(&vault, &snapshot.id)
                .unwrap()
                .content_state,
            "released"
        );
        assert!(Path::new(&snapshot.source_path).exists());
        assert!(cleanup_at(&vault, &ResourceCleanupInput::default())
            .unwrap()
            .processed
            .is_empty());
    }
    #[test]
    fn failed_payload_cleanup_retains_a_queryable_retry_and_finishes_safely() {
        let (_root, vault, snapshot) = fixture();
        let payload = vault.join(&snapshot.relative_path);
        fs::remove_file(&payload).unwrap();
        fs::create_dir(&payload).unwrap();
        end_test_session(&vault);
        let report = cleanup_at(&vault, &ResourceCleanupInput::default()).unwrap();
        assert_eq!(report.failures.len(), 1);
        assert!(report.processed.is_empty());
        assert_eq!(
            inventory_at(&vault)
                .unwrap()
                .last_cleanup
                .unwrap()
                .failures
                .len(),
            1
        );
        fs::remove_dir(&payload).unwrap();
        fs::write(&payload, "retry payload").unwrap();
        let report = cleanup_at(&vault, &ResourceCleanupInput::default()).unwrap();
        assert_eq!(report.processed, vec![snapshot.id]);
        assert!(report.failures.is_empty());
        assert!(inventory_at(&vault).unwrap().items.is_empty());
        assert!(Path::new(&snapshot.source_path).exists());
    }
    fn fixture() -> (
        tempfile::TempDir,
        PathBuf,
        crate::file_snapshot::FileSnapshot,
    ) {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        initialize_vault_at(&vault).unwrap();
        let source = root.path().join("explicit-test-file.txt");
        fs::write(&source, "recoverable test content").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &source).unwrap();
        (root, vault, snapshot)
    }
    #[test]
    fn orphan_scan_protects_unsaved_imports_and_rechecks_history_before_deleting() {
        let (_root, vault, snapshot) = fixture();
        let input = ResourceCleanupInput {
            ids: vec![snapshot.id.clone()],
            release_snapshots: false,
            include_backups: false,
            ..Default::default()
        };
        let blocked = cleanup_at(&vault, &input).unwrap();
        assert_eq!(blocked.failures.len(), 1);
        assert!(vault.join(&snapshot.relative_path).exists());
        pins()
            .lock()
            .unwrap()
            .remove(&(fs::canonicalize(&vault).unwrap(), snapshot.id.clone()));
        let doc = create_document_at(
            &vault,
            &format!(
                "[test]({}{})",
                crate::file_snapshot::URI_PREFIX,
                snapshot.id
            ),
        )
        .unwrap();
        save_document_at(
            &vault,
            &serde_json::from_value(serde_json::json!({"id":doc.id,"body":"edited body"})).unwrap(),
        )
        .unwrap();
        let inventory = inventory_at(&vault).unwrap();
        assert!(
            inventory
                .items
                .iter()
                .find(|item| item.id == snapshot.id)
                .unwrap()
                .references
                .history
                > 0
        );
        let blocked = cleanup_at(&vault, &input).unwrap();
        assert_eq!(blocked.failures.len(), 1);
        assert!(vault.join(&snapshot.relative_path).exists());
    }
    #[test]
    fn explicit_release_preserves_body_history_and_path_in_working_and_backup_databases() {
        let (_root, vault, snapshot) = fixture();
        let markdown = format!(
            "[test]({}{})",
            crate::file_snapshot::URI_PREFIX,
            snapshot.id
        );
        let doc = create_document_at(&vault, &markdown).unwrap();
        save_document_at(
            &vault,
            &serde_json::from_value(serde_json::json!({"id":doc.id,"body":"current body"}))
                .unwrap(),
        )
        .unwrap();
        let backup =
            crate::backup::create_backup_at(&vault, crate::backup::BackupKind::Manual, 1).unwrap();
        let backup = serde_json::to_value(backup).unwrap();
        let before: i64 = open_database(&vault)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM revisions", [], |r| r.get(0))
            .unwrap();
        let report = cleanup_at(
            &vault,
            &ResourceCleanupInput {
                reference_tokens: inventory_at(&vault)
                    .unwrap()
                    .items
                    .into_iter()
                    .map(|item| (item.id, item.reference_token))
                    .collect(),
                ids: vec![snapshot.id.clone(), snapshot.id.clone()],
                release_snapshots: true,
                include_backups: true,
            },
        )
        .unwrap();
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.processed.len(), 1);
        assert!(report.removed_logical_bytes > snapshot.size_bytes as u64);
        assert!(!vault.join(&snapshot.relative_path).exists());
        let stored = crate::file_snapshot::get_at(&vault, &snapshot.id).unwrap();
        assert_eq!(stored.content_state, "released");
        assert_eq!(stored.source_path, snapshot.source_path);
        let conn = open_database(&vault).unwrap();
        assert_eq!(
            conn.query_row("SELECT body FROM documents WHERE id=?1", [&doc.id], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
            "current body"
        );
        assert_eq!(
            conn.query_row("SELECT COUNT(*) FROM revisions", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            before
        );
        let backup_conn = Connection::open_with_flags(
            vault
                .join("backups")
                .join(backup["fileName"].as_str().unwrap()),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        assert_eq!(
            crate::file_snapshot::content_state(&backup_conn, &snapshot.id).unwrap(),
            "released"
        );
        assert_eq!(
            backup_conn
                .query_row(
                    "SELECT source_path FROM file_snapshots WHERE id=?1",
                    [&snapshot.id],
                    |r| r.get::<_, String>(0)
                )
                .unwrap(),
            snapshot.source_path
        );
        drop(backup_conn);
        let drill = serde_json::to_value(
            crate::backup::run_restore_drill_at(&vault, backup["id"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(drill["valid"], true);
        assert_eq!(drill["complete"], true);
        assert!(cleanup_at(
            &vault,
            &ResourceCleanupInput {
                reference_tokens: inventory_at(&vault)
                    .unwrap()
                    .items
                    .into_iter()
                    .map(|item| (item.id, item.reference_token))
                    .collect(),
                ids: vec![snapshot.id],
                release_snapshots: true,
                include_backups: true,
            }
        )
        .unwrap()
        .failures
        .is_empty());
    }
    #[test]
    fn batch_release_keeps_unselected_snapshot_and_document_history() {
        fn contents(db: &Connection) -> Vec<(String, String, String, String)> {
            db.prepare(
                "SELECT 'doc', id, title, body FROM documents
                 UNION ALL SELECT document_id, id, title, body FROM revisions
                 UNION ALL SELECT 'file', id, source_path, relative_path FROM file_snapshots ORDER BY 1, 2",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
        }

        let (root, vault, control) = fixture();
        let selected: Vec<_> = (0..3)
            .map(|i| {
                let path = root.path().join(format!("sample-{i}.txt"));
                fs::write(&path, format!("unchanged original {i}")).unwrap();
                crate::file_snapshot::import_at(&vault, &path).unwrap()
            })
            .collect();
        let doc = create_document_at(&vault, "earlier text").unwrap();
        save_document_at(
            &vault,
            &serde_json::from_value(serde_json::json!({"id":doc.id,"body":"later text"})).unwrap(),
        )
        .unwrap();
        let before = contents(&open_database(&vault).unwrap());
        assert!(before.iter().any(|row| row.0 == doc.id));
        let backup =
            crate::backup::create_backup_at(&vault, crate::backup::BackupKind::Manual, 1).unwrap();
        let backup = serde_json::to_value(backup).unwrap();
        let assets = vault
            .join("backups")
            .join(backup["assetDirectory"].as_str().unwrap());
        let archived_file =
            |path: &str| assets.join(Path::new(path).strip_prefix("assets").unwrap());
        for file in &selected {
            assert!(archived_file(&file.relative_path).is_file());
        }
        let ids: Vec<_> = selected.iter().map(|s| s.id.clone()).collect();
        let report = cleanup_at(
            &vault,
            &ResourceCleanupInput {
                ids: ids.clone(),
                release_snapshots: true,
                include_backups: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert!(report.failures.is_empty(), "{:?}", report.failures);
        assert_eq!(report.processed, ids);
        for (i, s) in selected.iter().enumerate() {
            assert!(!vault.join(&s.relative_path).try_exists().unwrap());
            assert!(!archived_file(&s.relative_path).try_exists().unwrap());
            assert_eq!(
                fs::read_to_string(&s.source_path).unwrap(),
                format!("unchanged original {i}")
            );
        }
        let original = fs::read(&control.source_path).unwrap();
        assert_eq!(
            fs::read(vault.join(&control.relative_path)).unwrap(),
            original
        );
        assert_eq!(
            fs::read(archived_file(&control.relative_path)).unwrap(),
            original
        );
        let archived = Connection::open_with_flags(
            vault
                .join("backups")
                .join(backup["fileName"].as_str().unwrap()),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        )
        .unwrap();
        let working = open_database(&vault).unwrap();
        for db in [&*working, &archived] {
            assert_eq!(contents(db), before);
            for s in &selected {
                assert_eq!(
                    crate::file_snapshot::content_state(db, &s.id).unwrap(),
                    "released"
                );
            }
            assert_eq!(
                crate::file_snapshot::content_state(db, &control.id).unwrap(),
                "snapshot"
            );
        }
        drop(archived);
        drop(working);
        let drill = serde_json::to_value(
            crate::backup::run_restore_drill_at(&vault, backup["id"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(drill["valid"], true);
        assert_eq!(drill["complete"], true);
    }

    #[test]
    fn failed_release_transaction_keeps_payload_and_does_not_change_backups() {
        let (_root, vault, snapshot) = fixture();
        let backup = serde_json::to_value(
            crate::backup::create_backup_at(&vault, crate::backup::BackupKind::Manual, 1).unwrap(),
        )
        .unwrap();
        let connection = open_database(&vault).unwrap();
        connection.execute_batch("CREATE TRIGGER fail_release BEFORE INSERT ON file_snapshot_states BEGIN SELECT RAISE(ABORT,'test release blocked'); END").unwrap();
        let report = cleanup_at(
            &vault,
            &ResourceCleanupInput {
                ids: vec![snapshot.id.clone()],
                release_snapshots: true,
                include_backups: true,
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(report.failures.len(), 1);
        assert!(report.processed.is_empty());
        assert!(vault.join(&snapshot.relative_path).exists());
        assert_eq!(
            crate::file_snapshot::get_at(&vault, &snapshot.id)
                .unwrap()
                .content_state,
            "snapshot"
        );
        let drill = serde_json::to_value(
            crate::backup::run_restore_drill_at(&vault, backup["id"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(drill["complete"], true);
    }
}
