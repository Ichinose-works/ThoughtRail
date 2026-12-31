use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderActionInput {
    action: String,
    name: Option<String>,
    parent_id: Option<String>,
    document_id: Option<String>,
    expected_folder_id: Option<String>,
    near_item: Option<LibraryTreeItemInput>,
    #[serde(default)]
    after: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderActionState {
    folder: Option<StoredFolder>,
    scopes: Vec<LibraryTreeScopeSnapshotInput>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderActionUndo {
    expected: FolderActionState,
    restore: FolderActionState,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderActionReceipt {
    folder_id: String,
    undo: Option<FolderActionUndo>,
}

fn folder(connection: &Connection, id: &str) -> Result<Option<StoredFolder>, String> {
    connection.query_row("SELECT id,parent_id,name,rank,sort_mode,tree_rank,created_at,updated_at FROM folders WHERE id=?1", [id], |r| Ok(StoredFolder {
        id:r.get(0)?, parent_id:r.get(1)?, name:r.get(2)?, rank:r.get(3)?, sort_mode:r.get(4)?,
        tree_rank:r.get(5)?, created_at:r.get(6)?, updated_at:r.get(7)?
    })).optional().map_err(|e|e.to_string())
}

fn capture(
    tx: &Transaction<'_>,
    parents: &[Option<String>],
    target: Option<&str>,
) -> Result<FolderActionState, String> {
    Ok(FolderActionState {
        folder: target.map(|id| folder(tx, id)).transpose()?.flatten(),
        scopes: parents
            .iter()
            .map(|id| capture_library_tree_scope(tx, id.as_deref()))
            .collect::<Result<_, _>>()?,
    })
}

fn check(tx: &Transaction<'_>, expected: &FolderActionState) -> Result<(), String> {
    if expected.scopes.is_empty() || expected.scopes.len() > 4 {
        return Err("文件夹操作范围无效".into());
    }
    for scope in &expected.scopes {
        validate_library_tree_scope(tx, scope)?;
        let current = capture_library_tree_scope(tx, scope.parent_id.as_deref())?;
        if current.sort_mode != scope.sort_mode
            || scope_item_keys(&current.ordered_items) != scope_item_keys(&scope.ordered_items)
        {
            return Err(tree_undo_conflict(
                "目录内容或顺序已变化，未覆盖其他窗口的操作",
            ));
        }
    }
    if let Some(expected) = &expected.folder {
        if folder(tx, &expected.id)?.as_ref() != Some(expected) {
            return Err(tree_undo_conflict("文件夹已修改，未强制撤销"));
        }
    }
    Ok(())
}

fn insert_folder(tx: &Transaction<'_>, item: &StoredFolder) -> Result<(), String> {
    validate_folder_name(&item.name)?;
    validate_sort_mode(&item.sort_mode)?;
    Uuid::parse_str(&item.id).map_err(|_| "文件夹 ID 无效".to_string())?;
    if item.parent_id.as_deref() == Some("inbox") {
        return Err("未整理不能包含子文件夹".into());
    }
    let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 OR (parent_id IS ?2 AND name=?3)) OR EXISTS(SELECT 1 FROM documents WHERE id=?1)",
        params![item.id,item.parent_id,item.name],|r|r.get(0)).map_err(|e|e.to_string())?;
    if duplicate {
        return Err(tree_undo_conflict("同级已存在同名文件夹"));
    }
    tx.execute("INSERT INTO folders(id,parent_id,name,rank,sort_mode,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
        params![item.id,item.parent_id,item.name,item.rank,item.sort_mode,item.tree_rank,item.created_at,now_millis()?]).map_err(|e|e.to_string())?;
    Ok(())
}

fn perform(root: &Path, input: &FolderActionInput) -> Result<FolderActionReceipt, String> {
    ensure_vault_ready_at(root)?;
    let mut connection = open_database(root)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let moving = matches!(input.action.as_str(), "complete" | "collect");
    if !moving && input.action != "create" {
        return Err("文件夹操作无效".into());
    }
    let source = if moving {
        let id = input.document_id.as_deref().ok_or("缺少文档")?;
        let current: Option<String> = tx
            .query_row(
                "SELECT folder_id FROM public_documents WHERE id=?1 AND status!='trashed'",
                [id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if current.is_none() || current != input.expected_folder_id {
            return Err(tree_undo_conflict("文档已移动或删除，请刷新后重试"));
        }
        current
    } else {
        None
    };
    if input.action == "complete" {
        if let Some(current) = source
            .as_deref()
            .map(|id| folder(&tx, id))
            .transpose()?
            .flatten()
        {
            if crate::language::RESOLVED_FOLDER.contains(&current.name.as_str()) {
                return Ok(FolderActionReceipt {
                    folder_id: current.id,
                    undo: None,
                });
            }
        }
    }
    let parent = if moving {
        source.clone().filter(|id| id != "inbox")
    } else {
        input.parent_id.clone().filter(|id| id != "inbox")
    };
    let name = validate_folder_name(if input.action == "complete" {
        // Keep using a folder that is already there, whichever language named it.
        let [chinese, english] = crate::language::RESOLVED_FOLDER;
        let [shown, other] = crate::language::pick([chinese, english], [english, chinese]);
        let exists = |name: &str| {
            tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM folders WHERE parent_id IS ?1 AND name=?2)",
                params![parent, name],
                |r| r.get::<_, bool>(0),
            )
            .map_err(|e| e.to_string())
        };
        if !exists(shown)? && exists(other)? {
            other
        } else {
            shown
        }
    } else {
        input.name.as_deref().unwrap_or("")
    })?;
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM folders WHERE parent_id IS ?1 AND name=?2",
            params![parent, name],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if existing.is_some() && input.action != "complete" {
        return Err("同级已存在同名文件夹".into());
    }
    let created = existing.is_none();
    let target = existing.unwrap_or_else(|| Uuid::now_v7().to_string());
    let mut parents = vec![parent.clone()];
    if let Some(source) = &source {
        if !parents.contains(&Some(source.clone())) {
            parents.push(Some(source.clone()));
        }
    }
    if !created {
        parents.push(Some(target.clone()));
    }
    let before = capture(&tx, &parents, if created { None } else { Some(&target) })?;
    if created {
        let now = now_millis()?;
        let item = StoredFolder {
            id: target.clone(),
            parent_id: parent.clone(),
            name,
            rank: canonical_folder_rank(0, &target),
            sort_mode: folder_creation::defaults(&tx)?.ordinary_document_sort,
            tree_rank: 0,
            created_at: now,
            updated_at: now,
        };
        insert_folder(&tx, &item)?;
        let original = &before.scopes[0];
        let mut order = original.ordered_items.clone();
        let near = if input.action == "collect" && source == parent {
            input.document_id.as_ref().map(|id| LibraryTreeItemInput {
                kind: "document".into(),
                id: id.clone(),
            })
        } else {
            input.near_item.clone()
        };
        let index = if let Some(near) = &near {
            validate_library_tree_item(near)?;
            order
                .iter()
                .position(|item| item.id == near.id && item.kind == near.kind)
                .ok_or_else(|| tree_undo_conflict("插入位置已变化"))?
                + usize::from(input.after)
        } else if input.action == "create" {
            order.len()
        } else {
            0
        };
        order.insert(
            index,
            LibraryTreeItemInput {
                kind: "folder".into(),
                id: target.clone(),
            },
        );
        write_library_tree_order_with_time(&tx, parent.as_deref(), &order, None)?;
        parents.push(Some(target.clone()));
    }
    if let Some(source) = &source {
        let id = input.document_id.as_deref().unwrap();
        tx.execute("UPDATE documents SET folder_id=?1,status='organized' WHERE id=?2 AND folder_id=?3 AND status!='trashed'",params![target,id,source]).map_err(|e|e.to_string())?;
        disqualify_blank_draft(&tx, id)?;
        folder_creation::prepend_library_item(
            &tx,
            Some(&target),
            LibraryTreeItemInput {
                kind: "document".into(),
                id: id.into(),
            },
        )?;
        let order = capture_library_tree_scope(&tx, Some(source))?.ordered_items;
        write_library_tree_order_with_time(&tx, Some(source), &order, None)?;
    }
    let after = capture(&tx, &parents, Some(&target))?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(FolderActionReceipt {
        folder_id: target,
        undo: Some(FolderActionUndo {
            expected: after,
            restore: before,
        }),
    })
}

fn reverse(root: &Path, input: &FolderActionUndo) -> Result<FolderActionUndo, String> {
    ensure_vault_ready_at(root)?;
    let mut connection = open_database(root)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    check(&tx, &input.expected)?;
    let creating = input.expected.folder.is_none();
    let removing = input.restore.folder.is_none();
    let item = input
        .expected
        .folder
        .as_ref()
        .or(input.restore.folder.as_ref())
        .ok_or("缺少文件夹快照")?;
    if creating {
        insert_folder(&tx, item)?;
    }
    let mut desired = input.restore.scopes.clone();
    if removing {
        let parent = desired
            .iter_mut()
            .find(|s| s.parent_id == item.parent_id)
            .ok_or("缺少父目录快照")?;
        parent.ordered_items.push(LibraryTreeItemInput {
            kind: "folder".into(),
            id: item.id.clone(),
        });
        desired.push(LibraryTreeScopeSnapshotInput {
            parent_id: Some(item.id.clone()),
            sort_mode: item.sort_mode.clone(),
            ordered_items: vec![],
        });
    }
    let current = desired
        .iter()
        .map(|scope| capture_library_tree_scope(&tx, scope.parent_id.as_deref()))
        .collect::<Result<Vec<_>, _>>()?;
    restore_library_tree_scopes(
        &tx,
        &UndoLibraryTreeScopesInput {
            expected_scopes: current,
            restore_scopes: desired,
        },
    )?;
    if removing {
        let empty:bool=tx.query_row("SELECT NOT EXISTS(SELECT 1 FROM documents WHERE folder_id=?1) AND NOT EXISTS(SELECT 1 FROM folders WHERE parent_id=?1) AND NOT EXISTS(SELECT 1 FROM collections WHERE source_folder_id=?1)",[&item.id],|r|r.get(0)).map_err(|e|e.to_string())?;
        if !empty {
            return Err(tree_undo_conflict("文件夹已有其他内容，未删除"));
        }
        tx.execute("DELETE FROM folders WHERE id=?1", [&item.id])
            .map_err(|e| e.to_string())?;
    }
    let parents = input
        .restore
        .scopes
        .iter()
        .map(|s| s.parent_id.clone())
        .collect::<Vec<_>>();
    let expected = capture(&tx, &parents, if removing { None } else { Some(&item.id) })?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(FolderActionUndo {
        expected,
        restore: input.expected.clone(),
    })
}

#[tauri::command]
pub(crate) async fn perform_folder_action(
    window: WebviewWindow,
    input: FolderActionInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FolderActionReceipt, String> {
    crate::diagnostics::blocking_request(window, "perform_folder_action", diagnostic, move |root| {
        perform(&root, &input)
    })
    .await
}
#[tauri::command]
pub(crate) async fn undo_folder_action(
    window: WebviewWindow,
    input: FolderActionUndo,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FolderActionUndo, String> {
    crate::diagnostics::blocking_request(window, "undo_folder_action", diagnostic, move |root| {
        reverse(&root, &input)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn fixture() -> (tempfile::TempDir, String, Vec<String>) {
        let root = tempdir().unwrap();
        initialize_vault_at(root.path()).unwrap();
        let parent = create_folder_at(
            root.path(),
            &CreateFolderInput {
                name: "当前目录".into(),
                parent_id: None,
            },
        )
        .unwrap();
        let ids = (0..3)
            .map(|n| {
                create_document_at(root.path(), &format!("正文{n}"))
                    .unwrap()
                    .id
            })
            .collect::<Vec<_>>();
        let connection = open_database(root.path()).unwrap();
        for (i, id) in ids.iter().enumerate() {
            connection
                .execute(
                    "UPDATE documents SET folder_id=?1,tree_rank=?2,sequence=?2 WHERE id=?3",
                    params![parent.id, i as i64, id],
                )
                .unwrap();
        }
        (root, parent.id, ids)
    }
    fn action(kind: &str, id: &str, parent: &str) -> FolderActionInput {
        FolderActionInput {
            action: kind.into(),
            name: Some("收纳".into()),
            parent_id: None,
            document_id: Some(id.into()),
            expected_folder_id: Some(parent.into()),
            near_item: None,
            after: false,
        }
    }
    fn location(root: &Path, id: &str) -> String {
        open_database(root)
            .unwrap()
            .query_row("SELECT folder_id FROM documents WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .unwrap()
    }
    #[test]
    fn collect_replaces_original_position_and_roundtrips_atomically() {
        let (root, parent, ids) = fixture();
        let receipt = perform(root.path(), &action("collect", &ids[1], &parent)).unwrap();
        let mut connection = open_database(root.path()).unwrap();
        let tx = connection.transaction().unwrap();
        let order = capture_library_tree_scope(&tx, Some(&parent))
            .unwrap()
            .ordered_items;
        assert_eq!(
            order.iter().map(|i| i.id.clone()).collect::<Vec<_>>(),
            vec![ids[0].clone(), receipt.folder_id.clone(), ids[2].clone()]
        );
        drop(tx);
        drop(connection);
        assert_eq!(location(root.path(), &ids[1]), receipt.folder_id);
        let redo = reverse(root.path(), &receipt.undo.unwrap()).unwrap();
        assert_eq!(location(root.path(), &ids[1]), parent);
        assert!(
            folder(&open_database(root.path()).unwrap(), &receipt.folder_id)
                .unwrap()
                .is_none()
        );
        let undo = reverse(root.path(), &redo).unwrap();
        assert_eq!(location(root.path(), &ids[1]), receipt.folder_id);
        reverse(root.path(), &undo).unwrap();
        assert_eq!(location(root.path(), &ids[1]), parent);
    }
    #[test]
    fn completion_reuses_child_and_rejects_stale_source() {
        let (root, parent, ids) = fixture();
        let first = perform(root.path(), &action("complete", &ids[0], &parent)).unwrap();
        let second = perform(root.path(), &action("complete", &ids[1], &parent)).unwrap();
        assert_eq!(first.folder_id, second.folder_id);
        assert_eq!(
            folder(&open_database(root.path()).unwrap(), &first.folder_id)
                .unwrap()
                .unwrap()
                .parent_id,
            Some(parent.clone())
        );
        let undo = second.undo.unwrap();
        let redo = reverse(root.path(), &undo).unwrap();
        assert_eq!(location(root.path(), &ids[1]), parent);
        reverse(root.path(), &redo).unwrap();
        assert!(perform(root.path(), &action("complete", &ids[1], &parent)).is_err());
        assert!(
            perform(root.path(), &action("complete", &ids[1], &first.folder_id))
                .unwrap()
                .undo
                .is_none()
        );
    }
    #[test]
    fn invalid_position_rolls_back_creation_and_foreign_changes_block_undo() {
        let (root, parent, ids) = fixture();
        let mut input = action("create", &ids[0], &parent);
        input.parent_id = Some(parent.clone());
        input.near_item = Some(LibraryTreeItemInput {
            kind: "document".into(),
            id: Uuid::now_v7().to_string(),
        });
        assert!(perform(root.path(), &input).is_err());
        let connection = open_database(root.path()).unwrap();
        let count: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM folders WHERE name='收纳'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(count, 0);
        let receipt = perform(root.path(), &action("collect", &ids[0], &parent)).unwrap();
        connection
            .execute(
                "UPDATE folders SET name='另一个窗口改名',updated_at=updated_at+1 WHERE id=?1",
                [&receipt.folder_id],
            )
            .unwrap();
        assert!(reverse(root.path(), &receipt.undo.unwrap())
            .unwrap_err()
            .contains("TREE_UNDO_CONFLICT"));
        assert_eq!(location(root.path(), &ids[0]), receipt.folder_id);
        let integrity: String = connection
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .unwrap();
        assert_eq!(integrity, "ok");
    }
}
