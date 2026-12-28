use super::{
    aggregate_tree_children, capture_library_tree_scope, disqualify_blank_draft, library_tree_key,
    now_millis, open_database, require_aggregate_folder, scope_sort_mode, tree_undo_conflict,
    undo_library_tree_scopes_at, validate_library_tree_item, validate_sort_mode,
    write_aggregate_tree_order, write_library_tree_order, LibraryTreeItemInput,
    LibraryTreeScopeSnapshotInput, UndoLibraryTreeScopesInput,
};
#[cfg(test)]
use crate::storage::initialize_vault_at;
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::path::Path;
use tauri::WebviewWindow;
use uuid::Uuid;

const MAX_BATCH_DOCUMENTS: usize = 10_000;
const MAX_BATCH_TREE_ITEMS: usize = 100_000;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum DocumentMoveSpace {
    Library,
    Aggregate,
}

impl DocumentMoveSpace {
    fn parse(value: &str) -> Result<Self, String> {
        match value {
            "library" => Ok(Self::Library),
            "aggregate" => Ok(Self::Aggregate),
            _ => Err("批量移动空间无效".to_string()),
        }
    }

    fn as_str(self) -> &'static str {
        match self {
            Self::Library => "library",
            Self::Aggregate => "aggregate",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveDocumentMemberInput {
    id: String,
    expected_parent_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveDocumentsInput {
    space: String,
    documents: Vec<MoveDocumentMemberInput>,
    target_folder_id: String,
    ordered_items: Option<Vec<LibraryTreeItemInput>>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoDocumentMoveInput {
    space: String,
    expected_scopes: Vec<LibraryTreeScopeSnapshotInput>,
    restore_scopes: Vec<LibraryTreeScopeSnapshotInput>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveDocumentsReceipt {
    document_ids: Vec<String>,
    undo: UndoDocumentMoveInput,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoDocumentMoveReceipt {
    restored_scope_count: usize,
}

fn unique_parent_ids(parent_ids: impl IntoIterator<Item = String>) -> Vec<String> {
    let mut seen = HashSet::new();
    parent_ids
        .into_iter()
        .filter(|parent_id| seen.insert(parent_id.clone()))
        .collect()
}

fn validate_batch_items(
    space: DocumentMoveSpace,
    items: &[LibraryTreeItemInput],
) -> Result<(), String> {
    if items.len() > MAX_BATCH_TREE_ITEMS {
        return Err("批量移动目标层级项目过多".to_string());
    }
    let mut keys = HashSet::new();
    for item in items {
        validate_library_tree_item(item)?;
        if space == DocumentMoveSpace::Aggregate && item.id == "inbox" {
            return Err("总集混排包含无效项目".to_string());
        }
        if !keys.insert(library_tree_key(&item.kind, &item.id)) {
            return Err("批量移动目标顺序包含重复项目".to_string());
        }
    }
    Ok(())
}

fn hidden_document_ids(transaction: &Transaction<'_>) -> Result<HashSet<String>, String> {
    let mut statement = transaction
        .prepare("SELECT id FROM public_documents WHERE status != 'trashed' AND draft_visible = 0")
        .map_err(|error| format!("无法准备隐藏草稿读取：{error}"))?;
    let rows = statement
        .query_map([], |row| row.get(0))
        .map_err(|error| format!("无法读取隐藏草稿：{error}"))?;
    rows.collect::<Result<HashSet<_>, _>>()
        .map_err(|error| format!("无法解析隐藏草稿：{error}"))
}

fn merge_visible_order_with_hidden_items(
    current_without_moving: &[LibraryTreeItemInput],
    requested_visible: &[LibraryTreeItemInput],
    hidden_document_ids: &HashSet<String>,
) -> Vec<LibraryTreeItemInput> {
    let mut requested = requested_visible.iter();
    let mut merged = Vec::with_capacity(current_without_moving.len().max(requested_visible.len()));
    for current in current_without_moving {
        if current.kind == "document" && hidden_document_ids.contains(&current.id) {
            merged.push(current.clone());
        } else if let Some(item) = requested.next() {
            merged.push(item.clone());
        }
    }
    merged.extend(requested.cloned());
    merged
}

fn scope_sort_mode_for_space(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    parent_id: &str,
) -> Result<String, String> {
    match space {
        DocumentMoveSpace::Library => scope_sort_mode(transaction, Some(parent_id)),
        DocumentMoveSpace::Aggregate => transaction
            .query_row(
                "SELECT sort_mode FROM aggregate_folders WHERE id = ?1",
                [parent_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法读取总集批量移动排序方式：{error}"))?
            .ok_or_else(|| tree_undo_conflict("相关总集文件夹已被其他窗口删除")),
    }
}

fn capture_scope(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    parent_id: &str,
) -> Result<LibraryTreeScopeSnapshotInput, String> {
    match space {
        DocumentMoveSpace::Library => capture_library_tree_scope(transaction, Some(parent_id)),
        DocumentMoveSpace::Aggregate => Ok(LibraryTreeScopeSnapshotInput {
            parent_id: Some(parent_id.to_string()),
            sort_mode: scope_sort_mode_for_space(transaction, space, parent_id)?,
            ordered_items: aggregate_tree_children(transaction, Some(parent_id))?
                .into_iter()
                .filter(|(_, active)| *active)
                .map(|(item, _)| item)
                .collect(),
        }),
    }
}

fn current_document_parent(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    document_id: &str,
) -> Result<String, String> {
    let parent = match space {
        DocumentMoveSpace::Library => transaction
            .query_row(
                "SELECT folder_id FROM public_documents WHERE id = ?1 AND status != 'trashed'",
                [document_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法读取待批量移动文档：{error}"))?,
        DocumentMoveSpace::Aggregate => transaction
            .query_row(
                "SELECT membership.folder_id FROM aggregate_memberships membership \
                 INNER JOIN public_documents document ON document.id = membership.document_id \
                 WHERE membership.document_id = ?1 AND document.status != 'trashed'",
                [document_id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|error| format!("无法读取待批量移动总集文档：{error}"))?,
    };
    parent.ok_or_else(|| match space {
        DocumentMoveSpace::Library => "待批量移动文档不存在或已在回收站".to_string(),
        DocumentMoveSpace::Aggregate => {
            "待批量移动文档不在总集中、已不存在或已在回收站".to_string()
        }
    })
}

fn validate_target_folder(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    target_folder_id: &str,
) -> Result<(), String> {
    match space {
        DocumentMoveSpace::Library => {
            if target_folder_id != "inbox" {
                Uuid::parse_str(target_folder_id)
                    .map_err(|_| "批量移动目标文件夹 UUID 无效".to_string())?;
            }
            let exists: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM folders WHERE id = ?1)",
                    [target_folder_id],
                    |row| row.get(0),
                )
                .map_err(|error| format!("无法验证批量移动目标文件夹：{error}"))?;
            if !exists {
                return Err("批量移动目标文件夹不存在".to_string());
            }
            Ok(())
        }
        DocumentMoveSpace::Aggregate => require_aggregate_folder(transaction, target_folder_id),
    }
}

fn write_scope_order(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    parent_id: &str,
    items: &[LibraryTreeItemInput],
    timestamp: i64,
) -> Result<(), String> {
    match space {
        DocumentMoveSpace::Library => {
            write_library_tree_order(transaction, Some(parent_id), items, timestamp)
        }
        DocumentMoveSpace::Aggregate => {
            write_aggregate_tree_order(transaction, Some(parent_id), items, timestamp)
        }
    }
}

fn set_scope_sort_mode(
    transaction: &Transaction<'_>,
    space: DocumentMoveSpace,
    parent_id: &str,
    sort_mode: &str,
    timestamp: i64,
) -> Result<(), String> {
    validate_sort_mode(sort_mode)?;
    let (sql, label) = match space {
        DocumentMoveSpace::Library => (
            "UPDATE folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
            "资料树",
        ),
        DocumentMoveSpace::Aggregate => (
            "UPDATE aggregate_folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
            "总集",
        ),
    };
    let updated = transaction
        .execute(sql, params![sort_mode, timestamp, parent_id])
        .map_err(|error| format!("无法保存{label}排序方式：{error}"))?;
    if updated != 1 {
        return Err(tree_undo_conflict(&format!(
            "相关{label}文件夹已被其他窗口删除"
        )));
    }
    Ok(())
}

fn move_documents_at(
    vault_path: &Path,
    input: &MoveDocumentsInput,
) -> Result<MoveDocumentsReceipt, String> {
    let space = DocumentMoveSpace::parse(&input.space)?;
    if input.documents.is_empty() || input.documents.len() > MAX_BATCH_DOCUMENTS {
        return Err("批量移动文档数量无效".to_string());
    }
    if let Some(ordered_items) = input.ordered_items.as_deref() {
        validate_batch_items(space, ordered_items)?;
    }
    let mut document_ids = HashSet::new();
    for document in &input.documents {
        Uuid::parse_str(&document.id).map_err(|_| "批量移动包含无效文档 UUID".to_string())?;
        if !document_ids.insert(document.id.clone()) {
            return Err("批量移动包含重复文档".to_string());
        }
        if space == DocumentMoveSpace::Library && document.expected_parent_id != "inbox" {
            Uuid::parse_str(&document.expected_parent_id)
                .map_err(|_| "批量移动来源文件夹 UUID 无效".to_string())?;
        } else if space == DocumentMoveSpace::Aggregate {
            Uuid::parse_str(&document.expected_parent_id)
                .map_err(|_| "批量移动总集来源 UUID 无效".to_string())?;
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始批量移动事务：{error}"))?;
    validate_target_folder(&transaction, space, &input.target_folder_id)?;

    for document in &input.documents {
        let current_parent = current_document_parent(&transaction, space, &document.id)?;
        if current_parent != document.expected_parent_id {
            return Err("批量移动文档已在另一个窗口改变位置，未移动任何文档".to_string());
        }
    }

    let ordered_move = input.ordered_items.is_some();
    let affected = input
        .documents
        .iter()
        .filter(|document| ordered_move || document.expected_parent_id != input.target_folder_id)
        .cloned()
        .collect::<Vec<_>>();
    let touched_parents = unique_parent_ids(
        affected
            .iter()
            .map(|document| document.expected_parent_id.clone())
            .chain(std::iter::once(input.target_folder_id.clone())),
    );
    let restore_scopes = touched_parents
        .iter()
        .map(|parent_id| capture_scope(&transaction, space, parent_id))
        .collect::<Result<Vec<_>, _>>()?;
    if restore_scopes
        .iter()
        .map(|scope| scope.ordered_items.len())
        .sum::<usize>()
        > MAX_BATCH_TREE_ITEMS
    {
        return Err("批量移动涉及的资料树项目过多".to_string());
    }
    let target_restore = restore_scopes
        .iter()
        .find(|scope| scope.parent_id.as_deref() == Some(input.target_folder_id.as_str()))
        .ok_or_else(|| "无法捕获批量移动目标快照".to_string())?;
    let hidden_ids = hidden_document_ids(&transaction)?;

    let affected_ids = affected
        .iter()
        .map(|document| document.id.clone())
        .collect::<Vec<_>>();
    let affected_keys = affected_ids
        .iter()
        .map(|id| library_tree_key("document", id))
        .collect::<HashSet<_>>();
    let target_items = if let Some(requested) = input.ordered_items.as_ref() {
        let current_without_moving = target_restore
            .ordered_items
            .iter()
            .filter(|item| !affected_keys.contains(&library_tree_key(&item.kind, &item.id)))
            .cloned()
            .collect::<Vec<_>>();
        let expected_keys = current_without_moving
            .iter()
            .filter(|item| item.kind != "document" || !hidden_ids.contains(&item.id))
            .map(|item| library_tree_key(&item.kind, &item.id))
            .chain(
                affected_ids
                    .iter()
                    .map(|id| library_tree_key("document", id)),
            )
            .collect::<HashSet<_>>();
        let requested_keys = requested
            .iter()
            .map(|item| library_tree_key(&item.kind, &item.id))
            .collect::<HashSet<_>>();
        if expected_keys != requested_keys || requested_keys.len() != requested.len() {
            return Err("批量拖放目标层级已在另一个窗口变化，未移动任何文档".to_string());
        }
        merge_visible_order_with_hidden_items(&current_without_moving, requested, &hidden_ids)
    } else {
        let moving = affected_ids.iter().map(|id| LibraryTreeItemInput {
            kind: "document".to_string(),
            id: id.clone(),
        });
        moving
            .chain(target_restore.ordered_items.iter().cloned())
            .collect()
    };

    let timestamp = now_millis()?;
    for document in &affected {
        if document.expected_parent_id == input.target_folder_id && !ordered_move {
            continue;
        }
        match space {
            DocumentMoveSpace::Library => {
                let status = if input.target_folder_id == "inbox" {
                    "inbox"
                } else {
                    "organized"
                };
                let updated = transaction
                    .execute(
                        "UPDATE documents SET folder_id = ?1, status = ?2 \
                         WHERE id = ?3 AND folder_id = ?4 AND status != 'trashed'",
                        params![
                            input.target_folder_id,
                            status,
                            document.id,
                            document.expected_parent_id
                        ],
                    )
                    .map_err(|error| format!("无法批量移动普通文档：{error}"))?;
                if updated != 1 {
                    return Err("批量移动文档已在另一个窗口改变位置，未移动任何文档".to_string());
                }
            }
            DocumentMoveSpace::Aggregate => {
                let updated = transaction
                    .execute(
                        "UPDATE aggregate_memberships SET folder_id = ?1, updated_at = ?2 \
                         WHERE document_id = ?3 AND folder_id = ?4",
                        params![
                            input.target_folder_id,
                            timestamp,
                            document.id,
                            document.expected_parent_id
                        ],
                    )
                    .map_err(|error| format!("无法批量移动总集文档：{error}"))?;
                if updated != 1 {
                    return Err(
                        "批量移动总集文档已在另一个窗口改变位置，未移动任何文档".to_string()
                    );
                }
            }
        }
        disqualify_blank_draft(&transaction, &document.id)?;
    }

    for source_parent_id in touched_parents
        .iter()
        .filter(|parent_id| **parent_id != input.target_folder_id)
    {
        let source_items = capture_scope(&transaction, space, source_parent_id)?.ordered_items;
        write_scope_order(
            &transaction,
            space,
            source_parent_id,
            &source_items,
            timestamp,
        )?;
    }
    write_scope_order(
        &transaction,
        space,
        &input.target_folder_id,
        &target_items,
        timestamp,
    )?;
    if ordered_move {
        set_scope_sort_mode(
            &transaction,
            space,
            &input.target_folder_id,
            "manual",
            timestamp,
        )?;
    }
    if space == DocumentMoveSpace::Aggregate {
        transaction
            .execute(
                "UPDATE aggregate_settings SET active_folder_id = ?1, updated_at = ?2 \
                 WHERE singleton_id = 1",
                params![input.target_folder_id, timestamp],
            )
            .map_err(|error| format!("无法更新总集批量移动目标：{error}"))?;
    }

    let expected_scopes = touched_parents
        .iter()
        .map(|parent_id| capture_scope(&transaction, space, parent_id))
        .collect::<Result<Vec<_>, _>>()?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交批量移动：{error}"))?;

    Ok(MoveDocumentsReceipt {
        document_ids: affected_ids,
        undo: UndoDocumentMoveInput {
            space: space.as_str().to_string(),
            expected_scopes,
            restore_scopes,
        },
    })
}

fn validate_aggregate_undo_scope(
    transaction: &Transaction<'_>,
    scope: &LibraryTreeScopeSnapshotInput,
) -> Result<String, String> {
    validate_sort_mode(&scope.sort_mode)?;
    let parent_id = scope
        .parent_id
        .as_deref()
        .ok_or_else(|| "总集文档不能恢复到总集根层".to_string())?;
    require_aggregate_folder(transaction, parent_id)
        .map_err(|_| tree_undo_conflict("相关总集文件夹已被其他窗口删除"))?;
    validate_batch_items(DocumentMoveSpace::Aggregate, &scope.ordered_items)?;
    Ok(parent_id.to_string())
}

fn undo_aggregate_document_move_at(
    vault_path: &Path,
    input: &UndoDocumentMoveInput,
) -> Result<UndoDocumentMoveReceipt, String> {
    if input.expected_scopes.is_empty()
        || input.expected_scopes.len() > 128
        || input.restore_scopes.len() != input.expected_scopes.len()
    {
        return Err("总集文档移动撤销范围无效".to_string());
    }
    let item_count = input
        .expected_scopes
        .iter()
        .map(|scope| scope.ordered_items.len())
        .sum::<usize>();
    if item_count > MAX_BATCH_TREE_ITEMS {
        return Err("总集文档移动撤销项目过多".to_string());
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始总集文档移动撤销事务：{error}"))?;

    let mut expected_parents = HashSet::new();
    let mut expected_items = HashSet::new();
    for scope in &input.expected_scopes {
        let parent_id = validate_aggregate_undo_scope(&transaction, scope)?;
        if !expected_parents.insert(parent_id.clone()) {
            return Err("总集文档移动撤销包含重复父级".to_string());
        }
        let current = capture_scope(&transaction, DocumentMoveSpace::Aggregate, &parent_id)?;
        let current_keys = current
            .ordered_items
            .iter()
            .map(|item| library_tree_key(&item.kind, &item.id))
            .collect::<Vec<_>>();
        let expected_keys = scope
            .ordered_items
            .iter()
            .map(|item| library_tree_key(&item.kind, &item.id))
            .collect::<Vec<_>>();
        if current_keys != expected_keys || current.sort_mode != scope.sort_mode {
            return Err(tree_undo_conflict(
                "相关总集文档或文件夹已被其他窗口修改，未强制覆盖",
            ));
        }
        for item in &scope.ordered_items {
            if !expected_items.insert(library_tree_key(&item.kind, &item.id)) {
                return Err("总集文档移动撤销项目跨父级重复".to_string());
            }
        }
    }

    let mut restore_parents = HashSet::new();
    let mut restore_items = HashSet::new();
    for scope in &input.restore_scopes {
        let parent_id = validate_aggregate_undo_scope(&transaction, scope)?;
        if !restore_parents.insert(parent_id) {
            return Err("总集文档移动恢复包含重复父级".to_string());
        }
        for item in &scope.ordered_items {
            if !restore_items.insert(library_tree_key(&item.kind, &item.id)) {
                return Err("总集文档移动恢复项目跨父级重复".to_string());
            }
        }
    }
    if expected_parents != restore_parents || expected_items != restore_items {
        return Err("总集文档移动撤销前后快照成员不一致".to_string());
    }

    let timestamp = now_millis()?;
    for scope in &input.restore_scopes {
        let parent_id = scope
            .parent_id
            .as_deref()
            .expect("aggregate restore scope was validated");
        for item in &scope.ordered_items {
            if item.kind != "document" {
                continue;
            }
            let updated = transaction
                .execute(
                    "UPDATE aggregate_memberships SET folder_id = ?1, updated_at = ?2 \
                     WHERE document_id = ?3",
                    params![parent_id, timestamp, item.id],
                )
                .map_err(|error| format!("无法恢复总集文档位置：{error}"))?;
            if updated != 1 {
                return Err(tree_undo_conflict(
                    "相关总集文档已被其他窗口修改，未强制覆盖",
                ));
            }
        }
    }
    for scope in &input.restore_scopes {
        let parent_id = scope
            .parent_id
            .as_deref()
            .expect("aggregate restore scope was validated");
        write_aggregate_tree_order(
            &transaction,
            Some(parent_id),
            &scope.ordered_items,
            timestamp,
        )?;
        set_scope_sort_mode(
            &transaction,
            DocumentMoveSpace::Aggregate,
            parent_id,
            &scope.sort_mode,
            timestamp,
        )?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交总集文档移动撤销：{error}"))?;
    Ok(UndoDocumentMoveReceipt {
        restored_scope_count: input.restore_scopes.len(),
    })
}

fn undo_document_move_at(
    vault_path: &Path,
    input: &UndoDocumentMoveInput,
) -> Result<UndoDocumentMoveReceipt, String> {
    match DocumentMoveSpace::parse(&input.space)? {
        DocumentMoveSpace::Library => {
            let receipt = undo_library_tree_scopes_at(
                vault_path,
                &UndoLibraryTreeScopesInput {
                    expected_scopes: input.expected_scopes.clone(),
                    restore_scopes: input.restore_scopes.clone(),
                },
            )?;
            Ok(UndoDocumentMoveReceipt {
                restored_scope_count: receipt.restored_scope_count,
            })
        }
        DocumentMoveSpace::Aggregate => undo_aggregate_document_move_at(vault_path, input),
    }
}

#[tauri::command]
pub async fn move_documents(
    window: WebviewWindow,
    input: MoveDocumentsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<MoveDocumentsReceipt, String> {
    crate::diagnostics::blocking_request(window, "move_documents", diagnostic, move |root| {
        move_documents_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn undo_document_move(
    window: WebviewWindow,
    input: UndoDocumentMoveInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<UndoDocumentMoveReceipt, String> {
    crate::diagnostics::blocking_request(window, "undo_document_move", diagnostic, move |root| {
        undo_document_move_at(&root, &input)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{
        assign_document_to_aggregate_at, create_aggregate_folder_at, create_document_at,
        create_folder_at, open_database, AssignDocumentToAggregateInput,
        CreateAggregateFolderInput, CreateFolderInput,
    };
    use std::fs;

    fn test_vault(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-{name}-{}", Uuid::now_v7()))
    }

    #[test]
    fn into_automatic_folders_prepends_saved_order_without_changing_sort_or_time() {
        for space in [DocumentMoveSpace::Library, DocumentMoveSpace::Aggregate] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path();
            initialize_vault_at(path).unwrap();
            let target = match space {
                DocumentMoveSpace::Library => {
                    create_folder_at(
                        path,
                        &CreateFolderInput {
                            name: "目标".into(),
                            parent_id: None,
                        },
                    )
                    .unwrap()
                    .id
                }
                DocumentMoveSpace::Aggregate => {
                    create_aggregate_folder_at(
                        path,
                        &CreateAggregateFolderInput {
                            name: Some("目标".into()),
                            parent_id: None,
                        },
                    )
                    .unwrap()
                    .id
                }
            };
            let old_a = create_document_at(path, "旧甲").unwrap();
            let old_b = create_document_at(path, "旧乙").unwrap();
            let moving_a = create_document_at(path, "新甲").unwrap();
            let moving_b = create_document_at(path, "新乙").unwrap();
            // Establish a deliberately different saved order from the display sort.
            let mut connection = open_database(path).unwrap();
            let tx = connection.transaction().unwrap();
            match space {
                DocumentMoveSpace::Library => {
                    for id in [&old_a.id, &old_b.id] {
                        tx.execute(
                            "UPDATE documents SET folder_id = ?1 WHERE id = ?2",
                            params![target, id],
                        )
                        .unwrap();
                    }
                }
                DocumentMoveSpace::Aggregate => {
                    for id in [&moving_a.id, &moving_b.id] {
                        // The current aggregate destination is the new target. Move
                        // these source memberships into a second leaf first.
                        tx.execute(
                            "DELETE FROM aggregate_memberships WHERE document_id = ?1",
                            [id],
                        )
                        .unwrap();
                    }
                }
            }
            let old_order = vec![
                LibraryTreeItemInput {
                    kind: "document".into(),
                    id: old_a.id.clone(),
                },
                LibraryTreeItemInput {
                    kind: "document".into(),
                    id: old_b.id.clone(),
                },
            ];
            write_scope_order(&tx, space, &target, &old_order, now_millis().unwrap()).unwrap();
            set_scope_sort_mode(&tx, space, &target, "updated", now_millis().unwrap()).unwrap();
            tx.commit().unwrap();
            let source = if space == DocumentMoveSpace::Aggregate {
                let source = create_aggregate_folder_at(
                    path,
                    &CreateAggregateFolderInput {
                        name: Some("来源".into()),
                        parent_id: None,
                    },
                )
                .unwrap()
                .id;
                for id in [&moving_a.id, &moving_b.id] {
                    assign_document_to_aggregate_at(
                        path,
                        &AssignDocumentToAggregateInput {
                            document_id: id.clone(),
                            folder_id: source.clone(),
                        },
                    )
                    .unwrap();
                }
                source
            } else {
                "inbox".into()
            };
            let before = [
                document_updated_at(path, &moving_a.id),
                document_updated_at(path, &moving_b.id),
            ];
            let receipt = move_documents_at(
                path,
                &MoveDocumentsInput {
                    space: space.as_str().into(),
                    documents: vec![
                        MoveDocumentMemberInput {
                            id: moving_b.id.clone(),
                            expected_parent_id: source.clone(),
                        },
                        MoveDocumentMemberInput {
                            id: moving_a.id.clone(),
                            expected_parent_id: source.clone(),
                        },
                    ],
                    target_folder_id: target.clone(),
                    ordered_items: None,
                },
            )
            .unwrap();
            let mut connection = open_database(path).unwrap();
            let tx = connection.transaction().unwrap();
            let snapshot = capture_scope(&tx, space, &target).unwrap();
            assert_eq!(snapshot.sort_mode, "updated");
            assert_eq!(
                snapshot
                    .ordered_items
                    .iter()
                    .map(|item| item.id.as_str())
                    .collect::<Vec<_>>(),
                [&moving_b.id, &moving_a.id, &old_a.id, &old_b.id]
            );
            drop(tx);
            drop(connection);
            assert_eq!(
                [
                    document_updated_at(path, &moving_a.id),
                    document_updated_at(path, &moving_b.id)
                ],
                before
            );
            undo_document_move_at(path, &receipt.undo).unwrap();
        }
    }

    fn document_parent(path: &Path, document_id: &str) -> String {
        open_database(path)
            .unwrap()
            .query_row(
                "SELECT folder_id FROM documents WHERE id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn aggregate_parent(path: &Path, document_id: &str) -> String {
        open_database(path)
            .unwrap()
            .query_row(
                "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn document_updated_at(path: &Path, document_id: &str) -> i64 {
        open_database(path)
            .unwrap()
            .query_row(
                "SELECT updated_at FROM documents WHERE id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn folder_sort_mode(path: &Path, folder_id: &str) -> String {
        open_database(path)
            .unwrap()
            .query_row(
                "SELECT sort_mode FROM folders WHERE id = ?1",
                [folder_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn draft_recyclable(path: &Path, document_id: &str) -> bool {
        open_database(path)
            .unwrap()
            .query_row(
                "SELECT blank_draft_recyclable FROM documents WHERE id = ?1",
                [document_id],
                |row| row.get(0),
            )
            .unwrap()
    }

    #[test]
    fn library_batch_move_is_atomic_preserves_document_time_and_round_trips_undo() {
        let path = test_vault("library-batch-document-move");
        let source_a = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "来源 A".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let source_b = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "来源 B".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let target = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "目标".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let existing =
            crate::storage::create_document_in_folder_at(&path, "目标已有正文", &target.id)
                .unwrap();
        let first = create_document_at(&path, "第一篇").unwrap();
        let second = create_document_at(&path, "第二篇").unwrap();
        {
            let connection = open_database(&path).unwrap();
            connection
                .execute(
                    "UPDATE documents SET folder_id = ?1, status = 'organized' WHERE id = ?2",
                    params![source_a.id, first.id],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE documents SET folder_id = ?1, status = 'organized' WHERE id = ?2",
                    params![source_b.id, second.id],
                )
                .unwrap();
        }
        let first_time = document_updated_at(&path, &first.id);
        let second_time = document_updated_at(&path, &second.id);
        let receipt = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "library".to_string(),
                documents: vec![
                    MoveDocumentMemberInput {
                        id: first.id.clone(),
                        expected_parent_id: source_a.id.clone(),
                    },
                    MoveDocumentMemberInput {
                        id: second.id.clone(),
                        expected_parent_id: source_b.id.clone(),
                    },
                ],
                target_folder_id: target.id.clone(),
                ordered_items: None,
            },
        )
        .unwrap();
        assert_eq!(
            receipt.document_ids,
            vec![first.id.clone(), second.id.clone()]
        );
        assert_eq!(document_parent(&path, &first.id), target.id);
        assert_eq!(document_parent(&path, &second.id), target.id);
        assert_eq!(document_updated_at(&path, &first.id), first_time);
        assert_eq!(document_updated_at(&path, &second.id), second_time);

        let mut connection = open_database(&path).unwrap();
        let tx = connection.transaction().unwrap();
        assert_eq!(
            crate::storage::library_tree_children(&tx, Some(&target.id))
                .unwrap()
                .iter()
                .map(|item| item.id.as_str())
                .collect::<Vec<_>>(),
            [&first.id, &second.id, &existing.id]
        );
        drop(tx);
        drop(connection);

        undo_document_move_at(&path, &receipt.undo).unwrap();
        assert_eq!(document_parent(&path, &first.id), source_a.id);
        assert_eq!(document_parent(&path, &second.id), source_b.id);

        let stale = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "library".to_string(),
                documents: vec![
                    MoveDocumentMemberInput {
                        id: first.id.clone(),
                        expected_parent_id: source_a.id.clone(),
                    },
                    MoveDocumentMemberInput {
                        id: second.id.clone(),
                        expected_parent_id: target.id.clone(),
                    },
                ],
                target_folder_id: target.id.clone(),
                ordered_items: None,
            },
        )
        .unwrap_err();
        assert!(stale.contains("未移动任何文档"));
        assert_eq!(document_parent(&path, &first.id), source_a.id);
        assert_eq!(document_parent(&path, &second.id), source_b.id);

        let connection = open_database(&path).unwrap();
        connection
            .execute_batch(&format!(
                "CREATE TRIGGER fail_second_document_move \
                 BEFORE UPDATE OF folder_id ON documents \
                 WHEN NEW.id = '{}' AND NEW.folder_id = '{}' \
                 BEGIN SELECT RAISE(ABORT, 'forced batch move failure'); END;",
                second.id, target.id
            ))
            .unwrap();
        drop(connection);
        let failed_write = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "library".to_string(),
                documents: vec![
                    MoveDocumentMemberInput {
                        id: first.id.clone(),
                        expected_parent_id: source_a.id.clone(),
                    },
                    MoveDocumentMemberInput {
                        id: second.id.clone(),
                        expected_parent_id: source_b.id.clone(),
                    },
                ],
                target_folder_id: target.id.clone(),
                ordered_items: None,
            },
        )
        .unwrap_err();
        assert!(failed_write.contains("无法批量移动普通文档"));
        assert_eq!(document_parent(&path, &first.id), source_a.id);
        assert_eq!(document_parent(&path, &second.id), source_b.id);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn aggregate_batch_move_uses_checked_atomic_undo_without_touching_document_time() {
        let path = test_vault("aggregate-batch-document-move");
        let source = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集来源".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let target = create_aggregate_folder_at(
            &path,
            &CreateAggregateFolderInput {
                name: Some("总集目标".to_string()),
                parent_id: None,
            },
        )
        .unwrap();
        let hidden = create_document_at(&path, "").unwrap();
        let first = create_document_at(&path, "总集第一篇").unwrap();
        let second = create_document_at(&path, "总集第二篇").unwrap();
        for document_id in [&first.id, &second.id] {
            assign_document_to_aggregate_at(
                &path,
                &AssignDocumentToAggregateInput {
                    document_id: document_id.clone(),
                    folder_id: source.id.clone(),
                },
            )
            .unwrap();
        }
        let first_time = document_updated_at(&path, &first.id);
        let second_time = document_updated_at(&path, &second.id);
        let receipt = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "aggregate".to_string(),
                documents: vec![
                    MoveDocumentMemberInput {
                        id: first.id.clone(),
                        expected_parent_id: source.id.clone(),
                    },
                    MoveDocumentMemberInput {
                        id: second.id.clone(),
                        expected_parent_id: source.id.clone(),
                    },
                ],
                target_folder_id: target.id.clone(),
                ordered_items: Some(vec![
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: first.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: second.id.clone(),
                    },
                ]),
            },
        )
        .unwrap();
        assert_eq!(aggregate_parent(&path, &first.id), target.id);
        assert_eq!(aggregate_parent(&path, &second.id), target.id);
        assert_eq!(document_updated_at(&path, &first.id), first_time);
        assert_eq!(document_updated_at(&path, &second.id), second_time);
        assert_eq!(aggregate_parent(&path, &hidden.id), target.id);
        assert!(draft_recyclable(&path, &hidden.id));

        undo_document_move_at(&path, &receipt.undo).unwrap();
        assert_eq!(aggregate_parent(&path, &first.id), source.id);
        assert_eq!(aggregate_parent(&path, &second.id), source.id);
        assert_eq!(aggregate_parent(&path, &hidden.id), target.id);
        assert!(draft_recyclable(&path, &hidden.id));

        let connection = open_database(&path).unwrap();
        connection
            .execute(
                "UPDATE aggregate_memberships SET tree_rank = tree_rank + 10 WHERE document_id = ?1",
                [&first.id],
            )
            .unwrap();
        drop(connection);
        let conflict = undo_document_move_at(
            &path,
            &UndoDocumentMoveInput {
                space: "aggregate".to_string(),
                expected_scopes: receipt.undo.restore_scopes.clone(),
                restore_scopes: receipt.undo.expected_scopes.clone(),
            },
        )
        .unwrap_err();
        assert!(conflict.contains("TREE_UNDO_CONFLICT"));
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn ordered_library_batch_validates_complete_target_and_restores_sort_mode() {
        let path = test_vault("ordered-library-batch-document-move");
        let target = create_folder_at(
            &path,
            &CreateFolderInput {
                name: "拖放目标".to_string(),
                parent_id: None,
            },
        )
        .unwrap();
        let moving = create_document_at(&path, "").unwrap();
        let existing = create_document_at(&path, "目标原文").unwrap();
        {
            let connection = open_database(&path).unwrap();
            connection
                .execute(
                    "UPDATE documents SET folder_id = ?1, status = 'organized' WHERE id = ?2",
                    params![target.id, existing.id],
                )
                .unwrap();
            connection
                .execute(
                    "UPDATE folders SET sort_mode = 'updated' WHERE id = ?1",
                    [&target.id],
                )
                .unwrap();
        }
        let before_time = document_updated_at(&path, &moving.id);
        assert!(draft_recyclable(&path, &moving.id));

        let incomplete = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "library".to_string(),
                documents: vec![MoveDocumentMemberInput {
                    id: moving.id.clone(),
                    expected_parent_id: "inbox".to_string(),
                }],
                target_folder_id: target.id.clone(),
                ordered_items: Some(vec![LibraryTreeItemInput {
                    kind: "document".to_string(),
                    id: moving.id.clone(),
                }]),
            },
        )
        .unwrap_err();
        assert!(incomplete.contains("未移动任何文档"));
        assert_eq!(document_parent(&path, &moving.id), "inbox");

        let receipt = move_documents_at(
            &path,
            &MoveDocumentsInput {
                space: "library".to_string(),
                documents: vec![MoveDocumentMemberInput {
                    id: moving.id.clone(),
                    expected_parent_id: "inbox".to_string(),
                }],
                target_folder_id: target.id.clone(),
                ordered_items: Some(vec![
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: existing.id.clone(),
                    },
                    LibraryTreeItemInput {
                        kind: "document".to_string(),
                        id: moving.id.clone(),
                    },
                ]),
            },
        )
        .unwrap();
        assert_eq!(document_parent(&path, &moving.id), target.id);
        assert_eq!(document_updated_at(&path, &moving.id), before_time);
        assert!(!draft_recyclable(&path, &moving.id));
        assert_eq!(folder_sort_mode(&path, &target.id), "manual");

        undo_document_move_at(&path, &receipt.undo).unwrap();
        assert_eq!(document_parent(&path, &moving.id), "inbox");
        assert_eq!(folder_sort_mode(&path, &target.id), "updated");
        assert!(!draft_recyclable(&path, &moving.id));
        fs::remove_dir_all(path).unwrap();
    }
}
