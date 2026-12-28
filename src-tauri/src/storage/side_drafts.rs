use super::{content_hash, insert_revision, now_millis, open_database};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

pub(crate) mod archive;
pub(crate) mod history;

pub(crate) const MIGRATION: &str = "
CREATE TABLE side_drafts (
    id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    name TEXT NOT NULL, body TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
    ordinal INTEGER NOT NULL, annotation INTEGER NOT NULL DEFAULT 0,
    transfer_token TEXT, transfer_main_version INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    UNIQUE(document_id, ordinal)
);
CREATE UNIQUE INDEX side_drafts_annotation ON side_drafts(document_id) WHERE annotation=1;
CREATE TABLE side_draft_preferences (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    collection_id TEXT REFERENCES side_drafts(id) ON DELETE SET NULL,
    separators INTEGER NOT NULL DEFAULT 1
);
CREATE TRIGGER protect_side_draft_owner AFTER INSERT ON side_drafts BEGIN
    UPDATE documents SET cleanup_protected=1,blank_draft_recyclable=0,draft_visible=1 WHERE id=NEW.document_id;
END;";

fn sql(error: rusqlite::Error) -> String {
    format!("无法读写侧稿：{error}")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideDraft {
    id: String,
    name: String,
    body: String,
    revision: i64,
    created_at: i64,
    updated_at: i64,
}

fn read_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<SideDraft> {
    Ok(SideDraft {
        id: row.get(0)?,
        name: row.get(1)?,
        body: row.get(2)?,
        revision: row.get(3)?,
        created_at: row.get(4)?,
        updated_at: row.get(5)?,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideDrafts {
    drafts: Vec<SideDraft>,
    archived: Vec<archive::ArchivedDraft>,
    last_used_id: Option<String>,
    separators: bool,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SideAction {
    Create {
        name: Option<String>,
        body: Option<String>,
    },
    Close {
        side_id: String,
        expected_revision: i64,
    },
    Reopen {
        side_id: String,
        expected_revision: i64,
    },
    Delete {
        side_id: String,
        expected_revision: i64,
    },
    Rename {
        side_id: String,
        name: String,
        expected_revision: i64,
    },
    Separators {
        enabled: bool,
    },
    Transfer {
        expected_body: String,
    },
    UndoTransfer {
        side_id: String,
        token: String,
        expected_revision: i64,
    },
    PreviewRestore {
        side_id: String,
        token: String,
    },
    RestoreKeepingMain {
        side_id: String,
        token: String,
        expected_revision: i64,
        expected_body: String,
        expected_main_version: i64,
    },
    Excerpt {
        side_id: Option<String>,
        expected_side_revision: Option<i64>,
        expected_body: String,
        /// Selected passages as UTF-16 offsets of the main body.
        ranges: Vec<ExcerptRange>,
        move_text: bool,
    },
    /// Undoing a cut takes its text back out of the side draft, but only while the draft is
    /// exactly as the cut left it.
    WithdrawExcerpt {
        side_id: String,
        expected_revision: i64,
        separator: String,
        text: String,
    },
    /// Redoing a withdrawn cut appends its text again. The redo has already removed it from the
    /// main body, so this never refuses a draft that changed in between.
    RestoreExcerpt {
        side_id: String,
        text: String,
    },
}

#[derive(Debug, Clone, Copy, Deserialize)]
pub struct ExcerptRange {
    from: usize,
    to: usize,
}

/// Most passages one excerpt may carry; CodeMirror selections stay far below this.
const MAX_EXCERPT_RANGES: usize = 1000;

/// Byte ranges of the selected passages in document order. Passages must not overlap.
fn excerpt_byte_ranges(body: &str, ranges: &[ExcerptRange]) -> Result<Vec<(usize, usize)>, String> {
    if ranges.len() > MAX_EXCERPT_RANGES {
        return Err("选段过多，请分几次放入侧稿".into());
    }
    let mut bytes = ranges
        .iter()
        .map(|range| Ok((byte_at(body, range.from)?, byte_at(body, range.to)?)))
        .collect::<Result<Vec<_>, String>>()?;
    bytes.retain(|(start, end)| start < end);
    bytes.sort_unstable();
    if bytes.is_empty() {
        return Err("请先选中要放入侧稿的文字".into());
    }
    if bytes.windows(2).any(|pair| pair[0].1 > pair[1].0) {
        return Err("选段相互重叠，请重新选择".into());
    }
    Ok(bytes)
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SideReceipt {
    state: SideDrafts,
    affected_id: Option<String>,
    transfer_token: Option<String>,
    main: Option<super::StoredDocument>,
    /// What an excerpt added to the end of its side draft, for undo and redo.
    appended: Option<Appended>,
}

#[derive(Debug, Serialize)]
pub struct Appended {
    separator: String,
    text: String,
}

fn separator_after(body: &str, separators: bool) -> &'static str {
    if body.is_empty() {
        ""
    } else if separators {
        "\n\n---\n\n"
    } else {
        "\n"
    }
}

fn check_owner(db: &Connection, owner: &str) -> Result<(), String> {
    crate::privacy::require_public(db, owner)?;
    let active: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE id=?1 AND status!='trashed')",
            [owner],
            |r| r.get(0),
        )
        .map_err(sql)?;
    if !active {
        return Err("主篇已移入回收站或不存在".into());
    }
    Ok(())
}

fn get_side(db: &Connection, owner: &str, id: &str) -> Result<SideDraft, String> {
    db.query_row(
        "SELECT id,name,body,revision,created_at,updated_at FROM side_drafts WHERE document_id=?1 AND id=?2 AND archived_at IS NULL",
        params![owner, id],
        read_row,
    )
    .optional()
    .map_err(sql)?
    .ok_or_else(|| "本篇中找不到打开的指定侧稿，它可能已归档或删除".into())
}

fn preferences(db: &Connection, owner: &str) -> Result<(Option<String>, bool), String> {
    Ok(db
        .query_row(
            "SELECT collection_id,separators FROM side_draft_preferences WHERE document_id=?1",
            [owner],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .map_err(sql)?
        .unwrap_or((None, true)))
}

fn list(db: &Connection, owner: &str) -> Result<SideDrafts, String> {
    check_owner(db, owner)?;
    let mut stmt = db
        .prepare(
            "SELECT id,name,body,revision,created_at,updated_at FROM side_drafts WHERE document_id=?1 AND archived_at IS NULL ORDER BY ordinal",
        )
        .map_err(sql)?;
    let drafts = stmt
        .query_map([owner], read_row)
        .map_err(sql)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(sql)?;
    let (last_used_id, separators) = preferences(db, owner)?;
    Ok(SideDrafts {
        drafts,
        archived: archive::list(db, owner)?,
        last_used_id,
        separators,
    })
}

fn checked_name(name: &str) -> Result<&str, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 160 {
        return Err("侧稿名称请填写 1 至 160 个字符".into());
    }
    Ok(trimmed)
}

fn create(
    tx: &Transaction<'_>,
    owner: &str,
    name: Option<&str>,
    body: &str,
    now: i64,
) -> Result<String, String> {
    let ordinal: i64 = tx
        .query_row(
            "SELECT COALESCE(MAX(ordinal),0)+1 FROM side_drafts WHERE document_id=?1",
            [owner],
            |r| r.get(0),
        )
        .map_err(sql)?;
    let automatic = format!("草稿 {ordinal}");
    let id = Uuid::now_v7().to_string();
    tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?6)",
        params![id,owner,checked_name(name.unwrap_or(&automatic))?,body,ordinal,now]).map_err(sql)?;
    Ok(id)
}

fn remember_side(tx: &Transaction<'_>, owner: &str, id: &str) -> Result<(), String> {
    tx.execute(
        "INSERT INTO side_draft_preferences(document_id,collection_id) VALUES(?1,?2)
        ON CONFLICT(document_id) DO UPDATE SET collection_id=excluded.collection_id",
        params![owner, id],
    )
    .map_err(sql)?;
    Ok(())
}

fn update_side(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    revision: i64,
    body: &str,
    now: i64,
) -> Result<SideDraft, String> {
    let side = get_side(tx, owner, id)?;
    if side.revision != revision {
        return Err("侧稿已在其他窗口修改，当前输入仍保留，可以另存为新侧稿".into());
    }
    if side.body == body {
        // A user can type and undo before the first debounced save.
        tx.execute(
            "UPDATE side_drafts SET discard_if_untouched=0 WHERE id=?1 AND discard_if_untouched=1",
            [id],
        )
        .map_err(sql)?;
        return Ok(side);
    }
    history::maybe_periodic(tx, id, now)?;
    tx.execute("UPDATE side_drafts SET body=?1,discard_if_untouched=0,revision=revision+1,updated_at=?2 WHERE document_id=?3 AND id=?4",
        params![body,now,owner,id]).map_err(sql)?;
    crate::paragraph_refs::sync_source(tx, id, body)?;
    get_side(tx, owner, id)
}

pub(crate) fn append_annotation(
    tx: &Transaction<'_>,
    owner: &str,
    marker: &str,
    now: i64,
) -> Result<(String, String), String> {
    check_owner(tx, owner)?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM side_drafts WHERE document_id=?1 AND annotation=1 AND archived_at IS NULL",
            [owner],
            |r| r.get(0),
        )
        .optional()
        .map_err(sql)?;
    let id = if let Some(id) = existing {
        id
    } else {
        // Keep the archived notebook intact. Future notes go to the new notebook.
        tx.execute(
            "UPDATE side_drafts SET annotation=0 WHERE document_id=?1 AND annotation=1",
            [owner],
        )
        .map_err(sql)?;
        let id = create(tx, owner, Some("段落备注"), "", now)?;
        tx.execute("UPDATE side_drafts SET annotation=1 WHERE id=?1", [&id])
            .map_err(sql)?;
        id
    };
    let side = get_side(tx, owner, &id)?;
    let separator = if side.body.is_empty() { "" } else { "\n\n" };
    let body = format!("{}{separator}{marker}\n", side.body);
    update_side(tx, owner, &id, side.revision, &body, now)?;
    Ok((id, body))
}

fn check_main(tx: &Transaction<'_>, owner: &str, expected: &str) -> Result<String, String> {
    let stored: String = tx
        .query_row("SELECT body FROM documents WHERE id=?1", [owner], |r| {
            r.get(0)
        })
        .map_err(sql)?;
    if stored != expected
        && (!stored.contains('\r') || stored.replace("\r\n", "\n").replace('\r', "\n") != expected)
    {
        return Err("正文已变化，请核对当前内容后重试".into());
    }
    Ok(stored)
}

fn write_main(tx: &Transaction<'_>, owner: &str, body: &str, now: i64) -> Result<(), String> {
    insert_revision(tx, owner, "before_side_draft", now)?;
    tx.execute("UPDATE documents SET body=?1,content_hash=?2,updated_at=MAX(updated_at+1,?3),draft_visible=1 WHERE id=?4",
        params![body,content_hash(body),now,owner]).map_err(sql)?;
    crate::asset::sync_document_asset_links(tx, owner, body)
}

fn transferred_side(
    tx: &Transaction<'_>,
    owner: &str,
    id: &str,
    token: &str,
) -> Result<SideDraft, String> {
    let side = get_side(tx, owner, id)?;
    let matches: bool = tx
        .query_row(
            "SELECT transfer_token IS ?1 FROM side_drafts WHERE id=?2",
            params![token, id],
            |r| r.get(0),
        )
        .map_err(sql)?;
    if !matches {
        return Err("找不到这次整稿转移，可能已在另一扇窗口恢复".into());
    }
    Ok(side)
}

fn restore_side(
    tx: &Transaction<'_>,
    owner: &str,
    side: &SideDraft,
    now: i64,
) -> Result<(), String> {
    history::move_to_main(tx, owner, &side.id)?;
    write_main(tx, owner, &side.body, now)?;
    crate::paragraph_refs::relocate_body(tx, owner, Some(&side.id), None)?;
    tx.execute(
        "DELETE FROM side_drafts WHERE document_id=?1 AND id=?2",
        params![owner, side.id],
    )
    .map_err(sql)?;
    Ok(())
}

// CodeMirror indexes UTF-16 code units. Splitting either half of a surrogate is invalid.
fn byte_at(body: &str, index: usize) -> Result<usize, String> {
    let mut units = 0;
    let mut chars = body.char_indices().peekable();
    while let Some((byte, ch)) = chars.next() {
        if units == index {
            return Ok(byte);
        }
        if ch == '\r' && chars.peek().is_some_and(|(_, next)| *next == '\n') {
            chars.next();
        }
        units += ch.len_utf16();
        if units > index {
            break;
        }
    }
    if units == index {
        Ok(body.len())
    } else {
        Err("选区超出正文或截断了字符".into())
    }
}

fn mutate_at(path: &Path, owner: &str, action: SideAction) -> Result<SideReceipt, String> {
    let mut db = open_database(path)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(sql)?;
    check_owner(&tx, owner)?;
    let now = now_millis()?;
    let mut owner_changed = matches!(&action, SideAction::Create { .. });
    let mut transfer_token = None;
    let mut appended = None;
    let affected_id = match action {
        SideAction::Create { name, body } => {
            let id = create(
                &tx,
                owner,
                name.as_deref(),
                body.as_deref().unwrap_or(""),
                now,
            )?;
            if name.is_none() && body.is_none() {
                tx.execute(
                    "UPDATE side_drafts SET discard_if_untouched=1 WHERE id=?1",
                    [&id],
                )
                .map_err(sql)?;
            }
            Some(id)
        }
        SideAction::Close {
            side_id,
            expected_revision,
        } => {
            archive::close(&tx, owner, &side_id, expected_revision, now)?;
            None
        }
        SideAction::Reopen {
            side_id,
            expected_revision,
        } => {
            archive::reopen(&tx, owner, &side_id, expected_revision)?;
            Some(side_id)
        }
        SideAction::Delete {
            side_id,
            expected_revision,
        } => {
            archive::delete(&tx, owner, &side_id, expected_revision, now)?;
            None
        }
        SideAction::Rename {
            side_id,
            name,
            expected_revision,
        } => {
            history::checkpoint(&tx, &side_id, now, "rename")?;
            let changed = tx.execute("UPDATE side_drafts SET name=?1,updated_at=?2,revision=revision+1,discard_if_untouched=0 WHERE document_id=?3 AND id=?4 AND revision=?5 AND archived_at IS NULL",
                params![checked_name(&name)?,now,owner,side_id,expected_revision]).map_err(sql)?;
            if changed != 1 {
                return Err("侧稿已变化，请重新确认名称".into());
            }
            Some(side_id)
        }
        SideAction::Separators { enabled } => {
            tx.execute(
                "INSERT INTO side_draft_preferences(document_id,separators) VALUES(?1,?2)
                ON CONFLICT(document_id) DO UPDATE SET separators=excluded.separators",
                params![owner, enabled],
            )
            .map_err(sql)?;
            None
        }
        SideAction::Transfer { expected_body } => {
            if expected_body.is_empty() {
                return Err("正文目前为空".into());
            }
            let stored = check_main(&tx, owner, &expected_body)?;
            let id = create(&tx, owner, None, &stored, now)?;
            let token = Uuid::now_v7().to_string();
            crate::paragraph_refs::relocate_body(&tx, owner, None, Some(&id))?;
            write_main(&tx, owner, "", now)?;
            tx.execute("UPDATE side_drafts SET transfer_token=?1,transfer_main_version=(SELECT updated_at FROM documents WHERE id=?3) WHERE id=?2",
                params![token,id,owner]).map_err(sql)?;
            owner_changed = true;
            transfer_token = Some(token);
            Some(id)
        }
        SideAction::UndoTransfer {
            side_id,
            token,
            expected_revision,
        } => {
            let side = transferred_side(&tx, owner, &side_id, &token)?;
            let matches: bool = tx.query_row("SELECT s.transfer_token IS ?1 AND s.revision=?2 AND s.transfer_main_version=d.updated_at
                FROM side_drafts s JOIN documents d ON s.document_id=d.id WHERE s.id=?3",
                params![token,expected_revision,side_id], |r| r.get(0)).map_err(sql)?;
            if expected_revision != 1 || !matches || check_main(&tx, owner, "").is_err() {
                return Err("SIDE_RESTORE_CHANGED".into());
            }
            restore_side(&tx, owner, &side, now)?;
            owner_changed = true;
            Some(side_id)
        }
        SideAction::PreviewRestore { side_id, token } => {
            transferred_side(&tx, owner, &side_id, &token)?;
            owner_changed = true;
            Some(side_id)
        }
        SideAction::RestoreKeepingMain {
            side_id,
            token,
            expected_revision,
            expected_body,
            expected_main_version,
        } => {
            let side = transferred_side(&tx, owner, &side_id, &token)?;
            let main = super::get_document(&tx, owner)?;
            if side.revision != expected_revision
                || main.updated_at != expected_main_version
                || main.body != expected_body
            {
                return Err("SIDE_RESTORE_CHANGED".into());
            }
            let id = create(&tx, owner, None, &main.body, now)?;
            tx.execute(
                "UPDATE side_drafts SET name='恢复前正文 ' || ordinal WHERE id=?1",
                [&id],
            )
            .map_err(sql)?;
            crate::paragraph_refs::relocate_body(&tx, owner, None, Some(&id))?;
            restore_side(&tx, owner, &side, now)?;
            owner_changed = true;
            Some(id)
        }
        SideAction::Excerpt {
            side_id,
            expected_side_revision,
            expected_body,
            ranges,
            move_text,
        } => {
            let stored = check_main(&tx, owner, &expected_body)?;
            let passages = excerpt_byte_ranges(&stored, &ranges)?;
            let (previous, separators) = preferences(&tx, owner)?;
            let id = if let Some(id) = side_id.or(previous) {
                id
            } else {
                match tx.query_row("SELECT id FROM side_drafts WHERE document_id=?1 AND archived_at IS NULL ORDER BY ordinal LIMIT 1",
                    [owner], |row| row.get(0)).optional().map_err(sql)? {
                    Some(id) => id,
                    None => {
                        owner_changed = true;
                        create(&tx, owner, None, "", now)?
                    }
                }
            };
            let side = get_side(&tx, owner, &id)?;
            if move_text && expected_side_revision.is_some_and(|revision| revision != side.revision)
            {
                return Err("目标侧稿已变化，请重新打开核对后再移入".into());
            }
            remember_side(&tx, owner, &id)?;
            let separator = separator_after(&side.body, separators);
            // Several passages join like a multi-range copy: one per line, in document order.
            let text = passages
                .iter()
                .map(|&(start, end)| &stored[start..end])
                .collect::<Vec<_>>()
                .join("\n");
            let body = format!("{}{separator}{text}", side.body);
            history::checkpoint(&tx, &id, now, "excerpt")?;
            update_side(&tx, owner, &id, side.revision, &body, now)?;
            if move_text {
                let mut next = stored;
                for &(start, end) in passages.iter().rev() {
                    next.replace_range(start..end, "");
                }
                write_main(&tx, owner, &next, now)?;
                owner_changed = true;
            }
            appended = Some(Appended {
                separator: separator.into(),
                text,
            });
            Some(id)
        }
        SideAction::WithdrawExcerpt {
            side_id,
            expected_revision,
            separator,
            text,
        } => {
            // An archived or deleted target keeps whatever it held; the caller says so on redo.
            let open: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM side_drafts WHERE document_id=?1 AND id=?2 AND archived_at IS NULL)",
                    params![owner, side_id],
                    |row| row.get(0),
                )
                .map_err(sql)?;
            if !open {
                return Err("SIDE_EXCERPT_MISSING".into());
            }
            let side = get_side(&tx, owner, &side_id)?;
            let added = format!("{separator}{text}");
            let Some(body) = side.body.strip_suffix(&added) else {
                return Err("SIDE_EXCERPT_CHANGED".into());
            };
            if side.revision != expected_revision || text.is_empty() {
                return Err("SIDE_EXCERPT_CHANGED".into());
            }
            history::checkpoint(&tx, &side_id, now, "withdraw")?;
            update_side(&tx, owner, &side_id, side.revision, body, now)?;
            Some(side_id)
        }
        SideAction::RestoreExcerpt { side_id, text } => {
            if text.is_empty() {
                return Err("没有要放回侧稿的文字".into());
            }
            let side = get_side(&tx, owner, &side_id)?;
            let separator = separator_after(&side.body, preferences(&tx, owner)?.1);
            let body = format!("{}{separator}{text}", side.body);
            history::checkpoint(&tx, &side_id, now, "excerpt")?;
            update_side(&tx, owner, &side_id, side.revision, &body, now)?;
            appended = Some(Appended {
                separator: separator.into(),
                text,
            });
            Some(side_id)
        }
    };
    let state = list(&tx, owner)?;
    let main = owner_changed
        .then(|| super::get_document(&tx, owner))
        .transpose()?;
    tx.commit().map_err(sql)?;
    Ok(SideReceipt {
        state,
        affected_id,
        transfer_token,
        main,
        appended,
    })
}

fn checked_path(window: &WebviewWindow, library_id: &str) -> Result<PathBuf, String> {
    let binding = window
        .state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    if binding.library_id != library_id {
        return Err("当前窗口已经切换想法库".into());
    }
    Ok(PathBuf::from(binding.library_path))
}

#[tauri::command]
pub async fn list_side_drafts(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
) -> Result<SideDrafts, String> {
    let path = checked_path(&window, &library_id)?;
    crate::diagnostics::unbound(window, "list_side_drafts", move || {
        let mut db = open_database(&path)?;
        let tx = db.transaction().map_err(sql)?;
        list(&tx, &document_id)
    })
    .await
}

#[tauri::command]
pub async fn mutate_side_draft(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
    action: SideAction,
) -> Result<SideReceipt, String> {
    let path = checked_path(&window, &library_id)?;
    crate::diagnostics::unbound(window, "mutate_side_draft", move || {
        mutate_at(&path, &document_id, action)
    })
    .await
}

#[tauri::command]
pub async fn save_side_draft(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
    side_id: String,
    expected_revision: i64,
    body: String,
) -> Result<SideDraft, String> {
    let path = checked_path(&window, &library_id)?;
    crate::diagnostics::unbound(window, "save_side_draft", move || {
        let mut db = open_database(&path)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        check_owner(&tx, &document_id)?;
        let updated = update_side(
            &tx,
            &document_id,
            &side_id,
            expected_revision,
            &body,
            now_millis()?,
        )?;
        tx.commit().map_err(sql)?;
        Ok(updated)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{create_document_at, get_document};
    use tempfile::tempdir;

    #[test]
    fn atomic_move_and_checked_undo_keep_the_same_owner() {
        let root = tempdir().unwrap();
        let path = root.path();
        let body = "一稿\n![图](thoughtrail-asset://样本)\n\n---\n\n文末";
        let doc = create_document_at(path, body).unwrap();
        let other = create_document_at(path, "另一篇").unwrap();
        let db = open_database(path).unwrap();
        // An abort after creating the side row rolls back both halves.
        db.execute_batch(
            "CREATE TRIGGER simulated_failure BEFORE UPDATE OF body ON documents
            WHEN NEW.body='' BEGIN SELECT RAISE(ABORT,'模拟写入失败'); END",
        )
        .unwrap();
        let transfer = || SideAction::Transfer {
            expected_body: body.into(),
        };
        assert!(mutate_at(path, &doc.id, transfer()).is_err());
        assert_eq!(get_document(&db, &doc.id).unwrap().body, body);
        assert!(list(&db, &doc.id).unwrap().drafts.is_empty());
        db.execute_batch("DROP TRIGGER simulated_failure").unwrap();
        let receipt = mutate_at(path, &doc.id, transfer()).unwrap();
        assert_eq!(receipt.main.unwrap().body, "");
        let id = receipt.affected_id.unwrap();
        let token = receipt.transfer_token.unwrap();
        assert_eq!(get_side(&db, &doc.id, &id).unwrap().body, body);
        assert!(get_side(&db, &other.id, &id).is_err());
        assert!(list(&db, &other.id).unwrap().drafts.is_empty());
        assert!(mutate_at(path, &doc.id, transfer()).is_err());
        let undo = || SideAction::UndoTransfer {
            side_id: id.clone(),
            token: token.clone(),
            expected_revision: 1,
        };
        db.execute("UPDATE documents SET body='新正文' WHERE id=?1", [&doc.id])
            .unwrap();
        assert!(mutate_at(path, &doc.id, undo()).is_err());
        assert_eq!(get_side(&db, &doc.id, &id).unwrap().body, body);
        db.execute("UPDATE documents SET body='' WHERE id=?1", [&doc.id])
            .unwrap();
        assert_eq!(
            mutate_at(path, &doc.id, undo()).unwrap().main.unwrap().body,
            body
        );
        assert!(list(&db, &doc.id).unwrap().drafts.is_empty());
    }

    #[test]
    fn exact_utf16_excerpts_follow_owner_target_and_separator_preference() {
        let root = tempdir().unwrap();
        let path = root.path();
        let body = "甲🚆乙丙";
        let doc = create_document_at(path, body).unwrap();
        let select = |from, to, move_text| SideAction::Excerpt {
            side_id: None,
            expected_side_revision: None,
            expected_body: body.into(),
            ranges: vec![ExcerptRange { from, to }],
            move_text,
        };
        assert!(mutate_at(path, &doc.id, select(1, 2, false)).is_err());
        let copy = mutate_at(path, &doc.id, select(1, 3, false)).unwrap();
        assert_eq!(copy.state.drafts[0].body, "🚆");
        assert_eq!(copy.main.unwrap().body, body);
        let copy = mutate_at(path, &doc.id, select(3, 4, false)).unwrap();
        assert_eq!(copy.state.drafts[0].body, "🚆\n\n---\n\n乙");
        let target = mutate_at(
            path,
            &doc.id,
            SideAction::Create {
                name: Some("收集素材".into()),
                body: Some("开头".into()),
            },
        )
        .unwrap()
        .affected_id
        .unwrap();
        mutate_at(path, &doc.id, SideAction::Separators { enabled: false }).unwrap();
        let cut = |revision| SideAction::Excerpt {
            side_id: Some(target.clone()),
            expected_side_revision: Some(revision),
            expected_body: body.into(),
            ranges: vec![ExcerptRange { from: 1, to: 3 }],
            move_text: true,
        };
        let revision = get_side(&open_database(path).unwrap(), &doc.id, &target)
            .unwrap()
            .revision;
        assert!(mutate_at(path, &doc.id, cut(revision - 1)).is_err());
        let moved = mutate_at(path, &doc.id, cut(revision)).unwrap();
        assert_eq!(moved.main.unwrap().body, "甲乙丙");
        let db = open_database(path).unwrap();
        assert_eq!(get_side(&db, &doc.id, &target).unwrap().body, "开头\n🚆");
        assert!(mutate_at(path, &doc.id, select(0, 1, true)).is_err());
        assert_eq!(preferences(&db, &doc.id).unwrap(), (Some(target), false));
    }

    #[test]
    fn several_passages_excerpt_in_document_order_and_move_together() {
        let root = tempdir().unwrap();
        let path = root.path();
        let body = "一🚆二\n三四五\n六七";
        let doc = create_document_at(path, body).unwrap();
        let ranges = |pairs: &[(usize, usize)]| {
            pairs
                .iter()
                .map(|&(from, to)| ExcerptRange { from, to })
                .collect::<Vec<_>>()
        };
        let excerpt = |pairs: &[(usize, usize)], move_text| SideAction::Excerpt {
            side_id: None,
            expected_side_revision: None,
            expected_body: body.into(),
            ranges: ranges(pairs),
            move_text,
        };
        // Selected last-to-first, with an empty cursor range among them.
        let copied = mutate_at(
            path,
            &doc.id,
            excerpt(&[(9, 11), (4, 4), (1, 3), (5, 7)], false),
        )
        .unwrap();
        assert_eq!(copied.state.drafts[0].body, "🚆\n三四\n六七");
        assert_eq!(copied.main.unwrap().body, body);
        assert!(mutate_at(path, &doc.id, excerpt(&[(0, 5), (4, 6)], false))
            .unwrap_err()
            .contains("重叠"));
        assert!(mutate_at(path, &doc.id, excerpt(&[(2, 2), (6, 6)], false)).is_err());
        let moved = mutate_at(path, &doc.id, excerpt(&[(9, 11), (0, 1)], true)).unwrap();
        assert_eq!(moved.main.unwrap().body, "🚆二\n三四五\n");
        assert_eq!(
            moved.state.drafts[0].body,
            "🚆\n三四\n六七\n\n---\n\n一\n六七"
        );
    }

    #[test]
    fn undoing_a_cut_withdraws_its_text_only_from_an_unchanged_side_draft() {
        let root = tempdir().unwrap();
        let path = root.path();
        let body = "甲乙丙\n丁戊";
        let doc = create_document_at(path, body).unwrap();
        let existing = mutate_at(
            path,
            &doc.id,
            SideAction::Create {
                name: None,
                body: Some("旧摘录".into()),
            },
        )
        .unwrap()
        .affected_id
        .unwrap();
        let cut = mutate_at(
            path,
            &doc.id,
            SideAction::Excerpt {
                side_id: Some(existing.clone()),
                expected_side_revision: None,
                expected_body: body.into(),
                ranges: vec![ExcerptRange { from: 4, to: 6 }],
                move_text: true,
            },
        )
        .unwrap();
        let added = cut.appended.unwrap();
        assert_eq!(
            (added.separator.as_str(), added.text.as_str()),
            ("\n\n---\n\n", "丁戊")
        );
        let revision = cut.state.drafts[0].revision;
        let withdraw = |expected_revision| SideAction::WithdrawExcerpt {
            side_id: existing.clone(),
            expected_revision,
            separator: added.separator.clone(),
            text: added.text.clone(),
        };
        assert!(mutate_at(path, &doc.id, withdraw(revision - 1))
            .unwrap_err()
            .contains("SIDE_EXCERPT_CHANGED"));
        let undone = mutate_at(path, &doc.id, withdraw(revision)).unwrap();
        assert_eq!(undone.state.drafts[0].body, "旧摘录");
        assert!(
            undone.main.is_none(),
            "the editor's own undo restores the body"
        );
        // A second undo finds the text gone and leaves the draft alone.
        let after = undone.state.drafts[0].revision;
        assert!(mutate_at(path, &doc.id, withdraw(after)).is_err());
        // Redo puts it back even after the draft moved on, with the separator it needs now.
        let mut db = open_database(path).unwrap();
        let tx = db.transaction().unwrap();
        update_side(&tx, &doc.id, &existing, after, "", 20).unwrap();
        tx.commit().unwrap();
        let redone = mutate_at(
            path,
            &doc.id,
            SideAction::RestoreExcerpt {
                side_id: existing.clone(),
                text: added.text.clone(),
            },
        )
        .unwrap();
        assert_eq!(redone.state.drafts[0].body, "丁戊");
        assert_eq!(redone.appended.unwrap().separator, "");
        // Writing after the cut means undo restores only the body.
        let tx = db.transaction().unwrap();
        let edited = update_side(
            &tx,
            &doc.id,
            &existing,
            redone.state.drafts[0].revision,
            "丁戊。续写",
            30,
        )
        .unwrap();
        tx.commit().unwrap();
        let kept = mutate_at(
            path,
            &doc.id,
            SideAction::WithdrawExcerpt {
                side_id: existing.clone(),
                expected_revision: edited.revision,
                separator: String::new(),
                text: "丁戊".into(),
            },
        );
        assert!(kept.unwrap_err().contains("SIDE_EXCERPT_CHANGED"));
        let reasons: Vec<String> = db
            .prepare("SELECT reason FROM side_draft_revisions WHERE side_id=?1 ORDER BY revision")
            .unwrap()
            .query_map([&existing], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert!(reasons.iter().any(|reason| reason == "withdraw"));
        // A target closed after the cut keeps the passage and reports that it is gone.
        let current = list(&db.transaction().unwrap(), &doc.id).unwrap();
        let revision = current.drafts[0].revision;
        mutate_at(
            path,
            &doc.id,
            SideAction::Close {
                side_id: existing.clone(),
                expected_revision: revision,
            },
        )
        .unwrap();
        let missing = mutate_at(
            path,
            &doc.id,
            SideAction::WithdrawExcerpt {
                side_id: existing.clone(),
                expected_revision: revision,
                separator: String::new(),
                text: "丁戊。续写".into(),
            },
        );
        assert!(missing.unwrap_err().contains("SIDE_EXCERPT_MISSING"));
    }

    #[test]
    fn restoring_two_edited_versions_checks_both_and_keeps_their_anchors() {
        let root = tempdir().unwrap();
        let path = root.path();
        let original = "旧稿的第一段";
        let doc = create_document_at(path, original).unwrap();
        let mut db = open_database(path).unwrap();
        db.execute("INSERT INTO paragraph_refs(id,document_id,excerpt,start_byte,end_byte) VALUES('old',?1,'旧稿',0,6)",[&doc.id]).unwrap();
        let transfer = mutate_at(
            path,
            &doc.id,
            SideAction::Transfer {
                expected_body: original.into(),
            },
        )
        .unwrap();
        let id = transfer.affected_id.unwrap();
        let token = transfer.transfer_token.unwrap();
        let tx = db.transaction().unwrap();
        update_side(&tx, &doc.id, &id, 1, "旧稿的第一段，已校对", 10).unwrap();
        write_main(&tx, &doc.id, "正式稿的开头", 11).unwrap();
        tx.execute("INSERT INTO paragraph_refs(id,document_id,excerpt,start_byte,end_byte) VALUES('new',?1,'正式稿',0,9)",[&doc.id]).unwrap();
        tx.commit().unwrap();
        let read = || {
            mutate_at(
                path,
                &doc.id,
                SideAction::PreviewRestore {
                    side_id: id.clone(),
                    token: token.clone(),
                },
            )
            .unwrap()
        };
        let restore = |preview: SideReceipt| {
            let main = preview.main.unwrap();
            SideAction::RestoreKeepingMain {
                side_id: id.clone(),
                token: token.clone(),
                expected_revision: preview.state.drafts[0].revision,
                expected_body: main.body,
                expected_main_version: main.updated_at,
            }
        };
        let stale_side = read();
        let tx = db.transaction().unwrap();
        update_side(&tx, &doc.id, &id, 2, "旧稿的第一段，再校", 12).unwrap();
        tx.commit().unwrap();
        assert!(mutate_at(path, &doc.id, restore(stale_side))
            .unwrap_err()
            .contains("SIDE_RESTORE_CHANGED"));
        let stale_main = read();
        let tx = db.transaction().unwrap();
        write_main(&tx, &doc.id, "正式稿的开头与结尾", 13).unwrap();
        tx.commit().unwrap();
        assert!(mutate_at(path, &doc.id, restore(stale_main)).is_err());
        assert_eq!(list(&db, &doc.id).unwrap().drafts.len(), 1);
        let done = mutate_at(path, &doc.id, restore(read())).unwrap();
        assert_eq!(done.main.unwrap().body, "旧稿的第一段，再校");
        assert_eq!(done.state.drafts[0].body, "正式稿的开头与结尾");
        let location = |id: &str| {
            db.query_row(
                "SELECT side_id,end_byte FROM paragraph_refs WHERE id=?1",
                [id],
                |row| Ok((row.get::<_, Option<String>>(0)?, row.get::<_, i64>(1)?)),
            )
            .unwrap()
        };
        assert_eq!(location("old"), (None, 6));
        assert_eq!(location("new"), (done.affected_id, 9));
        assert!(db
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM revisions WHERE document_id=?1 AND body=?2)",
                params![doc.id, original],
                |r| r.get::<_, bool>(0)
            )
            .unwrap());
    }

    #[test]
    fn attachments_shared_by_side_drafts_survive_until_the_last_owner_is_deleted() {
        let root = tempdir().unwrap();
        let vault = root.path().join("synthetic");
        let file = root.path().join("来源.txt");
        std::fs::write(&file, "侧稿里的共享附件").unwrap();
        let a = create_document_at(&vault, "正式篇 A").unwrap();
        let b = create_document_at(&vault, "正式篇 B").unwrap();
        let snapshot = crate::file_snapshot::import_at(&vault, &file).unwrap();
        let body = format!("[附件](thoughtrail-file://{})", snapshot.id);
        for owner in [&a, &b] {
            mutate_at(
                &vault,
                &owner.id,
                SideAction::Create {
                    name: None,
                    body: Some(body.clone()),
                },
            )
            .unwrap();
        }
        crate::resource_maintenance::end_test_session(&vault);
        super::super::trash_document_at(&vault, &a.id).unwrap();
        super::super::permanently_delete_trashed_document_at(&vault, &a.id).unwrap();
        let bytes = crate::file_snapshot::verify_at(&vault, &snapshot).unwrap();
        assert_eq!(std::fs::read_to_string(&bytes).unwrap(), "侧稿里的共享附件");
        super::super::trash_document_at(&vault, &b.id).unwrap();
        super::super::permanently_delete_trashed_document_at(&vault, &b.id).unwrap();
        assert!(!bytes.exists());
        assert!(file.is_file());
    }

    #[test]
    fn windows_line_endings_survive_transfer_and_code_unit_cut() {
        let root = tempdir().unwrap();
        let path = root.path();
        let original = "甲\r\n🚆乙\r丙";
        let displayed = "甲\n🚆乙\n丙";
        let doc = create_document_at(path, original).unwrap();
        let result = mutate_at(
            path,
            &doc.id,
            SideAction::Transfer {
                expected_body: displayed.into(),
            },
        )
        .unwrap();
        let side = &result.state.drafts[0];
        assert_eq!(side.body, original);
        let restored = mutate_at(
            path,
            &doc.id,
            SideAction::UndoTransfer {
                side_id: side.id.clone(),
                token: result.transfer_token.unwrap(),
                expected_revision: side.revision,
            },
        )
        .unwrap();
        assert_eq!(restored.main.unwrap().body, original);
        let result = mutate_at(
            path,
            &doc.id,
            SideAction::Excerpt {
                side_id: None,
                expected_side_revision: None,
                expected_body: displayed.into(),
                ranges: vec![ExcerptRange { from: 1, to: 4 }],
                move_text: true,
            },
        )
        .unwrap();
        assert_eq!(result.state.drafts[0].body, "\r\n🚆");
        assert_eq!(result.main.unwrap().body, "甲乙\r丙");
    }

    #[test]
    fn hidden_owner_denies_side_reads_writes_and_notes_then_deletion_cascades() {
        let root = tempdir().unwrap();
        let path = root.path();
        let doc = create_document_at(path, "").unwrap();
        let side = mutate_at(
            path,
            &doc.id,
            SideAction::Create {
                name: None,
                body: None,
            },
        )
        .unwrap()
        .affected_id
        .unwrap();
        let mut db = open_database(path).unwrap();
        let tx = db.transaction().unwrap();
        let note = append_annotation(&tx, &doc.id, "[[tr-ref:a]]", 1).unwrap();
        let next = append_annotation(&tx, &doc.id, "[[tr-ref:b]]", 2).unwrap();
        assert_eq!(note.0, next.0);
        assert!(next.1.contains("[[tr-ref:a]]"));
        update_side(&tx, &doc.id, &side, 1, "第一窗内容", 3).unwrap();
        assert!(update_side(&tx, &doc.id, &side, 1, "迟到内容", 4).is_err());
        tx.commit().unwrap();
        assert!(db.query_row("SELECT cleanup_protected AND NOT blank_draft_recyclable FROM documents WHERE id=?1",[&doc.id],|r|r.get::<_,bool>(0)).unwrap());
        db.execute(
            "INSERT INTO private_documents(document_id,hidden_at) VALUES(?1,1)",
            [&doc.id],
        )
        .unwrap();
        assert!(list(&db, &doc.id).is_err());
        assert!(mutate_at(
            path,
            &doc.id,
            SideAction::Create {
                name: None,
                body: None
            }
        )
        .is_err());
        let tx = db.transaction().unwrap();
        assert!(append_annotation(&tx, &doc.id, "私密", 5).is_err());
        tx.commit().unwrap();
        db.execute("DELETE FROM documents WHERE id=?1", [&doc.id])
            .unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM side_drafts", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
}
