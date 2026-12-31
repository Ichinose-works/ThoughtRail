use super::sql;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::Serialize;

pub(crate) const MIGRATION: &str = "
ALTER TABLE side_drafts ADD COLUMN archived_at INTEGER;
ALTER TABLE side_drafts ADD COLUMN discard_if_untouched INTEGER NOT NULL DEFAULT 0;
CREATE INDEX side_draft_archive ON side_drafts(document_id, archived_at DESC, ordinal)
    WHERE archived_at IS NOT NULL;";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ArchivedDraft {
    id: String,
    name: String,
    revision: i64,
    archived_at: i64,
}

pub(super) fn list(db: &Connection, owner: &str) -> Result<Vec<ArchivedDraft>, String> {
    let mut query = db
        .prepare(
            "SELECT id,name,revision,archived_at FROM side_drafts WHERE document_id=?1
         AND archived_at IS NOT NULL ORDER BY archived_at DESC,ordinal",
        )
        .map_err(sql)?;
    let rows = query
        .query_map([owner], |row| {
            Ok(ArchivedDraft {
                id: row.get(0)?,
                name: row.get(1)?,
                revision: row.get(2)?,
                archived_at: row.get(3)?,
            })
        })
        .map_err(sql)?;
    rows.collect::<Result<_, _>>().map_err(sql)
}

pub(super) fn close(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    revision: i64,
    now: i64,
) -> Result<(), String> {
    let untouched: bool = tx
        .query_row(
            "SELECT discard_if_untouched=1 AND revision=1 AND body='' FROM side_drafts
         WHERE document_id=?1 AND id=?2 AND revision=?3 AND archived_at IS NULL",
            params![owner, id, revision],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql)?
        .ok_or("侧稿已变化，请重新核对后再关闭")?;
    if untouched {
        return delete(tx, owner, id, now);
    }
    tx.execute("UPDATE side_drafts SET archived_at=?1,revision=revision+1,discard_if_untouched=0 WHERE id=?2",
        params![now,id]).map_err(sql)?;
    tx.execute("UPDATE side_draft_preferences SET collection_id=NULL WHERE document_id=?1 AND collection_id=?2",
        params![owner,id]).map_err(sql)?;
    end_jobs(tx, owner, id, now, "目标侧稿已归档，任务已跳过。")
}

pub(super) fn reopen(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    revision: i64,
) -> Result<(), String> {
    let changed = tx
        .execute(
            "UPDATE side_drafts SET archived_at=NULL,revision=revision+1
         WHERE document_id=?1 AND id=?2 AND revision=?3 AND archived_at IS NOT NULL",
            params![owner, id, revision],
        )
        .map_err(sql)?;
    if changed != 1 {
        return Err("归档侧稿已变化，请重新打开归档菜单".into());
    }
    Ok(())
}

pub(super) fn check_revision(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    revision: i64,
) -> Result<(), String> {
    let current: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM side_drafts WHERE document_id=?1 AND id=?2 AND revision=?3)",
            params![owner, id, revision],
            |row| row.get(0),
        )
        .map_err(sql)?;
    if !current {
        return Err("侧稿已变化，请重新核对后再删除".into());
    }
    Ok(())
}

pub(super) fn delete(tx: &Transaction<'_>, owner: &str, id: &str, now: i64) -> Result<(), String> {
    tx.execute(
        "DELETE FROM side_drafts WHERE document_id=?1 AND id=?2",
        params![owner, id],
    )
    .map_err(sql)?;
    end_jobs(tx, owner, id, now, "目标侧稿已删除，任务已跳过。")
}

fn end_jobs(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    now: i64,
    reason: &str,
) -> Result<(), String> {
    tx.execute(
        "UPDATE ai_jobs SET status='skipped',error=?1,finished_at=?2 WHERE document_id=?3
         AND json_extract(options_json,'$.sideDraft.id')=?4 AND status IN ('queued','running','awaiting_review')",
        params![reason,now,owner,id],
    ).map_err(sql)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::{
        append_annotation, get_side, list, mutate_at, update_side, ExcerptRange, SideAction,
        SideReceipt,
    };
    use super::*;
    use crate::storage::{apply_migrations, create_document_at, get_document, open_database};
    use std::path::Path;

    fn new_blank(path: &Path, owner: &str) -> String {
        mutate_at(
            path,
            owner,
            SideAction::Create {
                name: None,
                body: None,
            },
        )
        .unwrap()
        .affected_id
        .unwrap()
    }

    fn close_draft(
        path: &Path,
        owner: &str,
        id: &str,
        revision: i64,
    ) -> Result<SideReceipt, String> {
        mutate_at(
            path,
            owner,
            SideAction::Close {
                side_id: id.into(),
                expected_revision: revision,
            },
        )
    }

    #[test]
    fn only_a_proven_untouched_new_blank_is_discarded() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let owner = create_document_at(path, "正文").unwrap().id;
        let mut db = open_database(path).unwrap();
        db.execute_batch(
            "DROP INDEX side_draft_archive;
            ALTER TABLE side_drafts DROP COLUMN archived_at;
            ALTER TABLE side_drafts DROP COLUMN discard_if_untouched;
            DELETE FROM schema_migrations WHERE version>=37;",
        )
        .unwrap();
        db.execute(
            "INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
                    VALUES('legacy',?1,'草稿 1','',1,1,1)",
            [&owner],
        )
        .unwrap();
        apply_migrations(&mut db).unwrap();
        assert_eq!(
            close_draft(path, &owner, "legacy", 1)
                .unwrap()
                .state
                .archived[0]
                .id,
            "legacy"
        );

        let blank = new_blank(path, &owner);
        let state = close_draft(path, &owner, &blank, 1).unwrap().state;
        assert!(state.drafts.is_empty());
        assert_eq!(state.archived.len(), 1);

        let undone = new_blank(path, &owner);
        let tx = db.transaction().unwrap();
        // Same-body save after typing then undoing before debounce.
        update_side(&tx, &owner, &undone, 1, "", 1).unwrap();
        tx.commit().unwrap();
        assert!(close_draft(path, &owner, &undone, 1)
            .unwrap()
            .state
            .archived
            .iter()
            .any(|d| d.id == undone));

        let cleared = new_blank(path, &owner);
        let tx = db.transaction().unwrap();
        update_side(&tx, &owner, &cleared, 1, "写过的内容", 2).unwrap();
        update_side(&tx, &owner, &cleared, 2, "", 3).unwrap();
        tx.commit().unwrap();
        assert!(close_draft(path, &owner, &cleared, 3)
            .unwrap()
            .state
            .archived
            .iter()
            .any(|d| d.id == cleared));

        let renamed = new_blank(path, &owner);
        mutate_at(
            path,
            &owner,
            SideAction::Rename {
                side_id: renamed.clone(),
                name: "稿名".into(),
                expected_revision: 1,
            },
        )
        .unwrap();
        assert!(close_draft(path, &owner, &renamed, 2)
            .unwrap()
            .state
            .archived
            .iter()
            .any(|d| d.id == renamed));
    }

    #[test]
    fn archive_retains_history_and_anchors_and_delete_checks_owner_and_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let owner = create_document_at(path, "正文").unwrap().id;
        let other = create_document_at(path, "另一篇").unwrap().id;
        let mut db = open_database(path).unwrap();
        let id = new_blank(path, &owner);
        let tx = db.transaction().unwrap();
        update_side(&tx, &owner, &id, 1, "第一行", 1).unwrap();
        update_side(
            &tx,
            &owner,
            &id,
            2,
            "第一行，第二句",
            crate::storage::PERIODIC_REVISION_INTERVAL_MS + 2,
        )
        .unwrap();
        tx.execute(
            "INSERT INTO paragraph_refs(id,document_id,side_id,excerpt,start_byte,end_byte)
                    VALUES('anchor',?1,?2,'第一行',0,9)",
            params![owner, id],
        )
        .unwrap();
        tx.commit().unwrap();
        assert!(close_draft(path, &other, &id, 3).is_err());
        assert!(close_draft(path, &owner, &id, 2).is_err());
        let archived = close_draft(path, &owner, &id, 3).unwrap().state;
        assert!(archived.drafts.is_empty());
        assert_eq!(archived.archived[0].revision, 4);
        let delete = |revision| SideAction::Delete {
            side_id: id.clone(),
            expected_revision: revision,
        };
        assert!(mutate_at(path, &owner, delete(3)).is_err());
        let tx = db.transaction().unwrap();
        assert!(update_side(&tx, &owner, &id, 3, "迟到的输入", 10).is_err());
        tx.commit().unwrap();
        assert!(list(&db, &other).unwrap().archived.is_empty());
        let reopen = mutate_at(
            path,
            &owner,
            SideAction::Reopen {
                side_id: id.clone(),
                expected_revision: 4,
            },
        )
        .unwrap();
        assert_eq!(reopen.affected_id, Some(id.clone()));
        let side = &reopen.state.drafts[0];
        assert_eq!(
            (side.id.as_str(), side.revision, side.body.as_str()),
            (id.as_str(), 5, "第一行，第二句")
        );
        let snapshots = || {
            db.query_row(
                "SELECT count(*) FROM side_draft_revisions WHERE side_id=?1",
                [&id],
                |r| r.get::<_, i64>(0),
            )
            .unwrap()
        };
        let anchor = || {
            db.query_row(
                "SELECT excerpt,start_byte FROM paragraph_refs WHERE id='anchor'",
                [],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(snapshots(), 2);
        assert_eq!(anchor(), ("第一行".into(), Some(0)));
        let persisted = close_draft(path, &owner, &id, 5).unwrap().state;
        assert_eq!(persisted.archived[0].revision, 6);
        assert!(mutate_at(path, &other, delete(6)).is_err());
        mutate_at(path, &owner, delete(6)).unwrap();
        assert_eq!(snapshots(), 0);
        assert_eq!(anchor(), ("第一行".into(), None));
        assert_eq!(get_document(&db, &owner).unwrap().body, "正文");
    }

    #[test]
    fn a_same_body_save_cannot_adopt_a_revision_changed_by_rename_or_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let owner = create_document_at(path, "正文").unwrap().id;
        let id = new_blank(path, &owner);
        let mut db = open_database(path).unwrap();
        mutate_at(
            path,
            &owner,
            SideAction::Rename {
                side_id: id.clone(),
                name: "新稿名".into(),
                expected_revision: 1,
            },
        )
        .unwrap();
        let tx = db.transaction().unwrap();
        assert!(update_side(&tx, &owner, &id, 1, "", 1).is_err());
        assert_eq!(update_side(&tx, &owner, &id, 2, "", 1).unwrap().revision, 2);
        tx.commit().unwrap();
        close_draft(path, &owner, &id, 2).unwrap();
        mutate_at(
            path,
            &owner,
            SideAction::Reopen {
                side_id: id.clone(),
                expected_revision: 3,
            },
        )
        .unwrap();
        let tx = db.transaction().unwrap();
        assert!(update_side(&tx, &owner, &id, 2, "", 2).is_err());
        tx.commit().unwrap();
        assert!(mutate_at(
            path,
            &owner,
            SideAction::Delete {
                side_id: id.clone(),
                expected_revision: 2
            }
        )
        .is_err());
        let reopened = get_side(&db, &owner, &id).unwrap();
        assert_eq!((reopened.revision, reopened.name.as_str()), (4, "新稿名"));
    }

    #[test]
    fn archived_excerpt_and_note_targets_are_not_changed_by_new_captures() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let owner = create_document_at(path, "正文段落").unwrap().id;
        let mut db = open_database(path).unwrap();
        let excerpt = |side_id, expected_side_revision, move_text| SideAction::Excerpt {
            side_id,
            expected_side_revision,
            expected_body: "正文段落".into(),
            ranges: vec![ExcerptRange { from: 0, to: 2 }],
            move_text,
            ids: Vec::new(),
        };
        let first = mutate_at(path, &owner, excerpt(None, None, false)).unwrap();
        let side = &first.state.drafts[0];
        let closed = close_draft(path, &owner, &side.id, side.revision).unwrap();
        assert_eq!(closed.state.last_used_id, None);
        assert!(mutate_at(
            path,
            &owner,
            excerpt(Some(side.id.clone()), Some(side.revision), true)
        )
        .is_err());
        assert_eq!(get_document(&db, &owner).unwrap().body, "正文段落");
        let next = mutate_at(path, &owner, excerpt(None, None, false)).unwrap();
        assert_ne!(first.affected_id, next.affected_id);
        assert_eq!(next.state.drafts[0].body, "正文");

        let tx = db.transaction().unwrap();
        let (note, _) = append_annotation(&tx, &owner, "第一条", 1).unwrap();
        tx.commit().unwrap();
        close_draft(path, &owner, &note, 2).unwrap();
        let tx = db.transaction().unwrap();
        let (new_note, _) = append_annotation(&tx, &owner, "第二条", 2).unwrap();
        assert_ne!(new_note, note);
        tx.commit().unwrap();
        mutate_at(
            path,
            &owner,
            SideAction::Reopen {
                side_id: note.clone(),
                expected_revision: 3,
            },
        )
        .unwrap();
        assert_eq!(get_side(&db, &owner, &note).unwrap().body, "第一条\n");
        let tx = db.transaction().unwrap();
        assert_eq!(
            append_annotation(&tx, &owner, "第三条", 3).unwrap().0,
            new_note
        );
        tx.commit().unwrap();
    }

    #[test]
    fn archiving_releases_only_the_closed_drafts_active_ai_jobs() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path();
        let owner = create_document_at(path, "正文").unwrap().id;
        let side = mutate_at(
            path,
            &owner,
            SideAction::Create {
                name: Some("提纲".into()),
                body: Some("测试".into()),
            },
        )
        .unwrap()
        .affected_id
        .unwrap();
        let db = open_database(path).unwrap();
        for (job, target, status) in [
            ("queued", &side[..], "queued"),
            ("running", &side, "running"),
            ("pending", &side, "awaiting_review"),
            ("done", &side, "applied"),
            ("other", "other-side", "queued"),
        ] {
            db.execute(
                "INSERT INTO ai_job_batches(id,source,created_at) VALUES(?1,'manual',1)",
                [job],
            )
            .unwrap();
            db.execute("INSERT INTO ai_jobs(id,batch_id,document_id,document_rank,task_rank,kind,status,provider,model,options_json,created_at)
                VALUES(?1,?1,?2,0,0,'title',?3,'ollama','test',json_object('sideDraft',json_object('id',?4)),1)",
                params![job,owner,status,target]).unwrap();
        }
        close_draft(path, &owner, &side, 1).unwrap();
        let state = |job| {
            db.query_row("SELECT status FROM ai_jobs WHERE id=?1", [job], |row| {
                row.get::<_, String>(0)
            })
            .unwrap()
        };
        for job in ["queued", "running", "pending"] {
            assert_eq!(state(job), "skipped");
        }
        assert_eq!(state("done"), "applied");
        assert_eq!(state("other"), "queued");
    }
}
