use crate::{library_registry::LibraryRegistry, storage};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::{collections::HashMap, path::PathBuf, sync::Mutex};
use tauri::{Emitter, Manager, WebviewWindow};
use uuid::Uuid;

pub(crate) const MIGRATION: &str = r#"
CREATE TABLE private_documents (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    hidden_at INTEGER NOT NULL DEFAULT 0
);
CREATE VIEW public_documents AS SELECT d.* FROM documents d
 WHERE NOT EXISTS (SELECT 1 FROM private_documents p WHERE p.document_id=d.id);
CREATE VIEW public_tags AS SELECT t.* FROM tags t WHERE
 NOT EXISTS (SELECT 1 FROM document_tags dt WHERE dt.tag_id=t.id)
 OR EXISTS (SELECT 1 FROM document_tags dt JOIN public_documents d ON d.id=dt.document_id WHERE dt.tag_id=t.id);
-- An undo operates on the entire original set. Keep a mixed merge intact in storage
-- and make that one action available again when every participant is visible.
CREATE VIEW public_tag_merge_revisions AS SELECT r.* FROM tag_merge_revisions r
 WHERE NOT EXISTS (SELECT 1 FROM private_documents) OR (
   json_valid(r.links_json) AND NOT EXISTS (
     SELECT 1 FROM json_each(CASE WHEN json_valid(r.links_json) THEN r.links_json ELSE '[]' END) j
     JOIN private_documents p ON p.document_id=COALESCE(json_extract(j.value,'$.documentId'),json_extract(j.value,'$.document_id'))
   ) AND (NOT EXISTS (SELECT 1 FROM tags t WHERE t.id=r.target_tag_id) OR r.target_tag_id IN (SELECT id FROM public_tags))
 );
CREATE VIEW public_tag_aliases AS SELECT a.* FROM tag_aliases a JOIN public_tags t ON t.id=a.tag_id
 WHERE NOT EXISTS (SELECT 1 FROM private_documents) OR NOT EXISTS (SELECT 1 FROM tag_merge_revisions r WHERE r.target_tag_id=a.tag_id
   AND r.id NOT IN (SELECT id FROM public_tag_merge_revisions)
   AND (a.id=r.source_name_alias_id OR (a.normalized_alias=r.source_normalized_name AND a.created_at=COALESCE(r.source_name_alias_created_at,r.created_at))
        OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(r.source_aliases_json) THEN r.source_aliases_json ELSE '[]' END) j WHERE json_extract(j.value,'$.id')=a.id)));
CREATE VIEW public_collections AS SELECT c.* FROM collections c WHERE c.source_kind!='tag' OR (
 (c.source_tag_id IS NULL OR c.source_tag_id IN (SELECT id FROM public_tags))
 AND NOT EXISTS (SELECT 1 FROM tag_merge_collection_origins m WHERE m.collection_id=c.id AND m.revision_id NOT IN (SELECT id FROM public_tag_merge_revisions)));
CREATE TABLE private_access (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1),
    deposit_key TEXT NOT NULL, open_key TEXT NOT NULL
);
INSERT INTO private_access VALUES (1,'Ctrl+Alt+Shift+H','Ctrl+Alt+Shift+J');
CREATE TRIGGER private_paragraph_tombstone BEFORE DELETE ON documents
WHEN EXISTS(SELECT 1 FROM private_documents WHERE document_id=OLD.id)
BEGIN UPDATE paragraph_refs SET concealed=1 WHERE document_id=OLD.id; END;
CREATE TABLE workspace_pinned_documents (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    position INTEGER NOT NULL
);
"#;

pub(crate) fn is_private(db: &Connection, id: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM private_documents WHERE document_id=?1)",
        [id],
        |r| r.get(0),
    )
    .map_err(|e| e.to_string())
}

pub(crate) fn require_public(db: &Connection, id: &str) -> Result<(), String> {
    let exists: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_documents WHERE id=?1)",
            [id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists {
        Ok(())
    } else {
        Err("文档不存在".into())
    }
}

#[derive(Clone)]
struct Session {
    token: String,
    library: String,
    generation: u64,
}

#[derive(Default)]
pub(crate) struct PrivateAccess {
    sessions: Mutex<HashMap<String, Session>>,
    preparing: Mutex<HashMap<(String, String), tokio::sync::oneshot::Sender<bool>>>,
}

impl PrivateAccess {
    pub(crate) fn forget_window(&self, label: &str) {
        if let Ok(mut sessions) = self.sessions.lock() {
            sessions.remove(label);
        }
        if let Ok(mut preparing) = self.preparing.lock() {
            preparing.retain(|(_, peer), _| peer != label);
        }
    }
}

fn bound(window: &WebviewWindow, library_id: &str) -> Result<(PathBuf, u64), String> {
    let binding = window
        .state::<LibraryRegistry>()
        .context_for_window(window.label())?;
    if binding.library_id != library_id {
        return Err("当前窗口已经切换想法库".into());
    }
    Ok((
        PathBuf::from(binding.library_path),
        binding.binding_generation,
    ))
}

pub(crate) fn check_session(window: &WebviewWindow, token: &str) -> Result<PathBuf, String> {
    let state = window.state::<PrivateAccess>();
    let session = state
        .sessions
        .lock()
        .map_err(|_| "无法读取解锁状态")?
        .get(window.label())
        .filter(|s| s.token == token)
        .cloned()
        .ok_or("请重新打开私密面板")?;
    let (path, generation) = bound(window, &session.library)?;
    if generation != session.generation {
        return Err("请在当前想法库重新打开私密面板".into());
    }
    Ok(path)
}

#[tauri::command]
pub fn unlock_private_panel(
    window: WebviewWindow,
    library_id: String,
    phrase: String,
) -> Result<String, String> {
    if phrase.trim() != "黑洞" {
        return Err("输入的确认词不匹配".into());
    }
    let (_, generation) = bound(&window, &library_id)?;
    let token = Uuid::now_v7().to_string();
    window
        .state::<PrivateAccess>()
        .sessions
        .lock()
        .map_err(|_| "无法解锁")?
        .insert(
            window.label().to_owned(),
            Session {
                token: token.clone(),
                library: library_id,
                generation,
            },
        );
    Ok(token)
}

#[tauri::command]
pub fn lock_private_panel(window: WebviewWindow, token: String) -> Result<(), String> {
    let state = window.state::<PrivateAccess>();
    let mut sessions = state.sessions.lock().map_err(|_| "无法关闭私密面板")?;
    if sessions
        .get(window.label())
        .is_some_and(|s| s.token == token)
    {
        sessions.remove(window.label());
    }
    Ok(())
}

async fn run_db<T: Send + 'static>(
    root: PathBuf,
    work: impl FnOnce(&mut Connection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        storage::ensure_vault_ready_at(&root)?;
        let mut db = storage::open_database(&root)?;
        work(&mut db)
    })
    .await
    .map_err(|_| "私密面板操作中断".to_string())?
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PrivateShortcuts {
    deposit_key: String,
    open_key: String,
}

#[tauri::command]
pub async fn private_shortcuts(
    window: WebviewWindow,
    library_id: String,
) -> Result<PrivateShortcuts, String> {
    let (root, _) = bound(&window, &library_id)?;
    run_db(root, |db| {
        db.query_row(
            "SELECT deposit_key,open_key FROM private_access WHERE singleton=1",
            [],
            |r| {
                Ok(PrivateShortcuts {
                    deposit_key: r.get(0)?,
                    open_key: r.get(1)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    })
    .await
}

fn valid_shortcut(key: &str) -> bool {
    let Some(letter) = key.strip_prefix("Ctrl+Alt+Shift+") else {
        return false;
    };
    letter.len() == 1 && letter.as_bytes()[0].is_ascii_uppercase()
}

#[tauri::command]
pub async fn set_private_shortcuts(
    window: WebviewWindow,
    token: String,
    library_id: String,
    deposit_key: String,
    open_key: String,
) -> Result<(), String> {
    let root = check_session(&window, &token)?;
    bound(&window, &library_id)?;
    if !valid_shortcut(&deposit_key) || !valid_shortcut(&open_key) || deposit_key == open_key {
        return Err("请为两个操作分别选择 Ctrl+Alt+Shift 加不同的英文字母".into());
    }
    run_db(root, move |db| {
        db.execute(
            "UPDATE private_access SET deposit_key=?1,open_key=?2 WHERE singleton=1",
            params![deposit_key, open_key],
        )
        .map(|_| ())
        .map_err(|e| e.to_string())
    })
    .await?;
    window
        .app_handle()
        .emit("thoughtrail-private-shortcuts", library_id)
        .map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateSummary {
    id: String,
    title: String,
    proposed_title: Option<String>,
}

const PRIVATE_DOCUMENTS: &str = "
    SELECT d.id, d.title, d.body, p.hidden_at,
           CASE WHEN d.title_origin='temporary' AND d.title_locked=0
                      AND d.proposed_body_hash=d.content_hash
                THEN d.proposed_title END AS proposed_title
    FROM private_documents p JOIN documents d ON d.id=p.document_id";

fn private_matches(
    db: &Connection,
    query: &str,
    search_body: bool,
    show_proposals: bool,
) -> Result<Vec<PrivateSummary>, String> {
    let sql = format!(
        "WITH hidden AS ({PRIVATE_DOCUMENTS}) SELECT id, title, proposed_title FROM hidden
         WHERE ?1='' OR instr(lower(title), lower(?1))>0
            OR (?2 AND instr(lower(body), lower(?1))>0)
            OR (?3 AND instr(lower(proposed_title), lower(?1))>0)
         ORDER BY hidden_at DESC, id"
    );
    let mut statement = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![query.trim(), search_body, show_proposals], |row| {
            Ok(PrivateSummary {
                id: row.get(0)?,
                title: row.get(1)?,
                proposed_title: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_private_documents(
    window: WebviewWindow,
    token: String,
    query: String,
    search_body: bool,
    show_draft_titles: Option<bool>,
) -> Result<Vec<PrivateSummary>, String> {
    let root = check_session(&window, &token)?;
    run_db(root, move |db| {
        private_matches(db, &query, search_body, show_draft_titles.unwrap_or(false))
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateDocument {
    id: String,
    title: String,
    body: String,
    proposed_title: Option<String>,
}

fn read_private(db: &Connection, id: &str) -> Result<PrivateDocument, String> {
    db.query_row(
        &format!("WITH hidden AS ({PRIVATE_DOCUMENTS}) SELECT id, title, body, proposed_title FROM hidden WHERE id=?1"),
        [id],
        |row| {
            Ok(PrivateDocument {
                id: row.get(0)?,
                title: row.get(1)?,
                body: row.get(2)?,
                proposed_title: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "文档已移出私密面板".into())
}

#[tauri::command]
pub async fn read_private_document(
    window: WebviewWindow,
    token: String,
    document_id: String,
) -> Result<PrivateDocument, String> {
    let root = check_session(&window, &token)?;
    run_db(root, move |db| read_private(db, &document_id)).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrivateEdit {
    id: String,
    title: String,
    body: String,
    expected_title: String,
    expected_body: String,
    #[serde(default)]
    promote_title: bool,
}

fn save_private(db: &mut Connection, edit: PrivateEdit) -> Result<PrivateDocument, String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let old = read_private(&tx, &edit.id)?;
    if old.title != edit.expected_title || old.body != edit.expected_body {
        return Err("另一扇窗口已修改这篇文档。请先复制当前改动，再重新打开文档核对。".into());
    }
    let stamp = storage::now_millis()?;
    let title = edit.title.trim();
    if title != old.title || (edit.promote_title && old.proposed_title.is_some()) {
        storage::validate_ai_title(title)?;
        storage::insert_title_revision(&tx, &edit.id, "before_manual_title", stamp)?;
        tx.execute(
            "UPDATE documents SET title=?1, title_origin='manual', title_locked=1, updated_at=?2 WHERE id=?3",
            params![title, stamp, edit.id],
        ).map_err(|e| e.to_string())?;
    }
    if old.body != edit.body {
        storage::replace_document_body_in_transaction(
            &tx,
            &edit.id,
            &edit.body,
            "before_private_edit",
            stamp,
        )?;
    }
    let result = read_private(&tx, &edit.id)?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[tauri::command]
pub async fn save_private_document(
    window: WebviewWindow,
    token: String,
    edit: PrivateEdit,
) -> Result<PrivateDocument, String> {
    let root = check_session(&window, &token)?;
    run_db(root, move |db| save_private(db, edit)).await
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Change {
    library_id: String,
    document_id: String,
    hidden: bool,
}

pub(crate) fn change_visibility(db: &mut Connection, id: &str, hidden: bool) -> Result<(), String> {
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    if hidden {
        let stamp = storage::now_millis()?;
        let added = tx
            .execute(
                "INSERT INTO private_documents(document_id, hidden_at)
             SELECT id, ?2 FROM public_documents WHERE id=?1 AND status!='trashed'",
                params![id, stamp],
            )
            .map_err(|e| e.to_string())?;
        if added != 1 {
            return Err("文档已关闭或已移走".into());
        }
        tx.execute(
            "UPDATE documents SET blank_draft_recyclable=0,cleanup_protected=1 WHERE id=?1",
            [id],
        )
        .map_err(|e| e.to_string())?;
        crate::ai_queue::on_document_hidden(&tx, id)?;
    } else if tx
        .execute("DELETE FROM private_documents WHERE document_id=?1", [id])
        .map_err(|e| e.to_string())?
        != 1
    {
        return Err("文档已移出私密面板".into());
    } else {
        // Explicit retrieval also returns a formerly untouched blank draft to the visible tree.
        tx.execute("UPDATE documents SET draft_visible=1 WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "UPDATE embedding_index_maintenance
         SET change_generation=change_generation+1, changed_at=?1 WHERE singleton_id=1",
        [storage::now_millis()?],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Prepare {
    request_id: String,
    library_id: String,
    document_id: String,
}

#[tauri::command]
pub fn acknowledge_private_deposit(window: WebviewWindow, request_id: String, saved: bool) {
    if let Ok(mut pending) = window.state::<PrivateAccess>().preparing.lock() {
        if let Some(answer) = pending.remove(&(request_id, window.label().to_owned())) {
            let _ = answer.send(saved);
        }
    }
}

#[tauri::command]
pub async fn deposit_private_document(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
) -> Result<(), String> {
    move_between_scopes(window, library_id, document_id, None).await
}

#[tauri::command]
pub async fn restore_private_document(
    window: WebviewWindow,
    token: String,
    library_id: String,
    document_id: String,
) -> Result<(), String> {
    move_between_scopes(window, library_id, document_id, Some(token)).await
}

async fn move_between_scopes(
    window: WebviewWindow,
    library_id: String,
    document_id: String,
    token: Option<String>,
) -> Result<(), String> {
    if let Some(secret) = &token {
        check_session(&window, secret)?;
    }
    let hidden = token.is_none();
    let (root, generation) = bound(&window, &library_id)?;
    let req = Prepare {
        request_id: Uuid::now_v7().to_string(),
        library_id: library_id.clone(),
        document_id: document_id.clone(),
    };
    let app = window.app_handle();
    let state = window.state::<PrivateAccess>();
    let mut answers = Vec::new();
    let mut participants = HashMap::new();
    let result = async {
        for label in app.webview_windows().into_keys() {
            let Ok(binding) = app.state::<LibraryRegistry>().context_for_window(&label) else {
                continue;
            };
            if binding.library_id != library_id {
                continue;
            }
            participants.insert(label.clone(), binding.binding_generation);
            let (tx, rx) = tokio::sync::oneshot::channel();
            state
                .preparing
                .lock()
                .map_err(|_| "无法核对窗口")?
                .insert((req.request_id.clone(), label), tx);
            answers.push(rx);
        }
        app.emit("thoughtrail-private-prepare", &req)
            .map_err(|e| e.to_string())?;
        tokio::time::timeout(std::time::Duration::from_secs(15), async {
            for answer in answers {
                if answer.await != Ok(true) {
                    return Err("有窗口未能保存改动，请处理后再试".to_string());
                }
            }
            Ok(())
        })
        .await
        .map_err(|_| "有窗口未响应保存请求，请稍后再试".to_string())??;
        if bound(&window, &library_id)?.1 != generation {
            return Err("当前窗口已经切换想法库".into());
        }
        if let Some(secret) = &token {
            check_session(&window, secret)?;
        }
        let id = document_id.clone();
        let path = root.clone();
        let handle = app.clone();
        let library = library_id.clone();
        run_db(root, move |db| {
            let resources = crate::resource_maintenance::gate(&path)?;
            let _dispatch = crate::ai::privacy_change_guard()?;
            // Request dispatch may inspect the binding. Draft close takes the
            // binding lock before the resource lock. Use that same order and
            // avoid blocking other bindings behind an export dialog or file IO.
            handle
                .state::<LibraryRegistry>()
                .with_privacy_participants(&library, &participants, || {
                    let _resources = resources
                        .try_write()
                        .map_err(|_| "有文件操作正在进行，完成后请重试")?;
                    change_visibility(db, &id, hidden)
                })?;
            if hidden {
                crate::ai::cancel_document_requests(&path, &id);
            }
            Ok(())
        })
        .await?;
        let publication = app
            .emit(
                "thoughtrail-private-change",
                Change {
                    library_id: library_id.clone(),
                    document_id: document_id.clone(),
                    hidden,
                },
            )
            .map_err(|e| e.to_string());
        if hidden {
            crate::window_title::private_document_hidden(app, &library_id, &document_id);
            let handle = app.clone();
            tauri::async_runtime::spawn_blocking(move || {
                crate::window_sessions::workspaces::forget_document(
                    &handle,
                    &library_id,
                    &document_id,
                )
            })
            .await
            .map_err(|_| "清理窗口记录中断".to_string())??;
        }
        publication
    }
    .await;
    if let Ok(mut pending) = state.preparing.lock() {
        pending.retain(|(rid, _), _| rid != &req.request_id);
    }
    let _ = app.emit("thoughtrail-private-finished", &req);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_proposal_requires_a_current_body_and_an_explicit_title_edit_to_become_formal() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("proposal.idea-vault");
        storage::initialize_vault_at(&path).unwrap();
        let id = storage::create_document_at(&path, "合成正文").unwrap().id;
        let mut db = storage::open_database(&path).unwrap();
        let set_proposal = |db: &Connection| {
            db.execute(
                "UPDATE documents SET proposed_title='未转正的合成题', proposed_body_hash=content_hash WHERE id=?1", [&id],
            ).unwrap();
        };
        set_proposal(&db);
        change_visibility(&mut db, &id, true).unwrap();
        let old = read_private(&db, &id).unwrap();
        assert_eq!(old.proposed_title.as_deref(), Some("未转正的合成题"));
        assert!(private_matches(&db, "未转正", false, false)
            .unwrap()
            .is_empty());
        assert_eq!(
            private_matches(&db, "未转正", false, true).unwrap().len(),
            1
        );
        let edit = |before: &PrivateDocument, body: &str, promote_title| PrivateEdit {
            id: id.clone(),
            title: before.title.clone(),
            body: body.to_owned(),
            expected_title: before.title.clone(),
            expected_body: before.body.clone(),
            promote_title,
        };
        let revised = save_private(&mut db, edit(&old, "只改了正文", false)).unwrap();
        assert_eq!(revised.title, old.title);
        assert!(revised.proposed_title.is_none());
        assert!(private_matches(&db, "未转正", false, true)
            .unwrap()
            .is_empty());
        let origin = |db: &Connection| {
            db.query_row(
                "SELECT title_origin FROM documents WHERE id=?1",
                [&id],
                |row| row.get::<_, String>(0),
            )
            .unwrap()
        };
        assert_eq!(origin(&db), "temporary");
        set_proposal(&db);
        let current = read_private(&db, &id).unwrap();
        // A user can also replace the displayed proposal with the original temporary name.
        let formal = save_private(&mut db, edit(&current, &current.body, true)).unwrap();
        assert_eq!(origin(&db), "manual");
        assert!(formal.proposed_title.is_none());
        assert_eq!(formal.title, old.title);
    }

    #[test]
    fn explicitly_retrieved_blank_appears_in_the_public_tree() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("blank.idea-vault");
        storage::initialize_vault_at(&path).unwrap();
        let id = storage::create_document_at(&path, "").unwrap().id;
        let mut db = storage::open_database(&path).unwrap();
        change_visibility(&mut db, &id, true).unwrap();
        change_visibility(&mut db, &id, false).unwrap();
        let doc = serde_json::to_value(storage::get_document(&db, &id).unwrap()).unwrap();
        assert_eq!(doc["draftVisible"], true);
    }

    #[test]
    fn private_edits_compare_both_fields_and_restore_same_document() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("synthetic.idea-vault");
        storage::initialize_vault_at(&root).unwrap();
        let id = storage::create_document_at(&root, "封存前").unwrap().id;
        let mut db = storage::open_database(&root).unwrap();
        change_visibility(&mut db, &id, true).unwrap();
        assert!(storage::get_document(&db, &id).is_err());
        let old = read_private(&db, &id).unwrap();
        let edit = || PrivateEdit {
            id: id.clone(),
            title: "第二稿".into(),
            body: "私密修改".into(),
            expected_title: old.title.clone(),
            expected_body: old.body.clone(),
            promote_title: false,
        };
        save_private(&mut db, edit()).unwrap();
        assert!(save_private(&mut db, edit()).is_err());
        assert_eq!(read_private(&db, &id).unwrap().body, "私密修改");
        assert_eq!(
            db.query_row(
                "SELECT body FROM revisions WHERE document_id=?1",
                [&id],
                |r| r.get::<_, String>(0)
            )
            .unwrap(),
            "封存前"
        );
        change_visibility(&mut db, &id, false).unwrap();
        assert!(read_private(&db, &id).is_err());
        let restored = serde_json::to_value(storage::get_document(&db, &id).unwrap()).unwrap();
        assert_eq!(restored["body"], "私密修改");
        assert_eq!(restored["title"], "第二稿");
        assert_eq!(restored["id"], id);
    }
}
