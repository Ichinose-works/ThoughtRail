use super::{
    checked_path, populate, prepare_location, read_limited, readonly, seed, FixtureResult,
    Location, Marker, Status, APP_ID, DIRECTORY, KIND, MARKER,
};
use rusqlite::{Connection, OptionalExtension};
use std::{
    fs,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const DISCARD_RECEIPT: &str = ".discard-previous-vault";

pub(super) fn current(location: &Location) -> FixtureResult<bool> {
    let owner = location.owner()?;
    let batch = seed::status(owner.vault_id).batch;
    Ok(readonly(&location.root)?.query_row(
        "SELECT EXISTS(SELECT 1 FROM manual_acceptance_batches WHERE name=?1)",
        [batch],
        |r| r.get(0),
    )?)
}

// Tauri's Windows single-instance plugin creates this named object for the entire
// process lifetime. Reserving the name also prevents a second launch in mid-swap.
#[cfg(windows)]
fn offline() -> FixtureResult<std::os::windows::io::OwnedHandle> {
    use std::os::windows::io::{FromRawHandle, OwnedHandle};
    use windows_sys::Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        System::Threading::CreateMutexW,
    };
    let name: Vec<u16> = format!("{APP_ID}-sim\0").encode_utf16().collect();
    let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
    let code = unsafe { GetLastError() };
    if handle.is_null() {
        return Err(std::io::Error::from_raw_os_error(code as i32).into());
    }
    let handle = unsafe { OwnedHandle::from_raw_handle(handle) };
    if code == ERROR_ALREADY_EXISTS {
        return Err("请先正常保存并关闭开发版的窗口，再交付新批次。原试写仍在。".into());
    }
    Ok(handle)
}

pub(super) fn prepare(location: Location) -> FixtureResult<Status> {
    if location.root.try_exists()?
        && current(&location)?
        && !checked_path(&location.root, Path::new(DISCARD_RECEIPT))?.try_exists()?
    {
        return prepare_location(location);
    }
    let parent = location.root.parent().ok_or("验收库缺少父目录")?;
    let next = checked_path(parent, Path::new(".next-manual-acceptance"))?;
    if !location.root.try_exists()? && !next.try_exists()? {
        return prepare_location(location);
    }
    #[cfg(windows)]
    let _exclusive = offline()?;
    let journal = if location.daily {
        dirs::data_local_dir()
            .ok_or("未找到开发版状态目录")?
            .join(APP_ID)
            .join("window-session-v1.json")
    } else {
        checked_path(parent, Path::new("window-session-v1.json"))?
    };
    rotate(location, &journal)
}

pub(super) fn rotate(location: Location, journal: &Path) -> FixtureResult<Status> {
    let parent = location.root.parent().ok_or("验收库缺少父目录")?;
    let next = checked_path(parent, Path::new(".next-manual-acceptance"))?;
    let staged = Location {
        root: next.clone(),
        ..location.clone()
    };
    if location.root.try_exists()? && current(&location)? {
        finish_discard(&location)?;
        return prepare_location(location);
    }
    if !next.try_exists()? {
        let old_id = location.owner()?.vault_id;
        let temp = tempfile::Builder::new()
            .prefix(".preparing-delivery-")
            .tempdir_in(parent)?;
        populate(&location, temp.path())?;
        fs::write(temp.path().join(".previous-vault-id"), &old_id)?;
        fs::rename(temp.path(), &next)?;
    }
    let new_id = staged.owner()?.vault_id;
    let old_id = fs::read_to_string(checked_path(&next, Path::new(".previous-vault-id"))?)?;
    Uuid::parse_str(&old_id)?;
    if old_id == new_id {
        return Err("换批所用的两个库身份相同".into());
    }
    let retired = retired_path(parent, &new_id)?;

    if location.root.try_exists()? {
        if location.owner()?.vault_id != old_id || retired.try_exists()? {
            return Err("待交付副本与上批现场不符，已保留原件".into());
        }
        // A damaged journal must leave the original scene accessible at its usual
        // path. The author may also have adjusted preferences since a failed try.
        crate::window_sessions::workspaces::check_acceptance_journal(journal)?;
        copy_library_preferences(&location.root, &next)?;
        // Windows may still deny this rename (for example an external SQLite
        // reader). Until it succeeds, both the library and its journal stay live.
        fs::rename(&location.root, &retired)?;
    }
    // Releases before M32 could have moved the previous vault to a permanent
    // archive before an interrupted publication. Only read its identity.
    let (previous, discard) = if retired.try_exists()? {
        (retired, true)
    } else {
        let archive_id = Uuid::parse_str(&fs::read_to_string(checked_path(
            &next,
            Path::new(".archive-id"),
        )?)?)?;
        let legacy = Path::new("archives")
            .join(archive_id.to_string())
            .join(DIRECTORY);
        (checked_path(parent, &legacy)?, false)
    };
    let source = Location {
        root: previous,
        ..location.clone()
    };
    if source.owner()?.vault_id != old_id {
        return Err("上批库与换批记录身份不符".into());
    }
    crate::window_sessions::workspaces::retire_acceptance_windows(journal, &old_id)?;
    if discard {
        // Carries authorization for exactly this retired sibling across rename
        // and retry, even if deletion of its contents stops partway.
        fs::write(checked_path(&next, Path::new(DISCARD_RECEIPT))?, &old_id)?;
    }
    fs::rename(&next, &location.root)?;
    finish_discard(&location)?;
    if !current(&location)? {
        return rotate(location, journal);
    }
    Ok(seed::status(new_id))
}

fn retired_path(parent: &Path, new_id: &str) -> FixtureResult<PathBuf> {
    let id = Uuid::parse_str(new_id)?;
    checked_path(
        parent,
        Path::new(&format!(".replaced-manual-acceptance-{id}")),
    )
}

fn finish_discard(location: &Location) -> FixtureResult<()> {
    let receipt = checked_path(&location.root, Path::new(DISCARD_RECEIPT))?;
    if !receipt.try_exists()? {
        return Ok(());
    }
    let old_id = fs::read_to_string(&receipt)?;
    let previous_id = fs::read_to_string(checked_path(
        &location.root,
        Path::new(".previous-vault-id"),
    )?)?;
    let new_id = location.owner()?.vault_id;
    if old_id != previous_id || old_id == new_id || Uuid::parse_str(&old_id).is_err() {
        return Err("换批临时目录的清理凭据与验收库不符".into());
    }
    let retired = retired_path(location.root.parent().ok_or("缺少验收库父目录")?, &new_id)?;
    if retired.try_exists()? {
        // Keep the ownership marker until the contents have gone. A retry can
        // authenticate even a partially removed directory and cannot erase a
        // replacement merely because someone reused the retired directory name.
        let marker_path = checked_path(&retired, Path::new(MARKER))?;
        if marker_path.try_exists()? {
            let marker: Marker = serde_json::from_slice(&read_limited(&marker_path, 4096)?)?;
            if marker.kind != KIND
                || marker.location != location.relative
                || marker.vault_id != old_id
            {
                return Err("待清理目录的人工验收身份与换批记录不符".into());
            }
            for entry in fs::read_dir(&retired)? {
                let entry = entry?;
                if entry.file_name() == MARKER {
                    continue;
                }
                let kind = entry.file_type()?;
                #[cfg(windows)]
                {
                    use std::os::windows::fs::FileTypeExt;
                    if kind.is_symlink_dir() {
                        fs::remove_dir(entry.path())?;
                        continue;
                    }
                }
                if kind.is_dir() {
                    fs::remove_dir_all(entry.path())?;
                } else {
                    fs::remove_file(entry.path())?;
                }
            }
            fs::remove_file(marker_path)?;
        }
        // With no marker only an already empty directory can be removed.
        fs::remove_dir(retired)?;
    }
    fs::remove_file(receipt)?;
    Ok(())
}

fn copy_library_preferences(old_root: &Path, new_root: &Path) -> FixtureResult<()> {
    let mut db = Connection::open(new_root.join("vault.sqlite3"))?;
    let previous = readonly(old_root)?;
    let tx = db.transaction()?;
    // Only singleton preferences transfer. IDs, library membership, paused work
    // items and document-specific targets belong to their original samples.
    for (table, fields) in [
        ("resource_preferences", &["snapshot_limit_bytes"][..]),
        (
            "aggregate_settings",
            &["capacity_limit", "root_sort_mode"][..],
        ),
        (
            "folder_creation_preferences",
            &["ordinary_document_sort", "aggregate_document_sort"][..],
        ),
        (
            "organization_control",
            &["folders_first", "settings_import_id"][..],
        ),
        ("ai_queue_state", &["paused"][..]),
    ] {
        for field in fields {
            let available: bool = previous.query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name=?2)",
                [table, field],
                |r| r.get(0),
            )?;
            if available {
                let value = previous
                    .query_row(&format!("SELECT {field} FROM {table}"), [], |r| {
                        r.get::<_, rusqlite::types::Value>(0)
                    })
                    .optional()?;
                if let Some(value) = value {
                    tx.execute(&format!("UPDATE {table} SET {field}=?1"), [value])?;
                }
            }
        }
    }
    tx.commit()?;
    Ok(())
}
