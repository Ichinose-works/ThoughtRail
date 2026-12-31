//! Initialization belongs to opening/rebinding a library, not to every body read.
use super::*;
use std::io::Read;
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex, OnceLock,
};
#[derive(Clone, PartialEq, Eq)]
struct Stamp {
    manifest: Vec<u8>,
    identity: (u64, u64),
}
#[derive(Default)]
struct Gate {
    ready: Mutex<Option<(u64, Stamp)>>,
    generation: AtomicU64,
}
static GATES: OnceLock<Mutex<HashMap<PathBuf, Arc<Gate>>>> = OnceLock::new();
fn gate(path: &Path) -> Result<Arc<Gate>, String> {
    let key = fs::canonicalize(path).unwrap_or_else(|_| path.to_owned());
    let mut gates = GATES
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "库初始化协调不可用")?;
    Ok(gates.entry(key).or_default().clone())
}
fn stamp(path: &Path) -> Result<Stamp, String> {
    let mut manifest = Vec::new();
    fs::File::open(path.join("manifest.json"))
        .and_then(|file| file.take(65537).read_to_end(&mut manifest))
        .map_err(|e| format!("无法校验库清单：{e}"))?;
    if manifest.len() > 65536 {
        return Err("库清单超过安全大小".into());
    }
    let file =
        fs::File::open(path.join("vault.sqlite3")).map_err(|e| format!("无法校验库文件：{e}"))?;
    let identity = file_identity(&file).map_err(|e| format!("无法校验库文件身份：{e}"))?;
    Ok(Stamp { manifest, identity })
}
#[cfg(windows)]
fn file_identity(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION,
    };
    let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok((
        info.dwVolumeSerialNumber as u64,
        ((info.nFileIndexHigh as u64) << 32) | info.nFileIndexLow as u64,
    ))
}
#[cfg(unix)]
fn file_identity(file: &fs::File) -> std::io::Result<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    let metadata = file.metadata()?;
    Ok((metadata.dev(), metadata.ino()))
}

pub(super) fn invalidate(path: &Path) {
    if let Ok(gate) = gate(path) {
        gate.generation.fetch_add(1, Ordering::AcqRel);
    }
}
pub(super) fn initialize(path: &Path) -> Result<VaultInfo, String> {
    let gate = gate(path)?;
    let mut ready = crate::diagnostics::measure("library.init_gate", || {
        gate.ready.lock().map_err(|_| "库初始化协调不可用".into())
    })?;
    *ready = None;
    let generation = gate.generation.load(Ordering::Acquire);
    let result = initialize_vault_inner(path);
    if result.is_ok() {
        *ready = Some((generation, stamp(path)?));
    }
    result
}
pub(super) fn ensure(path: &Path) -> Result<(), String> {
    let gate = gate(path)?;
    let mut ready = crate::diagnostics::measure("library.init_gate", || {
        gate.ready.lock().map_err(|_| "库初始化协调不可用".into())
    })?;
    let generation = gate.generation.load(Ordering::Acquire);
    let current = stamp(path).ok();
    if ready
        .as_ref()
        .is_some_and(|(g, s)| *g == generation && Some(s) == current.as_ref())
    {
        return Ok(());
    }
    *ready = None;
    crate::diagnostics::measure("library.initialize", || initialize_vault_inner(path))?;
    *ready = Some((generation, stamp(path)?));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn abandoned(root: &Path, id: &str) {
        open_database(root)
            .unwrap()
            .execute(
                "UPDATE documents SET draft_session='interrupted-process' WHERE id=?1",
                [id],
            )
            .unwrap();
    }
    fn closed(root: &Path, id: &str) -> bool {
        open_database(root)
            .unwrap()
            .query_row(
                "SELECT draft_closed FROM documents WHERE id=?1",
                [id],
                |r| r.get(0),
            )
            .unwrap()
    }
    #[test]
    #[ignore = "Creates an explicitly selected independent Windows acceptance library"]
    fn create_diagnostic_acceptance_library() {
        let root = PathBuf::from(
            std::env::var("THOUGHTRAIL_DIAGNOSTIC_FIXTURE").expect("explicit target required"),
        );
        assert!(!root.exists(), "never overwrite a fixture");
        initialize_vault_at(&root).unwrap();
        for number in 1..=2 {
            let doc = create_document_at(
                &root,
                &format!(
                    "诊断验收 {number}\n{}",
                    "这是独立的诊断测试正文。".repeat(40)
                ),
            )
            .unwrap();
            draft_lifecycle::retain_document_at(&root, &doc.id).unwrap();
        }
        println!("independent fixture: {}", root.display());
    }
    #[test]
    fn runtime_reads_do_not_repeat_startup_protection_but_rebinding_does() {
        let root = tempfile::tempdir().unwrap();
        let doc = create_document_at(root.path(), "").unwrap();
        abandoned(root.path(), &doc.id);
        for _ in 0..3 {
            assert_eq!(
                get_active_document_at(root.path(), &doc.id).unwrap().id,
                doc.id
            );
        }
        assert!(!closed(root.path(), &doc.id));
        initialize_vault_at(root.path()).unwrap();
        assert!(closed(root.path(), &doc.id));
    }
    #[test]
    fn explicit_failure_invalidation_revalidates_and_never_deletes_abandoned_body() {
        let root = tempfile::tempdir().unwrap();
        let doc = create_document_at(root.path(), "保留正文").unwrap();
        abandoned(root.path(), &doc.id);
        invalidate(root.path());
        ensure(root.path()).unwrap();
        assert!(closed(root.path(), &doc.id));
        assert_eq!(
            get_active_document_at(root.path(), &doc.id).unwrap().body,
            "保留正文"
        );
    }
    #[test]
    fn manifest_changes_and_failed_initialization_are_not_cached_as_ready() {
        let root = tempfile::tempdir().unwrap();
        initialize_vault_at(root.path()).unwrap();
        let manifest = root.path().join("manifest.json");
        let original = fs::read(&manifest).unwrap();
        fs::write(&manifest, "broken").unwrap();
        assert!(ensure(root.path()).is_err());
        fs::write(&manifest, original).unwrap();
        ensure(root.path()).unwrap();
        let connection = open_database(root.path()).unwrap();
        connection
            .execute(
                "INSERT INTO schema_migrations(version,applied_at) VALUES (?1,0)",
                [SCHEMA_VERSION + 1],
            )
            .unwrap();
        drop(connection);
        invalidate(root.path());
        assert!(ensure(root.path()).unwrap_err().contains("高于"));
        assert!(ensure(root.path()).is_err());
        open_database(root.path())
            .unwrap()
            .execute(
                "DELETE FROM schema_migrations WHERE version=?1",
                [SCHEMA_VERSION + 1],
            )
            .unwrap();
        ensure(root.path()).unwrap();
    }
    #[test]
    fn database_replacement_invalidates_even_with_unchanged_manifest() {
        let root = tempfile::tempdir().unwrap();
        initialize_vault_at(root.path()).unwrap();
        let before = stamp(root.path()).unwrap();
        let path = root.path().join("vault.sqlite3");
        let old = root.path().join("previous.sqlite3");
        fs::rename(&path, &old).unwrap();
        fs::copy(&old, &path).unwrap();
        assert!(stamp(root.path()).unwrap() != before);
        ensure(root.path()).unwrap();
        assert_eq!(
            open_database(root.path())
                .unwrap()
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }
    #[test]
    fn canonical_concurrent_reads_and_checked_saves_keep_cas_and_full_durability() {
        let directory = tempfile::tempdir().unwrap();
        // Runtime library binding canonicalizes on Windows (\\?\C:\...), while
        // ordinary tempfile paths missed the SQLite UNC-classification defect.
        let root = fs::canonicalize(directory.path()).unwrap();
        let doc = create_document_at(&root, "").unwrap();
        let mut previous = String::new();
        for n in 0..100 {
            let next = format!("第 {n} 次正文");
            save_document_checked_at(
                &root,
                &SaveDocumentCheckedInput {
                    id: doc.id.clone(),
                    body: next.clone(),
                    expected_body: previous,
                    force: false,
                    passages: Vec::new(),
                },
            )
            .unwrap();
            std::thread::scope(|scope| {
                let workers: Vec<_> = (0..12)
                    .map(|_| scope.spawn(|| get_active_document_at(&root, &doc.id).unwrap().body))
                    .collect();
                for worker in workers {
                    assert_eq!(worker.join().unwrap(), next);
                }
            });
            previous = next;
        }
        assert!(save_document_checked_at(
            &root,
            &SaveDocumentCheckedInput {
                id: doc.id.clone(),
                body: "stale".into(),
                expected_body: String::new(),
                force: false,
                passages: Vec::new(),
            }
        )
        .unwrap_err()
        .contains("BODY_CONFLICT"));
        assert_eq!(
            get_active_document_at(&root, &doc.id).unwrap().body,
            previous
        );
        let connection = open_database(&root).unwrap();
        assert_eq!(
            connection
                .query_row("PRAGMA synchronous", [], |r| r.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(
            connection
                .query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
                .unwrap(),
            "ok"
        );
    }
}
