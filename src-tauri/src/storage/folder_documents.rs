use super::*;

pub(super) const MIGRATION: &str = "
ALTER TABLE documents ADD COLUMN proposed_title TEXT;
ALTER TABLE documents ADD COLUMN proposed_body_hash TEXT;
ALTER TABLE documents ADD COLUMN cleanup_protected INTEGER NOT NULL DEFAULT 0;
UPDATE documents SET cleanup_protected=1 WHERE (draft_closed=0 AND blank_draft_recyclable=0)
 OR EXISTS(SELECT 1 FROM aggregate_memberships WHERE document_id=documents.id AND created_at!=updated_at);
CREATE TRIGGER protect_organized_shell AFTER UPDATE OF folder_id,document_type,series_name ON documents
WHEN OLD.folder_id IS NOT NEW.folder_id OR OLD.document_type != NEW.document_type OR OLD.series_name != NEW.series_name
BEGIN UPDATE documents SET cleanup_protected=1 WHERE id=NEW.id; END;
CREATE TRIGGER protect_aggregate_move AFTER UPDATE OF folder_id ON aggregate_memberships WHEN OLD.folder_id != NEW.folder_id
BEGIN UPDATE documents SET cleanup_protected=1 WHERE id=NEW.document_id; END;
";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderDocument {
    id: String,
    title: String,
    updated_at: i64,
}

const EMPTY_DOCS: &str = "SELECT d.id,d.title,d.updated_at,d.body FROM public_documents d
 WHERE d.folder_id=?1 AND d.status!='trashed' AND d.title_origin='temporary' AND d.title_locked=0
 AND d.title=('无标题 ' || d.blank_draft_number) AND d.cleanup_protected=0 AND d.source_kind IS NULL
 AND d.type_locked=0 AND d.series_locked=0 AND d.document_type='未分类' AND COALESCE(d.series_name,'')=''
 AND NOT EXISTS(SELECT 1 FROM title_revisions WHERE document_id=d.id)
 AND NOT EXISTS(SELECT 1 FROM organization_revisions WHERE document_id=d.id)
 AND NOT EXISTS(SELECT 1 FROM document_tags WHERE document_id=d.id)
 AND NOT EXISTS(SELECT 1 FROM collection_items WHERE document_id=d.id)
 AND NOT EXISTS(SELECT 1 FROM document_relations WHERE from_document_id=d.id OR to_document_id=d.id)
 AND NOT EXISTS(SELECT 1 FROM revisions WHERE document_id=d.id AND length(trim(body,char(9,10,13,32)))>0)
 ORDER BY d.tree_rank,d.created_at,d.id";

#[tauri::command]
pub async fn folder_empty_documents(
    window: WebviewWindow,
    folder_id: String,
    selected: Option<Vec<CheckedTrashDocumentVersion>>,
) -> Result<Vec<FolderDocument>, String> {
    let peer = window.clone();
    crate::diagnostics::blocking_request(window, "folder_empty_documents", None, move |root| {
        peer.state::<LibraryRegistry>().with_document_window(
            peer.label(),
            |actual, own, others, unknown| {
                if actual != root || unknown {
                    return Err("有窗口尚未完成库绑定，请稍后重试".into());
                }
                let mut db = open_database(&root)?;
                let tx = db
                    .transaction_with_behavior(TransactionBehavior::Immediate)
                    .map_err(|e| e.to_string())?;
                let candidates = {
                    let mut query = tx.prepare(EMPTY_DOCS).map_err(|e| e.to_string())?;
                    let rows = query
                        .query_map([&folder_id], |r| {
                            Ok((
                                FolderDocument {
                                    id: r.get(0)?,
                                    title: r.get(1)?,
                                    updated_at: r.get(2)?,
                                },
                                r.get::<_, String>(3)?,
                            ))
                        })
                        .map_err(|e| e.to_string())?;
                    let mut candidates = Vec::new();
                    for row in rows {
                        let (doc, body) = row.map_err(|e| e.to_string())?;
                        if body.trim().is_empty()
                            && !own.ids.contains(&doc.id)
                            && !others.contains(&doc.id)
                        {
                            candidates.push(doc);
                        }
                    }
                    candidates
                };
                let Some(selected) = selected else {
                    return Ok(candidates);
                };
                let mut eligible: HashMap<_, _> = candidates
                    .into_iter()
                    .map(|doc| (doc.id.clone(), doc))
                    .collect();
                let mut moved = Vec::new();
                for version in selected {
                    let mut doc = eligible
                        .remove(&version.document_id)
                        .filter(|d| d.updated_at == version.expected_updated_at)
                        .ok_or("清单中的文档已改变或已在窗口中打开，请重新查看清单")?;
                    trash_document_in_transaction(&tx, &doc.id, true)?;
                    doc.updated_at = tx
                        .query_row(
                            "SELECT updated_at FROM documents WHERE id=?1",
                            [&doc.id],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    moved.push(doc);
                }
                tx.commit().map_err(|e| e.to_string())?;
                Ok(moved)
            },
        )
    })
    .await
}

#[tauri::command]
pub async fn name_folder_documents(
    window: WebviewWindow,
    folder_id: String,
    documents: Vec<CheckedTrashDocumentVersion>,
    use_date: bool,
    only_untitled: bool,
) -> Result<Vec<UndoDocumentTitleInput>, String> {
    crate::diagnostics::blocking_request(window, "name_folder_documents", None, move |root| {
        name_folder_documents_at(&root, &folder_id, documents, use_date, only_untitled)
    })
    .await
}

fn name_folder_documents_at(
    root: &Path,
    folder_id: &str,
    documents: Vec<CheckedTrashDocumentVersion>,
    use_date: bool,
    only_untitled: bool,
) -> Result<Vec<UndoDocumentTitleInput>, String> {
    if documents.is_empty() || documents.len() > 10000 || (!only_untitled && documents.len() != 1) {
        return Err("命名目标数量无效".into());
    }
    let mut db = open_database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let folder: String = tx
        .query_row(
            "SELECT CASE WHEN id='inbox' THEN ?2 ELSE name END FROM folders WHERE id=?1",
            params![folder_id, crate::language::name(crate::language::UNSORTED)],
            |r| r.get(0),
        )
        .map_err(|_| "命名文件夹不存在")?;
    let mut names = HashSet::new();
    {
        let mut q = tx
            .prepare("SELECT title FROM public_documents WHERE folder_id=?1 AND status!='trashed'")
            .map_err(|e| e.to_string())?;
        for name in q
            .query_map([&folder_id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?
        {
            names.insert(name.map_err(|e| e.to_string())?);
        }
    }
    let mut receipt = Vec::new();
    let mut numbers: HashMap<String, u32> = HashMap::new();
    for version in documents {
        let doc = get_document(&tx, &version.document_id)?;
        if doc.folder_id != folder_id
            || doc.status == "trashed"
            || doc.updated_at != version.expected_updated_at
            || (only_untitled && (doc.title_origin != "temporary" || doc.title_locked))
        {
            return Err("目标已移动、改名或更新，请重新命名".into());
        }
        let date: String = tx
            .query_row(
                "SELECT strftime('%Y-%m-%d',?1/1000,'unixepoch','localtime')",
                [doc.created_at],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let group = if use_date { date } else { String::new() };
        let n = numbers.entry(group.clone()).or_insert(0);
        let title = loop {
            *n += 1;
            let suffix = if use_date && *n == 1 {
                format!(" {group}")
            } else if use_date {
                format!(" {group}-{n}")
            } else {
                format!(" {n}")
            };
            let base: String = folder.chars().take(40 - suffix.chars().count()).collect();
            let candidate = format!("{base}{suffix}");
            if names.insert(candidate.clone()) {
                break candidate;
            }
        };
        let timestamp = now_millis()?.max(doc.updated_at + 1);
        insert_title_revision(&tx, &doc.id, "before_manual_title", timestamp)?;
        tx.execute("UPDATE documents SET title=?1,title_origin='manual',title_locked=1,updated_at=?2 WHERE id=?3",params![title,timestamp,doc.id]).map_err(|e|e.to_string())?;
        receipt.push(UndoDocumentTitleInput {
            document_id: doc.id,
            expected_title: title,
            expected_title_origin: "manual".into(),
            expected_title_locked: true,
            expected_updated_at: timestamp,
            restore_title: doc.title,
            restore_title_origin: doc.title_origin,
            restore_title_locked: doc.title_locked,
        });
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(receipt)
}

#[tauri::command]
pub async fn reverse_folder_titles(
    window: WebviewWindow,
    changes: Vec<UndoDocumentTitleInput>,
) -> Result<Vec<UndoDocumentTitleInput>, String> {
    crate::diagnostics::blocking_request(window, "reverse_folder_titles", None, move |root| {
        let mut db = open_database(&root)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let mut reversed = Vec::new();
        for item in changes {
            undo_title_in_transaction(&tx, &item)?;
            let version = tx
                .query_row(
                    "SELECT updated_at FROM documents WHERE id=?1",
                    [&item.document_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            reversed.push(UndoDocumentTitleInput {
                document_id: item.document_id,
                expected_updated_at: version,
                expected_title: item.restore_title,
                expected_title_origin: item.restore_title_origin,
                expected_title_locked: item.restore_title_locked,
                restore_title: item.expected_title,
                restore_title_origin: item.expected_title_origin,
                restore_title_locked: item.expected_title_locked,
            });
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(reversed)
    })
    .await
}

#[tauri::command]
pub async fn store_proposed_title(
    window: WebviewWindow,
    document_id: String,
    body: String,
    title: String,
    library_id: String,
) -> Result<bool, String> {
    let binding = window
        .state::<LibraryRegistry>()
        .context_for_window(window.label())?;
    if binding.library_id != library_id {
        return Err("目标库已经切换".into());
    }
    let title = validate_ai_title(&title)?;
    crate::diagnostics::blocking_request(window, "store_proposed_title", None, move |root| {
        if root != std::path::Path::new(&binding.library_path) {
            return Err("目标库已经切换".into());
        }
        store_proposed_title_at(&root, &document_id, &body, &title)
    })
    .await
}

/// Writes the proposed titles of the listed documents as their names, in one undoable batch.
#[tauri::command]
pub async fn adopt_proposed_titles(
    window: WebviewWindow,
    documents: Vec<CheckedTrashDocumentVersion>,
    library_id: String,
) -> Result<Vec<UndoDocumentTitleInput>, String> {
    let binding = window
        .state::<LibraryRegistry>()
        .context_for_window(window.label())?;
    if binding.library_id != library_id {
        return Err("目标库已经切换".into());
    }
    crate::diagnostics::blocking_request(window, "adopt_proposed_titles", None, move |root| {
        if root != std::path::Path::new(&binding.library_path) {
            return Err("目标库已经切换".into());
        }
        adopt_proposed_titles_at(&root, documents)
    })
    .await
}

/// A proposal is adopted only while it still describes the unchanged document; the
/// rest are skipped, so the receipt lists exactly the documents that were renamed.
fn adopt_proposed_titles_at(
    root: &Path,
    documents: Vec<CheckedTrashDocumentVersion>,
) -> Result<Vec<UndoDocumentTitleInput>, String> {
    if documents.is_empty() || documents.len() > 10000 {
        return Err("采纳数量无效".into());
    }
    let mut db = open_database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut receipt = Vec::new();
    let mut seen = HashSet::new();
    for version in documents {
        if !seen.insert(version.document_id.clone()) {
            continue;
        }
        // Hidden, deleted and trashed documents are not readable here.
        let Ok(doc) = get_document(&tx, &version.document_id) else {
            continue;
        };
        if doc.status == "trashed" || doc.updated_at != version.expected_updated_at {
            continue;
        }
        let Some(title) = doc
            .proposed_title
            .as_deref()
            .and_then(|title| validate_ai_title(title).ok())
        else {
            continue;
        };
        let timestamp = now_millis()?.max(doc.updated_at + 1);
        insert_title_revision(&tx, &doc.id, "before_ai_title", timestamp)?;
        tx.execute(
            "UPDATE documents SET title=?1,title_origin='ai',title_locked=0,updated_at=?2 WHERE id=?3",
            params![title, timestamp, doc.id],
        )
        .map_err(|e| e.to_string())?;
        receipt.push(UndoDocumentTitleInput {
            document_id: doc.id,
            expected_title: title,
            expected_title_origin: "ai".into(),
            expected_title_locked: false,
            expected_updated_at: timestamp,
            restore_title: doc.title,
            restore_title_origin: doc.title_origin,
            restore_title_locked: doc.title_locked,
        });
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(receipt)
}

fn store_proposed_title_at(root: &Path, id: &str, body: &str, title: &str) -> Result<bool, String> {
    let db = open_database(root)?;
    let rows=db.execute("UPDATE documents SET proposed_title=?1, proposed_body_hash=content_hash
            WHERE id=?2 AND id IN (SELECT id FROM public_documents) AND body=?3 AND title_origin='temporary' AND title_locked=0 AND status!='trashed'
            AND (proposed_title IS NULL OR proposed_body_hash IS NOT content_hash)",params![title,id,body]).map_err(|e|e.to_string())?;
    Ok(rows == 1)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_naming_rolls_back_stale_batches_and_keeps_aliases_separate() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("vault");
        initialize_vault_at(&root).unwrap();
        let first = create_document_at(&root, "第一篇").unwrap();
        let second = create_document_at(&root, "第二篇").unwrap();
        let version = |doc: &StoredDocument, offset: i64| CheckedTrashDocumentVersion {
            document_id: doc.id.clone(),
            expected_updated_at: doc.updated_at + offset,
        };
        assert!(store_proposed_title_at(&root, &first.id, "第一篇", "备选标题").unwrap());
        assert!(!store_proposed_title_at(&root, &second.id, "已经修改", "旧结果").unwrap());
        assert!(name_folder_documents_at(
            &root,
            "inbox",
            vec![version(&first, 0), version(&second, -1)],
            false,
            true
        )
        .is_err());
        let mut db = open_database(&root).unwrap();
        assert_eq!(get_document(&db, &first.id).unwrap().title, first.title);
        let receipt = name_folder_documents_at(
            &root,
            "inbox",
            vec![version(&first, 0), version(&second, 0)],
            false,
            true,
        )
        .unwrap();
        let named = get_document(&db, &first.id).unwrap();
        assert_eq!(named.title, "未整理 1");
        assert!(named.temporary_draft && named.draft_visible);
        assert!(named.title_locked && named.proposed_title.is_none());
        assert_eq!(get_document(&db, &second.id).unwrap().title, "未整理 2");
        assert!(!store_proposed_title_at(&root, &first.id, "第一篇", "过时结果").unwrap());
        let tx = db.transaction().unwrap();
        for entry in receipt {
            undo_title_in_transaction(&tx, &entry).unwrap();
        }
        tx.commit().unwrap();
        let restored = get_document(&db, &first.id).unwrap();
        assert_eq!(restored.title, first.title);
        assert_eq!(restored.proposed_title.as_deref(), Some("备选标题"));
        assert!(restored.temporary_draft);
        name_folder_documents_at(&root, "inbox", vec![version(&restored, 0)], true, false).unwrap();
        let dated = get_document(&db, &first.id).unwrap();
        assert!(dated.temporary_draft && dated.title_locked && dated.title != named.title);
    }

    #[test]
    fn adopting_proposals_renames_only_current_ones_and_undoes_as_one_batch() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("vault");
        initialize_vault_at(&root).unwrap();
        let fresh = create_document_at(&root, "春天的笔记").unwrap();
        let edited = create_document_at(&root, "旧正文").unwrap();
        let stale = create_document_at(&root, "夏天的笔记").unwrap();
        let none = create_document_at(&root, "没有拟题").unwrap();
        assert!(store_proposed_title_at(&root, &fresh.id, "春天的笔记", "春天").unwrap());
        assert!(store_proposed_title_at(&root, &edited.id, "旧正文", "旧拟题").unwrap());
        assert!(store_proposed_title_at(&root, &stale.id, "夏天的笔记", "夏天").unwrap());
        let mut db = open_database(&root).unwrap();
        db.execute(
            "UPDATE documents SET body='新正文', content_hash='changed' WHERE id=?1",
            [&edited.id],
        )
        .unwrap();
        let version = |doc: &StoredDocument, offset: i64| CheckedTrashDocumentVersion {
            document_id: doc.id.clone(),
            expected_updated_at: doc.updated_at + offset,
        };
        let receipt = adopt_proposed_titles_at(
            &root,
            vec![
                version(&fresh, 0),
                version(&fresh, 0),
                version(&edited, 0),
                version(&stale, -1),
                version(&none, 0),
            ],
        )
        .unwrap();
        assert_eq!(receipt.len(), 1);
        let adopted = get_document(&db, &fresh.id).unwrap();
        assert_eq!(adopted.title, "春天");
        assert_eq!(
            (adopted.title_origin.as_str(), adopted.title_locked),
            ("ai", false)
        );
        for other in [&edited, &stale, &none] {
            assert_eq!(get_document(&db, &other.id).unwrap().title, other.title);
        }
        let tx = db.transaction().unwrap();
        for entry in receipt {
            undo_title_in_transaction(&tx, &entry).unwrap();
        }
        tx.commit().unwrap();
        let restored = get_document(&db, &fresh.id).unwrap();
        assert_eq!(restored.title, fresh.title);
        assert_eq!(restored.proposed_title.as_deref(), Some("春天"));
        assert!(adopt_proposed_titles_at(&root, vec![]).is_err());
    }

    #[test]
    fn empty_list_excludes_explicitly_retained_or_previously_edited_documents() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("vault");
        initialize_vault_at(&root).unwrap();
        let empty = create_document_at(&root, "").unwrap();
        let kept = create_document_at(&root, "").unwrap();
        let edited = create_document_at(&root, "先前的正文").unwrap();
        draft_lifecycle::retain_document_at(&root, &kept.id).unwrap();
        let mut db = open_database(&root).unwrap();
        let tx = db.transaction().unwrap();
        insert_revision(&tx, &edited.id, "before_trash", now_millis().unwrap()).unwrap();
        tx.execute("UPDATE documents SET body='' WHERE id=?1", [&edited.id])
            .unwrap();
        tx.commit().unwrap();
        let mut query = db.prepare(EMPTY_DOCS).unwrap();
        let ids = query
            .query_map(["inbox"], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(ids, vec![empty.id]);
    }
}

#[tauri::command]
pub fn system_idle_seconds() -> u32 {
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            System::SystemInformation::GetTickCount,
            UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO},
        };
        let mut info = LASTINPUTINFO {
            cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
            dwTime: 0,
        };
        // LASTINPUTINFO and GetTickCount use the same wrapping millisecond clock.
        if unsafe { GetLastInputInfo(&mut info) } != 0 {
            return unsafe { GetTickCount() }.wrapping_sub(info.dwTime) / 1000;
        }
    }
    0
}
