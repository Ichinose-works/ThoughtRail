//! First-session drafts: explicit state, authoritative open-document leases and
//! successful-close decisions. No startup deletion and no library-wide cleanup.
use super::*;
use std::sync::OnceLock;

pub(super) const NUMBER_MIGRATION: &str = "
CREATE TABLE reusable_blank_numbers (number INTEGER PRIMARY KEY CHECK(number > 0));
CREATE TRIGGER reserve_imported_blank_title AFTER INSERT ON documents
WHEN NEW.title LIKE '无标题 %'
BEGIN
    DELETE FROM reusable_blank_numbers
    WHERE number = CAST(substr(NEW.title, 5) AS INTEGER) AND NEW.title = ('无标题 ' || number);
END;
CREATE TRIGGER reserve_renamed_blank_title AFTER UPDATE OF title ON documents
WHEN OLD.title != NEW.title AND NEW.title LIKE '无标题 %'
BEGIN
    DELETE FROM reusable_blank_numbers
    WHERE number = CAST(substr(NEW.title, 5) AS INTEGER) AND NEW.title = ('无标题 ' || number);
END;
";

/// The caller owns the immediate creation transaction. Only the first-close
/// deletion path can put a number back; gaps in old sequences have no provenance.
pub(super) fn allocate_number(tx: &Transaction<'_>) -> Result<i64, String> {
    let reused: Option<i64> = tx.query_row(
        "SELECT min(number) FROM reusable_blank_numbers r
         WHERE NOT EXISTS (SELECT 1 FROM documents d
             WHERE d.blank_draft_number = r.number OR d.title = ('无标题 ' || r.number))",
        [], |row| row.get(0),
    ).map_err(|e| format!("无法检查可复用编号：{e}"))?;
    if let Some(number) = reused {
        tx.execute("DELETE FROM reusable_blank_numbers WHERE number = ?1", [number])
            .map_err(|e| format!("无法使用已归还编号：{e}"))?;
        return Ok(number);
    }
    let mut number: i64 = tx.query_row(
        "SELECT next_number FROM blank_draft_sequence WHERE singleton_id = 1",
        [], |row| row.get(0),
    ).map_err(|e| format!("无法读取新建想法编号：{e}"))?;
    loop {
        let next = number.checked_add(1).ok_or("新建想法编号已达到上限")?;
        let occupied: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM documents WHERE blank_draft_number = ?1 OR title = ('无标题 ' || ?1))",
            [number], |row| row.get(0),
        ).map_err(|e| format!("无法核对新建想法编号：{e}"))?;
        if !occupied {
            tx.execute("UPDATE blank_draft_sequence SET next_number = ?1 WHERE singleton_id = 1", [next])
                .map_err(|e| format!("无法分配新建想法编号：{e}"))?;
            return Ok(number);
        }
        number = next;
    }
}

pub(super) const MIGRATION_23: &str = r#"
ALTER TABLE documents ADD COLUMN draft_session TEXT NOT NULL DEFAULT '';
ALTER TABLE documents ADD COLUMN draft_closed INTEGER NOT NULL DEFAULT 1 CHECK(draft_closed IN (0, 1));
ALTER TABLE documents ADD COLUMN draft_visible INTEGER NOT NULL DEFAULT 1 CHECK(draft_visible IN (0, 1));
UPDATE documents SET blank_draft_recyclable = 0;
CREATE TRIGGER reveal_protected_draft AFTER UPDATE OF blank_draft_recyclable ON documents
WHEN OLD.blank_draft_recyclable = 1 AND NEW.blank_draft_recyclable = 0
BEGIN UPDATE documents SET draft_visible = 1 WHERE id = NEW.id; END;
CREATE INDEX documents_first_session_idx ON documents(draft_session) WHERE draft_closed = 0;
"#;

// Keep the first editing session and protection from empty-draft cleanup independent.
// Existing documents retain their recorded state when upgrading.
pub(super) const NAMED_DRAFT_MIGRATION: &str = "
DROP TRIGGER blank_draft_metadata_operation;
CREATE TRIGGER blank_draft_metadata_operation
AFTER UPDATE OF folder_id, status, document_type, type_locked, series_name, series_locked ON documents
WHEN OLD.blank_draft_recyclable = 1
BEGIN UPDATE documents SET blank_draft_recyclable = 0 WHERE id = NEW.id; END;
CREATE TRIGGER protect_named_first_session_draft
AFTER UPDATE OF title, title_origin, title_locked ON documents
WHEN OLD.blank_draft_recyclable = 1 AND OLD.draft_closed = 0
BEGIN UPDATE documents SET cleanup_protected = 1, draft_visible = 1 WHERE id = NEW.id; END;
";

pub(super) fn session_id() -> &'static str {
    static SESSION: OnceLock<String> = OnceLock::new();
    SESSION.get_or_init(|| Uuid::now_v7().to_string())
}

pub(super) fn protect_abandoned_sessions(connection: &Connection) -> Result<(), String> {
    connection
        .execute(
            "UPDATE documents SET draft_closed = 1, blank_draft_recyclable = 0, draft_visible = 1 \
         WHERE draft_closed = 0 AND draft_session != ?1",
            [session_id()],
        )
        .map_err(|error| {
            crate::diagnostics::sqlite_error("library.draft_protection", &error);
            format!("无法保护上次未正常关闭的草稿：{error}")
        })?;
    Ok(())
}

pub(super) fn retain_document_at(root: &Path, id: &str) -> Result<StoredDocument, String> {
    Uuid::parse_str(id).map_err(|_| "文档 UUID 无效".to_string())?;
    crate::storage::ensure_vault_ready_at(root)?;
    let mut connection = open_database(root)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始保留文档：{error}"))?;
    let document = get_document(&transaction, id)?;
    if document.status == "trashed" {
        return Err("文档已在回收站，不能保留为临时文档".into());
    }
    // Explicit keeping is not a close, title edit or body revision.
    transaction
        .execute(
            "UPDATE documents SET blank_draft_recyclable = 0, draft_visible = 1, cleanup_protected = 1 WHERE id = ?1",
            [id],
        )
        .map_err(|error| format!("无法保留文档：{error}"))?;
    let retained = get_document(&transaction, id)?;
    transaction
        .commit()
        .map_err(|error| format!("无法完成保留文档：{error}"))?;
    Ok(retained)
}

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloseReceipt {
    pub(super) deleted_ids: Vec<String>,
    warnings: Vec<String>,
}

/// All decisions and association/history deletion are committed atomically.
/// `allow_delete = false` represents conservative navigation/explicit keeping.
pub(crate) fn finish_documents_at(
    root: &Path,
    ids: &HashSet<String>,
    others: &HashSet<String>,
    allow_delete: bool,
) -> Result<CloseReceipt, String> {
    let empty = HashSet::new();
    finish_documents_checked_at(
        root,
        ids,
        others,
        if allow_delete { ids } else { &empty },
        &empty,
        false,
    )
}

/// Validate the replacement inside the same transaction as the close decision.
/// No missing/trashed target can reveal or delete the document being left.
fn finish_documents_checked_at(
    root: &Path,
    ids: &HashSet<String>,
    others: &HashSet<String>,
    deletable_ids: &HashSet<String>,
    required_ids: &HashSet<String>,
    only_empty_draft: bool,
) -> Result<CloseReceipt, String> {
    crate::storage::ensure_vault_ready_at(root)?;
    let resource_gate = crate::resource_maintenance::gate(root)?;
    let _resources = resource_gate.write().map_err(|_| "无法锁定关闭资源维护")?;
    let mut connection = open_database(root)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始文档关闭事务：{error}"))?;
    for id in required_ids {
        let document = get_document(&transaction, id)?;
        if document.status == "trashed" {
            return Err("目标文档已在回收站，当前文档保持打开".to_string());
        }
    }
    let mut pending_cleanup = Vec::new();
    for id in ids {
        Uuid::parse_str(id).map_err(|_| "文档 UUID 无效".to_string())?;
        // Closing one lease is not the end of this document's first session.
        // Another formal editor (or failed-close protection) owns the decision.
        if others.contains(id) {
            continue;
        }
        let state = transaction
            .query_row(
                "SELECT body, status, blank_draft_recyclable = 1 AND draft_closed = 0 \
             AND cleanup_protected = 0 AND draft_session = ?2 AND title = ('无标题 ' || blank_draft_number) \
             AND title_origin = 'temporary' AND title_locked = 0 \
             FROM documents WHERE id = ?1",
                params![id, session_id()],
                |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, bool>(2)?,
                    ))
                },
            )
            .optional()
            .map_err(|error| format!("无法检查首次草稿：{error}"))?;
        let Some((body, status, eligible)) = state else {
            continue;
        };
        if deletable_ids.contains(id) && eligible && status != "trashed" && body.trim().is_empty() {
            transaction.execute(
                "INSERT INTO reusable_blank_numbers(number)
                 SELECT blank_draft_number FROM documents
                 WHERE id = ?1 AND draft_visible = 0 AND body = '' AND blank_draft_number IS NOT NULL",
                [id],
            ).map_err(|e| format!("无法归还临时空稿编号：{e}"))?;
            let pending = delete_document_in_transaction(&transaction, root, id, &status)?;
            pending_cleanup.push((id.clone(), pending));
        } else if !only_empty_draft {
            transaction.execute(
                "UPDATE documents SET draft_closed = 1, blank_draft_recyclable = 0, draft_visible = 1 WHERE id = ?1",
                [id],
            ).map_err(|error| format!("无法保留首次关闭的文档：{error}"))?;
        }
    }
    transaction
        .commit()
        .map_err(|error| format!("无法完成文档关闭：{error}"))?;
    let mut receipt = CloseReceipt::default();
    for (id, pending) in pending_cleanup {
        let result = cleanup_deleted_document(&id, pending);
        receipt.deleted_ids.push(id);
        if let Some(warning) = result.asset_cleanup_warning {
            receipt.warnings.push(warning);
        }
    }
    #[cfg(not(test))]
    if !receipt.deleted_ids.is_empty() {
        crate::resource_maintenance::schedule_cleanup(root);
    }
    Ok(receipt)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OpenDocumentsInput {
    document_ids: Vec<String>,
    #[serde(default)]
    temporary_preview_ids: Vec<String>,
    sequence: u64,
    #[serde(default)]
    closing_document_id: Option<String>,
    #[serde(default)]
    discard: bool,
}

#[tauri::command]
pub(crate) async fn register_open_documents(
    window: WebviewWindow,
    input: OpenDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<CloseReceipt, String> {
    let worker = window.clone();
    crate::diagnostics::blocking_request(
        window,
        "register_open_documents",
        diagnostic,
        move |root| {
            let receipt = register_documents_checked(
                &worker.state::<LibraryRegistry>(),
                worker.label(),
                input,
                Some(&root),
            )?;
            crate::window_sessions::workspaces::registered_workspace(worker.app_handle(), worker.label());
            Ok(receipt)
        },
    )
    .await
}

#[cfg(test)]
fn register_documents(
    registry: &LibraryRegistry,
    label: &str,
    input: OpenDocumentsInput,
) -> Result<CloseReceipt, String> {
    register_documents_checked(registry, label, input, None)
}
fn register_documents_checked(
    registry: &LibraryRegistry,
    label: &str,
    input: OpenDocumentsInput,
    expected_root: Option<&Path>,
) -> Result<CloseReceipt, String> {
    // Bounds protect IPC; this is the opened range, never a body-bearing payload.
    if input.document_ids.len() > 100_000 || input.temporary_preview_ids.len() > 100_000 {
        return Err("打开文档登记过大".to_string());
    }
    for id in &input.document_ids {
        Uuid::parse_str(id).map_err(|_| "文档 UUID 无效".to_string())?;
    }
    registry.with_document_window(label, |root, state, others, unknown_peer| {
        if expected_root.is_some_and(|expected| expected != root) {
            return Err("文档登记期间窗口绑定已经变化".into());
        }
        crate::diagnostics::library(root);
        if state.staged_close.is_some() {
            return Err("窗口正在安全关闭".to_string());
        }
        if input.sequence <= state.sequence {
            return Ok(CloseReceipt::default());
        }
        let next: HashSet<_> = input.document_ids.into_iter().collect();
        let previews: HashSet<_> = input.temporary_preview_ids.into_iter().collect();
        if !previews.is_subset(&next) {
            return Err("临时预览必须属于本窗口登记的文档".to_string());
        }
        // An existing formal tab/range cannot be downgraded to a temporary peek.
        let previews: HashSet<_> = previews
            .into_iter()
            .filter(|id| !state.ids.contains(id) || state.temporary_preview_ids.contains(id))
            .collect();
        let removed: HashSet<_> = state
            .ids
            .difference(&next)
            .filter(|id| !state.temporary_preview_ids.contains(*id))
            .cloned()
            .collect();
        let mut deletable = HashSet::new();
        if let Some(id) = input.closing_document_id {
            if !removed.contains(&id) || next.is_empty() {
                return Err("正式导航必须替换一个已登记的当前文档".to_string());
            }
            if input.discard && !unknown_peer {
                deletable.insert(id);
            }
        }
        let deferred = if unknown_peer {
            others.union(&removed).cloned().collect()
        } else {
            others.clone()
        };
        let receipt =
            finish_documents_checked_at(root, &removed, &deferred, &deletable, &next, false)?;
        state.ids = next;
        state.temporary_preview_ids = previews;
        state.sequence = input.sequence;
        Ok(receipt)
    })
}

#[tauri::command]
pub(crate) async fn stage_document_window_close(
    window: WebviewWindow,
    discard: bool,
) -> Result<(), String> {
    window
        .state::<LibraryRegistry>()
        .with_document_window(window.label(), |_, state, _, _| {
            state.staged_close = Some(discard);
            Ok(())
        })
}

#[tauri::command]
pub(crate) async fn cancel_document_window_close(window: WebviewWindow) -> Result<(), String> {
    window
        .state::<LibraryRegistry>()
        .with_document_window(window.label(), |_, state, _, _| {
            state.staged_close = None;
            Ok(())
        })
}

pub(crate) fn complete_destroyed_window(app: &tauri::AppHandle, label: &str) -> Result<(), String> {
    let registry = app.state::<LibraryRegistry>();
    if !registry.has_window_binding(label)? {
        return Ok(());
    }
    let result = finish_destroyed_window(&registry, label);
    match result {
        Ok(receipt) => {
            for warning in receipt.warnings {
                eprintln!("{warning}");
            }
            if let Err(error) = crate::windowing::broadcast_library_refresh(app, label) {
                eprintln!("{error}");
            }
            Ok(())
        }
        Err(error) => {
            // Keep after a failed post-destruction transaction, including if this
            // library is opened again in this process. Next process protects by session ID.
            let _ = registry.retain_failed_document_close(label);
            eprintln!("关闭后的草稿处理失败，文档保留：{error}");
            Err(error)
        }
    }
}

fn finish_destroyed_window(
    registry: &LibraryRegistry,
    label: &str,
) -> Result<CloseReceipt, String> {
    let (receipt, interrupted) =
        registry.with_document_window(label, |root, state, others, unknown_peer| {
            crate::diagnostics::library(root);
            // Unstaged destruction is not a successful close. Keep its leases as
            // conservative guards until the next process protects abandoned sessions.
            let Some(discard) = state.staged_close else {
                return Ok((CloseReceipt::default(), true));
            };
            let closing: HashSet<_> = state
                .ids
                .difference(&state.temporary_preview_ids)
                .cloned()
                .collect();
            let deferred = if unknown_peer {
                others.union(&closing).cloned().collect()
            } else {
                others.clone()
            };
            let receipt = finish_documents_at(root, &closing, &deferred, discard)?;
            state.ids.clear();
            state.temporary_preview_ids.clear();
            state.staged_close = None;
            Ok((receipt, false))
        })?;
    if interrupted {
        registry.retain_failed_document_close(label)?;
    }
    Ok(receipt)
}

#[tauri::command]
pub(crate) async fn close_document_tab(
    window: WebviewWindow,
    document_id: String,
    discard: bool,
    only_empty_draft: Option<bool>,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<CloseReceipt, String> {
    let worker = window.clone();
    crate::diagnostics::blocking_request(window, "close_document_tab", diagnostic, move |root| {
        close_tab_at(
            &worker.state::<LibraryRegistry>(),
            worker.label(),
            document_id,
            discard,
            only_empty_draft.unwrap_or(false),
            Some(&root),
        )
    })
    .await
}

#[cfg(test)]
fn close_tab(
    registry: &LibraryRegistry,
    label: &str,
    document_id: String,
    discard: bool,
) -> Result<CloseReceipt, String> {
    close_tab_checked(registry, label, document_id, discard, false)
}

#[cfg(test)]
fn close_tab_checked(
    registry: &LibraryRegistry,
    label: &str,
    document_id: String,
    discard: bool,
    only_empty_draft: bool,
) -> Result<CloseReceipt, String> {
    close_tab_at(
        registry,
        label,
        document_id,
        discard,
        only_empty_draft,
        None,
    )
}
fn close_tab_at(
    registry: &LibraryRegistry,
    label: &str,
    document_id: String,
    discard: bool,
    only_empty_draft: bool,
    expected_root: Option<&Path>,
) -> Result<CloseReceipt, String> {
    registry.with_document_window(label, |root, state, others, unknown_peer| {
        if expected_root.is_some_and(|expected| expected != root) {
            return Err("关闭标签期间窗口绑定已经变化".into());
        }
        crate::diagnostics::library(root);
        if state.staged_close.is_some()
            || !state.ids.contains(&document_id)
            || state.temporary_preview_ids.contains(&document_id)
        {
            return Err("文档标签未登记或窗口正在关闭".to_string());
        }
        let closing = HashSet::from([document_id.clone()]);
        let empty = HashSet::new();
        let deferred = if unknown_peer {
            others.union(&closing).cloned().collect()
        } else {
            others.clone()
        };
        let receipt = finish_documents_checked_at(
            root,
            &closing,
            &deferred,
            if discard && !unknown_peer {
                &closing
            } else {
                &empty
            },
            &empty,
            only_empty_draft,
        )?;
        if !only_empty_draft || receipt.deleted_ids.contains(&document_id) {
            state.ids.remove(&document_id);
        }
        Ok(receipt)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    #[ignore = "creates a retained, isolated library for native acceptance"]
    fn prepare_native_acceptance_library() {
        let directory = tempfile::Builder::new()
            .prefix("ThoughtRail-M11-")
            .tempdir()
            .unwrap()
            .keep();
        let root = directory.join("维护验收.idea-vault");
        let initial = create_document_at(&root, "维护验收正文\n```单行注释```\n```多行\n注释结束```\n后续普通正文\n“引号内容应为普通排版”\n行一\n行二").unwrap();
        finish(&root, &initial.id, false);
        println!("M11_NATIVE_LIBRARY={}", root.display());
    }

    #[test]
    #[ignore = "creates a retained isolated library only when explicitly requested"]
    fn prepare_m12_native_acceptance_library() {
        let directory = tempfile::Builder::new()
            .prefix("ThoughtRail-M12-")
            .tempdir()
            .unwrap()
            .keep();
        let root = directory.join("维护验证.idea-vault");
        for index in 1..=6 {
            let body = format!(
                "维护样本 {index}\n{}",
                "中文输入、English words 123，保存和导航检查。\n".repeat(60)
            );
            let document = create_document_at(&root, &body).unwrap();
            finish(&root, &document.id, false);
        }
        println!("M12_NATIVE_LIBRARY={}", root.display());
    }

    #[test]
    #[ignore = "creates a retained isolated image library only for explicit native acceptance"]
    fn prepare_m12_image_acceptance_library() {
        use base64::Engine;
        let bytes = std::fs::read(
            std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("target/m12-evidence/图片验收.png"),
        )
        .unwrap();
        let directory = tempfile::Builder::new()
            .prefix("ThoughtRail-M12-images-")
            .tempdir()
            .unwrap()
            .keep();
        let root = directory.join("图片验收.idea-vault");
        let asset = crate::asset::import_image_asset_for_test(
            &root,
            &base64::engine::general_purpose::STANDARD.encode(bytes),
            "图片验收.png",
        )
        .unwrap();
        let mut body = (1..=3).map(|i| format!("图片段落 {i}\n![纵向验收图](thoughtrail-asset://{})\n第 {i} 张图后的定位文字。\n", asset.id)).collect::<Vec<_>>().join("\n");
        body.push_str(&format!(
            "\n{}",
            (1..=45)
                .map(|i| format!("后续正文 {i}：保留编辑位置和内容。\n"))
                .collect::<String>()
        ));
        let document = create_document_at(&root, &body).unwrap();
        finish(&root, &document.id, false);
        let second = create_document_at(&root, "切换文档用的独立样本，正文应保持不变。").unwrap();
        finish(&root, &second.id, false);
        println!("M12_IMAGE_LIBRARY={}", root.display());
    }

    fn ids(id: &str) -> HashSet<String> {
        HashSet::from([id.to_string()])
    }
    fn save(root: &Path, id: &str, body: &str) {
        save_document_at(
            root,
            &SaveDocumentInput {
                id: id.into(),
                body: body.into(),
            },
        )
        .unwrap();
    }
    fn finish(root: &Path, id: &str, discard: bool) -> CloseReceipt {
        finish_documents_at(root, &ids(id), &HashSet::new(), discard).unwrap()
    }
    fn exists(root: &Path, id: &str) -> bool {
        get_document(&open_database(root).unwrap(), id).is_ok()
    }
    fn register(registry: &LibraryRegistry, label: &str, id: &str, sequence: u64) {
        register_documents(
            registry,
            label,
            OpenDocumentsInput {
                document_ids: vec![id.into()],
                sequence,
                ..OpenDocumentsInput::default()
            },
        )
        .unwrap();
    }
    fn stage(registry: &LibraryRegistry, label: &str, discard: Option<bool>) {
        registry
            .with_document_window(label, |_, state, _, _| {
                state.staged_close = discard;
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn first_blank_close_deletes_only_its_document_and_all_its_history() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let draft = create_document_at(root, "").unwrap();
        let untouched = create_document_at(root, "").unwrap();
        save(root, &draft.id, "输入后清空");
        save(root, &draft.id, " \n\t\u{3000}");
        let mut connection = open_database(root).unwrap();
        let transaction = connection.transaction().unwrap();
        insert_revision(&transaction, &draft.id, "manual", now_millis().unwrap()).unwrap();
        transaction.commit().unwrap();
        assert!(!list_revisions_at(root, &draft.id).unwrap().is_empty());
        assert_eq!(
            finish(root, &draft.id, true).deleted_ids,
            vec![draft.id.clone()]
        );
        assert!(!exists(root, &draft.id));
        assert!(exists(root, &untouched.id));
        assert!(list_revisions_at(root, &draft.id).unwrap().is_empty());
        assert!(list_trashed_documents_at(root).unwrap().is_empty());
        assert_eq!(finish(root, &untouched.id, true).deleted_ids.len(), 1);
    }

    #[test]
    fn explicit_keep_is_persistent_without_faking_close_title_or_history() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let draft = create_document_at(root, "").unwrap();
        let retained = retain_document_at(root, &draft.id).unwrap();
        assert!(retained.draft_visible);
        assert!(!retained.temporary_draft);
        assert_eq!(retained.title, draft.title);
        assert_eq!(retained.updated_at, draft.updated_at);
        let connection = open_database(root).unwrap();
        let state: (bool, bool) = connection
            .query_row(
                "SELECT draft_closed, title_locked FROM documents WHERE id = ?1",
                [&draft.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(state, (false, false));
        assert!(list_revisions_at(root, &draft.id).unwrap().is_empty());
        assert!(!retain_document_at(root, &draft.id).unwrap().temporary_draft);
        assert!(finish(root, &draft.id, true).deleted_ids.is_empty());
        trash_document_at(root, &draft.id).unwrap();
        assert!(retain_document_at(root, &draft.id).is_err());
    }

    #[test]
    fn last_close_keeps_content_or_disabled_cleanup_but_peers_only_defer() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        for reason in ["content", "disabled", "peer"] {
            let draft = create_document_at(root, "").unwrap();
            if reason == "content" {
                save(root, &draft.id, "保留");
            }
            let peers = if reason == "peer" {
                ids(&draft.id)
            } else {
                HashSet::new()
            };
            assert!(
                finish_documents_at(root, &ids(&draft.id), &peers, reason != "disabled")
                    .unwrap()
                    .deleted_ids
                    .is_empty()
            );
            let current = get_document(&open_database(root).unwrap(), &draft.id).unwrap();
            assert_eq!(current.temporary_draft, reason == "peer");
            save(root, &draft.id, "");
            if reason == "peer" {
                assert_eq!(finish(root, &draft.id, true).deleted_ids, vec![draft.id]);
                continue;
            }
            assert!(finish(root, &draft.id, true).deleted_ids.is_empty());
            let kept = get_document(&open_database(root).unwrap(), &draft.id).unwrap();
            assert!(kept.draft_visible);
        }
    }

    #[test]
    fn visibility_is_explicit_sticky_and_used_by_authoritative_counts() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let draft = create_document_at(root, "").unwrap();
        assert!(!draft.draft_visible);
        assert_eq!(initialize_vault_at(root).unwrap().document_count, 0);
        let snapshot = aggregate_snapshot_at(root).unwrap();
        assert_eq!(
            snapshot
                .folders
                .iter()
                .map(|folder| folder.direct_document_count)
                .sum::<i64>(),
            0
        );
        // A first edit and clear can reach the save boundary with the original empty hash.
        save(root, &draft.id, "");
        assert!(
            get_document(&open_database(root).unwrap(), &draft.id)
                .unwrap()
                .draft_visible
        );
        assert_eq!(initialize_vault_at(root).unwrap().document_count, 1);
        assert_eq!(
            aggregate_snapshot_at(root)
                .unwrap()
                .folders
                .iter()
                .map(|folder| folder.direct_document_count)
                .sum::<i64>(),
            1
        );
        finish(root, &draft.id, true);
        assert_eq!(
            aggregate_snapshot_at(root)
                .unwrap()
                .folders
                .iter()
                .map(|folder| folder.direct_document_count)
                .sum::<i64>(),
            0
        );
    }

    #[test]
    fn abnormal_session_is_revealed_and_protected_without_deletion() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let draft = create_document_at(root, "").unwrap();
        open_database(root)
            .unwrap()
            .execute(
                "UPDATE documents SET draft_session = 'previous-process' WHERE id = ?1",
                [&draft.id],
            )
            .unwrap();
        initialize_vault_at(root).unwrap();
        assert!(
            get_document(&open_database(root).unwrap(), &draft.id)
                .unwrap()
                .draft_visible
        );
        assert!(finish(root, &draft.id, true).deleted_ids.is_empty());
    }

    #[test]
    fn deletion_failure_rolls_back_history_visibility_and_first_close() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let draft = create_document_at(root, "").unwrap();
        let connection = open_database(root).unwrap();
        connection.execute_batch("CREATE TRIGGER fail_close BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'test failure'); END;").unwrap();
        assert!(finish_documents_at(root, &ids(&draft.id), &HashSet::new(), true).is_err());
        let first_closed: bool = connection
            .query_row(
                "SELECT draft_closed FROM documents WHERE id = ?1",
                [&draft.id],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!first_closed);
        assert!(exists(root, &draft.id));
        connection
            .execute_batch("DROP TRIGGER fail_close;")
            .unwrap();
        assert_eq!(finish(root, &draft.id, true).deleted_ids.len(), 1);
    }

    #[test]
    fn staged_destroy_cancel_tab_close_and_peer_protection_share_the_registry() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let child_id = Uuid::now_v7().to_string();
        let child = format!("workspace-{child_id}");
        registry.inherit_window("main", &child, &child_id).unwrap();
        let shared = create_document_at(root, "").unwrap();
        register(&registry, "main", &shared.id, 1);
        register(&registry, &child, &shared.id, 1);
        stage(&registry, "main", Some(true));
        assert!(
            exists(root, &shared.id),
            "staging is not successful destruction"
        );
        stage(&registry, "main", None);
        assert!(close_tab(&registry, "main", shared.id.clone(), true)
            .unwrap()
            .deleted_ids
            .is_empty());
        assert!(
            get_document(&open_database(root).unwrap(), &shared.id)
                .unwrap()
                .temporary_draft
        );
        assert_eq!(
            close_tab(&registry, &child, shared.id.clone(), true)
                .unwrap()
                .deleted_ids,
            vec![shared.id.clone()]
        );
        registry.release_window(&child).unwrap();
        let fresh = create_document_at(root, "").unwrap();
        register(&registry, "main", &fresh.id, 2);
        // An older IPC snapshot cannot release or replace the newer lease.
        register(&registry, "main", &shared.id, 1);
        stage(&registry, "main", Some(true));
        assert_eq!(
            finish_destroyed_window(&registry, "main")
                .unwrap()
                .deleted_ids,
            vec![fresh.id.clone()]
        );
        assert!(!exists(root, &shared.id));
    }

    #[test]
    fn unknown_peer_and_navigation_are_keep_only() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let child_id = Uuid::now_v7().to_string();
        let child = format!("workspace-{child_id}");
        registry.inherit_window("main", &child, &child_id).unwrap();
        let first = create_document_at(root, "").unwrap();
        register(&registry, "main", &first.id, 1);
        assert!(close_tab(&registry, "main", first.id.clone(), true)
            .unwrap()
            .deleted_ids
            .is_empty());
        registry.release_window(&child).unwrap();
        let second = create_document_at(root, "").unwrap();
        register(&registry, "main", &second.id, 2);
        register(&registry, "main", &first.id, 3); // Navigation away permanently keeps second.
        assert!(finish(root, &second.id, true).deleted_ids.is_empty());
        assert!(finish_destroyed_window(&registry, "main")
            .unwrap()
            .deleted_ids
            .is_empty());
    }

    #[test]
    fn ten_fixed_tabs_only_reveal_the_edited_draft_and_close_independently() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let mut opened = Vec::new();
        for sequence in 1..=10 {
            opened.push(create_document_at(root, "").unwrap().id);
            register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: opened.clone(),
                    sequence,
                    ..OpenDocumentsInput::default()
                },
            )
            .unwrap();
        }
        save(root, &opened[9], "仅最后一个标签输入");
        // Tab switching and background registration keep the complete open set.
        for sequence in 11..=14 {
            register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: opened.iter().rev().cloned().collect(),
                    sequence,
                    ..OpenDocumentsInput::default()
                },
            )
            .unwrap();
        }
        let connection = open_database(root).unwrap();
        for (index, id) in opened.iter().enumerate() {
            let state: (bool, bool, bool) = connection.query_row(
                "SELECT draft_visible, draft_closed, blank_draft_recyclable FROM documents WHERE id = ?1",
                [id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            ).unwrap();
            assert_eq!(state, (index == 9, false, true));
        }
        // Cancelling a staged close changes no persisted eligibility.
        stage(&registry, "main", Some(true));
        stage(&registry, "main", None);
        for id in &opened[..5] {
            assert_eq!(
                close_tab(&registry, "main", id.clone(), true)
                    .unwrap()
                    .deleted_ids,
                vec![id.clone()]
            );
        }
        stage(&registry, "main", Some(true));
        let receipt = finish_destroyed_window(&registry, "main").unwrap();
        assert_eq!(receipt.deleted_ids.len(), 4);
        for id in &opened[..9] {
            assert!(!exists(root, id));
        }
        assert!(exists(root, &opened[9]));
        save(root, &opened[9], "");
        assert!(finish(root, &opened[9], true).deleted_ids.is_empty());
    }

    #[test]
    fn formal_navigation_deletes_only_the_replaced_first_blank_draft() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let source = create_document_at(root, "").unwrap();
        let target = create_document_at(root, "目标正文").unwrap();
        let untouched = create_document_at(root, "").unwrap();
        save(root, &source.id, "正文输入");
        save(root, &source.id, "");
        register(&registry, "main", &source.id, 1);
        let receipt = register_documents(
            &registry,
            "main",
            OpenDocumentsInput {
                document_ids: vec![target.id.clone()],
                sequence: 2,
                closing_document_id: Some(source.id.clone()),
                discard: true,
                ..OpenDocumentsInput::default()
            },
        )
        .unwrap();
        assert_eq!(receipt.deleted_ids, vec![source.id.clone()]);
        assert!(!exists(root, &source.id));
        assert!(list_revisions_at(root, &source.id).unwrap().is_empty());
        assert!(list_trashed_documents_at(root).unwrap().is_empty());
        assert!(
            get_document(&open_database(root).unwrap(), &untouched.id)
                .unwrap()
                .temporary_draft
        );
        assert!(
            !get_document(&open_database(root).unwrap(), &untouched.id)
                .unwrap()
                .draft_visible
        );
        assert_eq!(
            get_document(&open_database(root).unwrap(), &target.id)
                .unwrap()
                .body,
            "目标正文"
        );
    }

    #[test]
    fn navigation_failure_is_atomic_for_trashed_targets_and_close_write_errors() {
        for failure in ["trashed", "write"] {
            let directory = tempdir().unwrap();
            let root = directory.path();
            let info = initialize_vault_at(root).unwrap();
            let registry = LibraryRegistry::default();
            registry
                .bind_window("main", root, &info.vault_id, "测试")
                .unwrap();
            let source = create_document_at(root, "").unwrap();
            let target = create_document_at(root, "目标").unwrap();
            register(&registry, "main", &source.id, 1);
            let connection = open_database(root).unwrap();
            if failure == "trashed" {
                connection
                    .execute(
                        "UPDATE documents SET status = 'trashed' WHERE id = ?1",
                        [&target.id],
                    )
                    .unwrap();
            } else {
                connection.execute_batch("CREATE TRIGGER fail_navigation BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'injected failure'); END;").unwrap();
            }
            assert!(register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: vec![target.id.clone()],
                    sequence: 2,
                    closing_document_id: Some(source.id.clone()),
                    discard: true,
                    ..OpenDocumentsInput::default()
                }
            )
            .is_err());
            let original = get_document(&connection, &source.id).unwrap();
            assert!(original.temporary_draft);
            assert!(!original.draft_visible);
            assert!(
                close_tab(&registry, "main", target.id.clone(), true).is_err(),
                "target must not be registered on failure"
            );
        }
    }

    #[test]
    fn navigation_only_finishes_a_draft_when_no_formal_peer_remains() {
        for reason in ["content", "disabled", "peer"] {
            let directory = tempdir().unwrap();
            let root = directory.path();
            let info = initialize_vault_at(root).unwrap();
            let registry = LibraryRegistry::default();
            registry
                .bind_window("main", root, &info.vault_id, "测试")
                .unwrap();
            let source = create_document_at(root, "").unwrap();
            let target = create_document_at(root, "目标").unwrap();
            register(&registry, "main", &source.id, 1);
            if reason == "content" {
                save(root, &source.id, "保留正文");
            }
            if reason == "peer" {
                let window_id = Uuid::now_v7().to_string();
                let label = format!("workspace-{window_id}");
                registry.inherit_window("main", &label, &window_id).unwrap();
                register(&registry, &label, &source.id, 1);
            }
            let receipt = register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: vec![target.id.clone()],
                    sequence: 2,
                    closing_document_id: Some(source.id.clone()),
                    discard: reason != "disabled",
                    ..OpenDocumentsInput::default()
                },
            )
            .unwrap();
            assert!(receipt.deleted_ids.is_empty());
            let kept = get_document(&open_database(root).unwrap(), &source.id).unwrap();
            assert_eq!(kept.temporary_draft, reason == "peer");
            assert_eq!(kept.draft_visible, reason != "peer");
            save(root, &source.id, "");
            assert_eq!(
                finish(root, &source.id, true).deleted_ids.is_empty(),
                reason != "peer"
            );
        }
    }

    #[test]
    fn ten_sequential_replacements_do_not_reveal_unrelated_initial_drafts() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let untouched = create_document_at(root, "").unwrap();
        let mut current = create_document_at(root, "").unwrap();
        register(&registry, "main", &current.id, 1);
        for sequence in 2..=10 {
            let next = create_document_at(root, "").unwrap();
            let receipt = register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: vec![next.id.clone()],
                    sequence,
                    closing_document_id: Some(current.id.clone()),
                    discard: true,
                    ..OpenDocumentsInput::default()
                },
            )
            .unwrap();
            assert_eq!(receipt.deleted_ids, vec![current.id]);
            current = next;
        }
        save(root, &current.id, "只编辑最后一篇");
        let connection = open_database(root).unwrap();
        let initial = get_document(&connection, &untouched.id).unwrap();
        assert!(!initial.draft_visible && initial.temporary_draft);
        assert!(
            get_document(&connection, &current.id)
                .unwrap()
                .temporary_draft
        );
    }

    #[test]
    fn failed_navigation_target_keeps_the_current_first_draft_untouched() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        let result = register_documents(
            &registry,
            "main",
            OpenDocumentsInput {
                document_ids: vec![Uuid::now_v7().to_string()],
                sequence: 2,
                ..OpenDocumentsInput::default()
            },
        );
        assert!(result.is_err());
        let state: (bool, bool, bool) = open_database(root).unwrap().query_row(
            "SELECT draft_visible, draft_closed, blank_draft_recyclable FROM documents WHERE id = ?1",
            [&draft.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(
            state,
            (false, false, true),
            "failed target must not reveal or close the original draft"
        );
    }

    #[test]
    fn replacing_a_preview_explains_why_previous_blank_drafts_become_protected() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let first = create_document_at(root, "").unwrap();
        let next = create_document_at(root, "").unwrap();
        register(&registry, "main", &first.id, 1);
        register(&registry, "main", &next.id, 2);
        let state: (bool, bool, bool) = open_database(root).unwrap().query_row(
            "SELECT draft_visible, draft_closed, blank_draft_recyclable FROM documents WHERE id = ?1",
            [&first.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).unwrap();
        assert_eq!(state, (true, true, false));
    }

    #[test]
    fn temporary_alt_preview_does_not_finish_a_draft_session() {
        for destroy_window in [false, true] {
            let directory = tempdir().unwrap();
            let root = directory.path();
            let info = initialize_vault_at(root).unwrap();
            let registry = LibraryRegistry::default();
            registry
                .bind_window("main", root, &info.vault_id, "测试")
                .unwrap();
            let origin = create_document_at(root, "原正文").unwrap();
            let peek = create_document_at(root, "").unwrap();
            register(&registry, "main", &origin.id, 1);
            let input: OpenDocumentsInput = serde_json::from_value(serde_json::json!({
                "documentIds": [origin.id, peek.id], "sequence": 2,
                "temporaryPreviewIds": [peek.id]
            }))
            .unwrap();
            register_documents(&registry, "main", input).unwrap();
            if destroy_window {
                stage(&registry, "main", Some(true));
                assert!(finish_destroyed_window(&registry, "main")
                    .unwrap()
                    .deleted_ids
                    .is_empty());
            } else {
                register(&registry, "main", &origin.id, 3);
            }
            let actual = get_document(&open_database(root).unwrap(), &peek.id).unwrap();
            assert!(
                actual.temporary_draft,
                "Alt preview must not finish first-session eligibility"
            );
            assert!(
                !actual.draft_visible,
                "Alt preview must not reveal an untouched draft"
            );
        }
    }

    #[test]
    fn preview_registration_cannot_downgrade_formal_documents_and_can_be_promoted() {
        for initially_formal in [false, true] {
            let directory = tempdir().unwrap();
            let root = directory.path();
            let info = initialize_vault_at(root).unwrap();
            let registry = LibraryRegistry::default();
            registry
                .bind_window("main", root, &info.vault_id, "测试")
                .unwrap();
            let draft = create_document_at(root, "").unwrap();
            if initially_formal {
                register(&registry, "main", &draft.id, 1);
            }
            register_documents(
                &registry,
                "main",
                OpenDocumentsInput {
                    document_ids: vec![draft.id.clone()],
                    temporary_preview_ids: vec![draft.id.clone()],
                    sequence: 2,
                    ..OpenDocumentsInput::default()
                },
            )
            .unwrap();
            if !initially_formal {
                assert!(close_tab(&registry, "main", draft.id.clone(), true).is_err());
                assert!(
                    get_document(&open_database(root).unwrap(), &draft.id)
                        .unwrap()
                        .temporary_draft
                );
                register(&registry, "main", &draft.id, 3);
            }
            // Both an existing formal lease and an explicitly promoted preview
            // use the original successful-close deletion transaction.
            assert_eq!(
                close_tab(&registry, "main", draft.id.clone(), true)
                    .unwrap()
                    .deleted_ids,
                vec![draft.id]
            );
        }
    }

    #[test]
    fn an_alt_preview_is_not_a_formal_editor_and_does_not_delay_the_last_close() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let child_id = Uuid::now_v7().to_string();
        let child = format!("workspace-{child_id}");
        registry.inherit_window("main", &child, &child_id).unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        register_documents(
            &registry,
            &child,
            OpenDocumentsInput {
                document_ids: vec![draft.id.clone()],
                temporary_preview_ids: vec![draft.id.clone()],
                sequence: 1,
                ..OpenDocumentsInput::default()
            },
        )
        .unwrap();
        assert_eq!(
            close_tab(&registry, "main", draft.id.clone(), true)
                .unwrap()
                .deleted_ids,
            vec![draft.id.clone()]
        );
        stage(&registry, &child, Some(true));
        assert!(finish_destroyed_window(&registry, &child)
            .unwrap()
            .deleted_ids
            .is_empty());
        assert!(!exists(root, &draft.id));
    }

    #[test]
    fn invalid_preview_registration_does_not_release_or_reveal_the_current_draft() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        assert!(register_documents(
            &registry,
            "main",
            OpenDocumentsInput {
                document_ids: vec![],
                temporary_preview_ids: vec![draft.id.clone()],
                sequence: 2,
                ..OpenDocumentsInput::default()
            }
        )
        .is_err());
        let actual = get_document(&open_database(root).unwrap(), &draft.id).unwrap();
        assert!(actual.temporary_draft);
        assert!(!actual.draft_visible);
        assert_eq!(
            close_tab(&registry, "main", draft.id.clone(), true)
                .unwrap()
                .deleted_ids,
            vec![draft.id]
        );
    }

    #[test]
    fn inherited_creation_folder_is_atomic_and_does_not_protect_a_draft() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        initialize_vault_at(root).unwrap();
        let folder = create_folder_at(
            root,
            &CreateFolderInput {
                name: "创建目标".into(),
                parent_id: None,
            },
        )
        .unwrap();
        let doc = create_document_in_folder_at(root, "", &folder.id).unwrap();
        let actual = get_document(&open_database(root).unwrap(), &doc.id).unwrap();
        assert_eq!(actual.folder_id, folder.id);
        assert_eq!(actual.status, "organized");
        assert!(actual.temporary_draft);
        assert!(!actual.draft_visible);
        assert_eq!(finish(root, &doc.id, true).deleted_ids, vec![doc.id]);
        let connection = open_database(root).unwrap();
        let before: i64 = connection
            .query_row("SELECT next_number FROM blank_draft_sequence", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert!(create_document_in_folder_at(root, "", "missing").is_err());
        let after: i64 = connection
            .query_row("SELECT next_number FROM blank_draft_sequence", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(before, after);
    }

    #[test]
    fn entering_flow_only_deletes_the_eligible_current_blank_and_keeps_other_states() {
        for scenario in [
            "blank",
            "cleared",
            "body",
            "disabled",
            "peer",
            "protected",
            "write_failure",
        ] {
            let directory = tempdir().unwrap();
            let root = directory.path();
            let info = initialize_vault_at(root).unwrap();
            let registry = LibraryRegistry::default();
            registry
                .bind_window("main", root, &info.vault_id, "测试")
                .unwrap();
            let doc = create_document_at(root, "").unwrap();
            let unrelated = create_document_at(root, "").unwrap();
            register(&registry, "main", &doc.id, 1);
            if scenario == "body" {
                save(root, &doc.id, "已保存的最新正文");
            }
            if scenario == "cleared" {
                save(root, &doc.id, "曾经写入");
                save(root, &doc.id, "");
            }
            if scenario == "protected" {
                finish(root, &doc.id, false);
            }
            if scenario == "peer" {
                let child_id = Uuid::now_v7().to_string();
                let child = format!("workspace-{child_id}");
                registry.inherit_window("main", &child, &child_id).unwrap();
                register(&registry, &child, &doc.id, 1);
            }
            let connection = open_database(root).unwrap();
            let snapshot = || {
                connection.query_row("SELECT body, draft_visible, draft_closed, blank_draft_recyclable FROM documents WHERE id = ?1",
                [&doc.id], |row| Ok((row.get::<_, String>(0)?, row.get::<_, bool>(1)?, row.get::<_, bool>(2)?, row.get::<_, bool>(3)?))).unwrap()
            };
            let before = snapshot();
            if scenario == "write_failure" {
                connection.execute_batch("CREATE TRIGGER fail_flow_close BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'flow failure'); END;").unwrap();
            }
            let result = close_tab_checked(
                &registry,
                "main",
                doc.id.clone(),
                scenario != "disabled",
                true,
            );
            if ["blank", "cleared"].contains(&scenario) {
                assert_eq!(result.unwrap().deleted_ids, vec![doc.id.clone()]);
                assert!(!exists(root, &doc.id));
                let revisions: i64 = connection
                    .query_row(
                        "SELECT COUNT(*) FROM revisions WHERE document_id = ?1",
                        [&doc.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(revisions, 0);
            } else {
                if scenario == "write_failure" {
                    assert!(result.is_err());
                } else {
                    assert!(result.unwrap().deleted_ids.is_empty());
                }
                assert_eq!(
                    snapshot(),
                    before,
                    "{scenario} must keep the body and draft qualification"
                );
                registry
                    .with_document_window("main", |_, state, _, _| {
                        assert!(state.ids.contains(&doc.id));
                        Ok(())
                    })
                    .unwrap();
            }
            let other = get_document(&connection, &unrelated.id).unwrap();
            assert!(other.temporary_draft);
            assert!(!other.draft_visible);
        }
    }

    #[test]
    fn last_formal_editor_uses_latest_body_after_an_earlier_nonempty_close() {
        for first_window in [false, true] {
            for last_window in [false, true] {
                let directory = tempdir().unwrap();
                let root = directory.path();
                let info = initialize_vault_at(root).unwrap();
                let registry = LibraryRegistry::default();
                registry
                    .bind_window("main", root, &info.vault_id, "测试")
                    .unwrap();
                let child_id = Uuid::now_v7().to_string();
                let child = format!("workspace-{child_id}");
                registry.inherit_window("main", &child, &child_id).unwrap();
                let draft = create_document_at(root, "").unwrap();
                register(&registry, "main", &draft.id, 1);
                register(&registry, &child, &draft.id, 1);
                save(root, &draft.id, "窗口 A 保存过的正文");
                if first_window {
                    stage(&registry, "main", Some(true));
                    assert!(finish_destroyed_window(&registry, "main")
                        .unwrap()
                        .deleted_ids
                        .is_empty());
                    registry.release_window("main").unwrap();
                } else {
                    assert!(close_tab(&registry, "main", draft.id.clone(), true)
                        .unwrap()
                        .deleted_ids
                        .is_empty());
                }
                let connection = open_database(root).unwrap();
                let first_closed: bool = connection
                    .query_row(
                        "SELECT draft_closed FROM documents WHERE id = ?1",
                        [&draft.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert!(!first_closed);
                assert!(
                    get_document(&connection, &draft.id)
                        .unwrap()
                        .temporary_draft
                );
                save(root, &draft.id, "   \n");
                let receipt = if last_window {
                    stage(&registry, &child, Some(true));
                    finish_destroyed_window(&registry, &child).unwrap()
                } else {
                    close_tab(&registry, &child, draft.id.clone(), true).unwrap()
                };
                assert_eq!(receipt.deleted_ids, vec![draft.id.clone()]);
                assert!(!exists(root, &draft.id));
                let histories: i64 = connection
                    .query_row(
                        "SELECT COUNT(*) FROM revisions WHERE document_id = ?1",
                        [&draft.id],
                        |row| row.get(0),
                    )
                    .unwrap();
                assert_eq!(histories, 0);
            }
        }
    }

    #[test]
    fn failed_last_close_keeps_the_lease_and_can_be_retried_without_losing_eligibility() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        let connection = open_database(root).unwrap();
        connection.execute_batch("CREATE TRIGGER fail_m16_delete BEFORE DELETE ON documents BEGIN SELECT RAISE(ABORT, 'test close failure'); END;").unwrap();
        assert!(close_tab(&registry, "main", draft.id.clone(), true).is_err());
        assert!(
            get_document(&connection, &draft.id)
                .unwrap()
                .temporary_draft
        );
        registry
            .with_document_window("main", |_, state, _, _| {
                assert!(state.ids.contains(&draft.id));
                Ok(())
            })
            .unwrap();
        connection
            .execute_batch("DROP TRIGGER fail_m16_delete")
            .unwrap();
        assert_eq!(
            close_tab(&registry, "main", draft.id.clone(), true)
                .unwrap()
                .deleted_ids,
            vec![draft.id]
        );
    }

    #[test]
    fn crashed_webview_cancels_stale_close_and_keeps_shared_blank_draft() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "崩溃保护")
            .unwrap();
        let child_id = Uuid::now_v7().to_string();
        let child = format!("workspace-{child_id}");
        registry.inherit_window("main", &child, &child_id).unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        register(&registry, &child, &draft.id, 1);
        registry
            .with_document_window("main", |_, state, _, _| {
                state.staged_close = Some(true);
                Ok(())
            })
            .unwrap();
        registry.interrupt_document_window("main").unwrap();
        assert!(finish_destroyed_window(&registry, "main")
            .unwrap()
            .deleted_ids
            .is_empty());
        registry.release_window("main").unwrap();
        assert!(close_tab(&registry, &child, draft.id.clone(), true)
            .unwrap()
            .deleted_ids
            .is_empty());
        let connection = open_database(root).unwrap();
        let saved = get_document(&connection, &draft.id).unwrap();
        assert!(saved.body.is_empty());
        assert!(saved.temporary_draft);
        // A new process protects the abandoned session instead of deleting it.
        connection
            .execute(
                "UPDATE documents SET draft_session = 'previous-process' WHERE id = ?1",
                [&draft.id],
            )
            .unwrap();
        protect_abandoned_sessions(&connection).unwrap();
        assert!(
            !get_document(&connection, &draft.id)
                .unwrap()
                .temporary_draft
        );
        assert!(exists(root, &draft.id));
    }

    #[test]
    fn unstaged_destruction_is_not_a_successful_first_close() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        let info = initialize_vault_at(root).unwrap();
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", root, &info.vault_id, "测试")
            .unwrap();
        let child_id = Uuid::now_v7().to_string();
        let child = format!("workspace-{child_id}");
        registry.inherit_window("main", &child, &child_id).unwrap();
        let draft = create_document_at(root, "").unwrap();
        register(&registry, "main", &draft.id, 1);
        register(&registry, &child, &draft.id, 1);
        assert!(finish_destroyed_window(&registry, "main")
            .unwrap()
            .deleted_ids
            .is_empty());
        registry.release_window("main").unwrap();
        assert!(
            get_document(&open_database(root).unwrap(), &draft.id)
                .unwrap()
                .temporary_draft
        );
        assert!(close_tab(&registry, &child, draft.id.clone(), true)
            .unwrap()
            .deleted_ids
            .is_empty());
        assert!(
            exists(root, &draft.id),
            "an interrupted editor cannot authorize later deletion"
        );
    }
}
