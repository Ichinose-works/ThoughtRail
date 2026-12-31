use super::{check_owner, checked_path, get_side, passages, sql, SideDraft};
use crate::storage::{
    insert_revision_snapshot, now_millis, open_database, PERIODIC_REVISION_INTERVAL_MS,
};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;
use std::path::Path;
use tauri::WebviewWindow;

pub(crate) const MIGRATION: &str = "
CREATE TABLE side_draft_revisions (
    side_id TEXT NOT NULL REFERENCES side_drafts(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL, name TEXT NOT NULL, body TEXT NOT NULL,
    created_at INTEGER NOT NULL, reason TEXT NOT NULL,
    PRIMARY KEY(side_id, revision)
);
INSERT INTO side_draft_revisions(side_id,revision,name,body,created_at,reason)
    SELECT id,revision,name,body,CAST(unixepoch('subsec') * 1000 AS INTEGER),'baseline' FROM side_drafts;
CREATE VIEW recoverable_revision_bodies AS
    SELECT document_id,body FROM revisions UNION ALL
    SELECT s.document_id,r.body FROM side_draft_revisions r JOIN side_drafts s ON s.id=r.side_id;";

pub(crate) fn checkpoint(
    tx: &Transaction<'_>,
    side_id: &str,
    now: i64,
    reason: &str,
) -> Result<(), String> {
    // A version keeps the words themselves: a passage it held may since have changed or gone.
    let raw: String = tx
        .query_row(
            "SELECT body FROM side_drafts WHERE id=?1",
            [side_id],
            |row| row.get(0),
        )
        .map_err(sql)?;
    let (body, _) = passages::expand(tx, side_id, &raw)?;
    tx.execute(
        "INSERT INTO side_draft_revisions(side_id,revision,name,body,created_at,reason)
         SELECT id,revision,name,?4,?2,?3 FROM side_drafts WHERE id=?1
         ON CONFLICT(side_id,revision) DO NOTHING",
        params![side_id, now, reason, body],
    )
    .map_err(sql)?;
    Ok(())
}

pub(super) fn maybe_periodic(tx: &Transaction<'_>, side_id: &str, now: i64) -> Result<(), String> {
    let latest: Option<i64> = tx.query_row(
        "SELECT created_at FROM side_draft_revisions WHERE side_id=?1 ORDER BY revision DESC LIMIT 1",
        [side_id], |row| row.get(0),
    ).optional().map_err(sql)?;
    if latest.is_none_or(|last| now.saturating_sub(last) >= PERIODIC_REVISION_INTERVAL_MS) {
        checkpoint(tx, side_id, now, "periodic")?;
    }
    Ok(())
}

// A successful transfer consumes the side row. Move its recoverable content to
// the owner's normal history before the foreign-key cascade removes the snapshots.
pub(super) fn move_to_main(tx: &Transaction<'_>, owner: &str, side_id: &str) -> Result<(), String> {
    let (title, kind, folder): (String, String, String) = tx
        .query_row(
            "SELECT title,document_type,COALESCE(folder_id,'inbox') FROM documents WHERE id=?1",
            [owner],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(sql)?;
    let mut query = tx.prepare(
        "SELECT created_at,name,body FROM side_draft_revisions WHERE side_id=?1 ORDER BY revision",
    ).map_err(sql)?;
    let mut rows = query.query([side_id]).map_err(sql)?;
    while let Some(row) = rows.next().map_err(sql)? {
        let name: String = row.get(1).map_err(sql)?;
        let body: String = row.get(2).map_err(sql)?;
        insert_revision_snapshot(
            tx,
            owner,
            &crate::language::pick(format!("侧稿《{name}》转回前"), format!("Before moving back the side draft “{name}”")),
            row.get(0).map_err(sql)?,
            (&title, &body, &kind, &folder),
        )?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItem {
    revision: i64,
    created_at: i64,
    reason: String,
    name: String,
    excerpt: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct History {
    current: SideDraft,
    items: Vec<HistoryItem>,
    selected_body: Option<String>,
}

fn read(
    db: &Connection,
    owner: &str,
    side_id: &str,
    selected: Option<i64>,
) -> Result<History, String> {
    check_owner(db, owner)?;
    let mut current = get_side(db, owner, side_id)?;
    current.body = passages::expand(db, side_id, &current.body)?.0;
    let mut query = db
        .prepare(
            "SELECT revision,created_at,reason,name,substr(body,1,100)
         FROM side_draft_revisions WHERE side_id=?1 ORDER BY revision DESC",
        )
        .map_err(sql)?;
    let items = query
        .query_map([side_id], |row| {
            Ok(HistoryItem {
                revision: row.get(0)?,
                created_at: row.get(1)?,
                reason: row.get(2)?,
                name: row.get(3)?,
                excerpt: row.get(4)?,
            })
        })
        .map_err(sql)?
        .collect::<Result<_, _>>()
        .map_err(sql)?;
    let selected_body = selected
        .map(|revision| {
            db.query_row(
                "SELECT body FROM side_draft_revisions WHERE side_id=?1 AND revision=?2",
                params![side_id, revision],
                |row| row.get(0),
            )
            .map_err(sql)
        })
        .transpose()?;
    Ok(History {
        current,
        items,
        selected_body,
    })
}

#[tauri::command]
pub async fn read_side_draft_history(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
    side_id: String,
    revision: Option<i64>,
) -> Result<History, String> {
    let path = checked_path(&window, &library_id)?;
    crate::diagnostics::unbound(window, "read_side_draft_history", move || {
        let mut db = open_database(&path)?;
        let tx = db.transaction().map_err(sql)?;
        read(&tx, &document_id, &side_id, revision)
    })
    .await
}

pub(super) fn restore_at(
    path: &Path,
    owner: &str,
    side_id: &str,
    revision: i64,
    expected: i64,
) -> Result<(), String> {
    let mut db = open_database(path)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    check_owner(&tx, owner)?;
    let current = get_side(&tx, owner, side_id)?;
    if current.revision != expected {
        return Err("侧稿内容已变化，请重新查看差异后再恢复".into());
    }
    let (body, name): (String, String) = tx
        .query_row(
            "SELECT body,name FROM side_draft_revisions WHERE side_id=?1 AND revision=?2",
            params![side_id, revision],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(sql)?
        .ok_or("本侧稿中找不到这个版本")?;
    let body = passages::adopt(&tx, side_id, &body)?;
    if current.body != body || current.name != name {
        let now = now_millis()?;
        checkpoint(&tx, side_id, now, "restore")?;
        tx.execute(
            "UPDATE side_drafts SET name=?1,body=?2,updated_at=?3,revision=revision+1 WHERE id=?4",
            params![name, body, now, side_id],
        )
        .map_err(sql)?;
        crate::paragraph_refs::sync_source(&tx, side_id, &body)?;
        passages::prune(&tx, owner, side_id, &body, now)?;
    }
    tx.commit().map_err(sql)
}

#[tauri::command]
pub async fn restore_side_draft_revision(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
    side_id: String,
    revision: i64,
    expected_revision: i64,
) -> Result<(), String> {
    let path = checked_path(&window, &library_id)?;
    crate::diagnostics::unbound(window, "restore_side_draft_revision", move || {
        restore_at(&path, &document_id, &side_id, revision, expected_revision)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::super::{create, mutate_at, update_side, SideAction};
    use super::*;
    use crate::storage::{apply_migrations, create_document_at, get_document, list_revisions_at};

    #[test]
    fn baseline_survives_migration_reopen_conflicting_restore_and_rename() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path();
        let owner = create_document_at(path, "左边").unwrap().id;
        let mut db = open_database(path).unwrap();
        db.execute_batch(
            "DROP VIEW recoverable_revision_bodies; DROP TABLE side_draft_revisions;
            DROP INDEX side_draft_archive;
            ALTER TABLE side_drafts DROP COLUMN archived_at;
            ALTER TABLE side_drafts DROP COLUMN discard_if_untouched;
            DELETE FROM schema_migrations WHERE version>=36",
        )
        .unwrap();
        let tx = db.transaction().unwrap();
        let id = create(&tx, &owner, Some("旧版"), "零稿", 1).unwrap();
        let other = create(&tx, &owner, Some("另一稿"), "参考", 1).unwrap();
        tx.commit().unwrap();
        apply_migrations(&mut db).unwrap();
        let tx = db.transaction().unwrap();
        update_side(&tx, &owner, &id, 1, "第二稿", 2).unwrap();
        tx.commit().unwrap();
        drop(db);
        mutate_at(
            path,
            &owner,
            SideAction::Rename {
                side_id: id.clone(),
                name: "新稿名".into(),
                expected_revision: 2,
            },
        )
        .unwrap();
        assert!(restore_at(path, &owner, &id, 1, 2).is_err());
        let db = open_database(path).unwrap();
        let preview = read(&db, &owner, &id, Some(1)).unwrap();
        assert_eq!(preview.selected_body.as_deref(), Some("零稿"));
        assert_eq!(
            (preview.current.revision, preview.current.name.as_str()),
            (3, "新稿名")
        );
        assert_eq!(preview.items.len(), 2);
        restore_at(path, &owner, &id, 1, 3).unwrap();
        let restored = read(&db, &owner, &id, Some(3)).unwrap();
        assert_eq!(
            (
                restored.current.name.as_str(),
                restored.current.body.as_str()
            ),
            ("旧版", "零稿")
        );
        assert_eq!(restored.selected_body.as_deref(), Some("第二稿"));
        assert_eq!(get_side(&db, &owner, &other).unwrap().revision, 1);
        assert_eq!(get_document(&db, &owner).unwrap().body, "左边");
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&owner])
            .unwrap();
        assert!(read(&db, &owner, &id, Some(3)).is_err());
        assert!(restore_at(path, &owner, &id, 3, 4).is_err());
    }

    #[test]
    fn transfer_returns_history_and_preserves_an_attachment_referenced_only_in_a_snapshot() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("vault");
        let owner = create_document_at(&path, "正文草案").unwrap();
        let transfer = mutate_at(
            &path,
            &owner.id,
            SideAction::Transfer {
                expected_body: owner.body,
            },
        )
        .unwrap();
        let id = transfer.affected_id.unwrap();
        let file = root.path().join("材料.txt");
        std::fs::write(&file, "侧稿历史附件").unwrap();
        let attachment = crate::file_snapshot::import_at(&path, &file).unwrap();
        let url = format!("[材料](thoughtrail-file://{})", attachment.id);
        let mut db = open_database(&path).unwrap();
        let tx = db.transaction().unwrap();
        update_side(&tx, &owner.id, &id, 1, &url, 1).unwrap();
        update_side(
            &tx,
            &owner.id,
            &id,
            2,
            "最后一版",
            PERIODIC_REVISION_INTERVAL_MS + 2,
        )
        .unwrap();
        tx.commit().unwrap();
        crate::resource_maintenance::end_test_session(&path);
        let shared_owner = create_document_at(&path, &url).unwrap().id;
        crate::storage::trash_document_at(&path, &shared_owner).unwrap();
        crate::storage::permanently_delete_trashed_document_at(&path, &shared_owner).unwrap();
        assert!(crate::file_snapshot::verify_at(&path, &attachment)
            .unwrap()
            .exists());
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&owner.id])
            .unwrap();
        assert!(
            !crate::resource_maintenance::public_resource(&db, "file", &attachment.id).unwrap()
        );
        db.execute(
            "DELETE FROM private_documents WHERE document_id=?1",
            [&owner.id],
        )
        .unwrap();
        let version = get_document(&db, &owner.id).unwrap().updated_at;
        mutate_at(
            &path,
            &owner.id,
            SideAction::RestoreKeepingMain {
                side_id: id.clone(),
                token: transfer.transfer_token.unwrap(),
                expected_body: "".into(),
                expected_main_version: version,
                expected_revision: 3,
            },
        )
        .unwrap();
        assert!(get_side(&db, &owner.id, &id).is_err());
        assert!(list_revisions_at(&path, &owner.id)
            .unwrap()
            .iter()
            .any(|rev| rev.body == url && rev.reason.contains("侧稿")));
        assert!(crate::file_snapshot::verify_at(&path, &attachment)
            .unwrap()
            .exists());
        assert_eq!(get_document(&db, &owner.id).unwrap().body, "最后一版");
        assert!(restore_at(&path, &owner.id, &id, 2, 3).is_err());
    }
}
