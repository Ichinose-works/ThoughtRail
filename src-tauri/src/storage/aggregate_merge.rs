use super::*;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeFolderVersion {
    id: String,
    updated_at: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeAggregateFoldersInput {
    folders: Vec<MergeFolderVersion>,
    target_id: String,
    sort_mode: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ImportLink {
    id: String,
    folder_id: String,
}

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeScope {
    folders: Vec<StoredAggregateFolder>,
    memberships: Vec<StoredAggregateMembership>,
    imports: Vec<ImportLink>,
    active_folder_id: Option<String>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoAggregateMergeInput {
    folder_ids: Vec<String>,
    expected: MergeScope,
    restore: MergeScope,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeAggregateReceipt {
    target_id: String,
    undo: UndoAggregateMergeInput,
}

fn validate_ids(ids: &[String]) -> Result<(), String> {
    let mut seen = HashSet::new();
    if !(2..=10_000).contains(&ids.len()) {
        return Err("至少选择两个总集子文件夹，最多 10000 个".into());
    }
    for id in ids {
        validate_aggregate_folder_id(id)?;
        if !seen.insert(id) {
            return Err("合并文件夹重复".into());
        }
    }
    Ok(())
}

// Capture only participating leaves. Counts are derived UI data, not undo versions.
fn capture(connection: &Connection, ids: &[String]) -> Result<MergeScope, String> {
    let mut result = MergeScope {
        folders: vec![],
        memberships: vec![],
        imports: vec![],
        active_folder_id: aggregate_settings_from_connection(connection)?.active_folder_id,
    };
    for id in ids {
        if let Some(mut folder) = aggregate_folder_by_id(connection, id)? {
            let nested: bool = connection
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM aggregate_folders WHERE parent_id = ?1)",
                    [id],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            if nested {
                return Err("参与合并的文件夹（包括目标）不能包含嵌套子文件夹".into());
            }
            folder.direct_document_count = 0;
            result.folders.push(folder);
        }
        let mut statement = connection.prepare("SELECT document_id, folder_id, tree_rank, created_at, updated_at FROM aggregate_memberships WHERE folder_id = ?1 ORDER BY document_id").map_err(|e| e.to_string())?;
        let members = statement
            .query_map([id], |row| {
                Ok(StoredAggregateMembership {
                    document_id: row.get(0)?,
                    folder_id: row.get(1)?,
                    tree_rank: row.get(2)?,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        result.memberships.extend(
            members
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?,
        );
        let mut statement = connection.prepare("SELECT id, aggregate_folder_id FROM import_batches WHERE aggregate_folder_id = ?1 ORDER BY id").map_err(|e| e.to_string())?;
        let imports = statement
            .query_map([id], |row| {
                Ok(ImportLink {
                    id: row.get(0)?,
                    folder_id: row.get(1)?,
                })
            })
            .map_err(|e| e.to_string())?;
        result.imports.extend(
            imports
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?,
        );
    }
    result.folders.sort_by(|a, b| a.id.cmp(&b.id));
    result
        .memberships
        .sort_by(|a, b| a.document_id.cmp(&b.document_id));
    result.imports.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(result)
}

fn merge_at(
    root: &Path,
    input: MergeAggregateFoldersInput,
) -> Result<MergeAggregateReceipt, String> {
    let ids: Vec<_> = input.folders.iter().map(|f| f.id.clone()).collect();
    validate_ids(&ids)?;
    validate_sort_mode(&input.sort_mode)?;
    let mut connection = open_database(root)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let before = capture(&tx, &ids)?;
    if before.folders.len() != ids.len()
        || input.folders.iter().any(|version| {
            !before
                .folders
                .iter()
                .any(|f| f.id == version.id && f.updated_at == version.updated_at)
        })
    {
        return Err("总集文件夹已变化，请重新打开合并窗口".into());
    }
    let target = before
        .folders
        .iter()
        .min_by(|a, b| a.created_at.cmp(&b.created_at).then(a.id.cmp(&b.id)))
        .ok_or("没有合并目标")?;
    if target.id != input.target_id
        || folder_creation::defaults(&tx)?.aggregate_document_sort != input.sort_mode
    {
        return Err("合并目标或新建默认排序已变化，请重新打开合并窗口".into());
    }
    let timestamp = now_millis()?.max(
        before
            .folders
            .iter()
            .map(|f| f.updated_at)
            .max()
            .unwrap_or(0)
            .saturating_add(1),
    );
    // Keep each leaf's manual order; put the target's sequence first. Display sort
    // is applied separately and never changes ordinary membership/body metadata.
    let mut members = before.memberships.clone();
    members.sort_by(|a, b| {
        (a.folder_id != target.id)
            .cmp(&(b.folder_id != target.id))
            .then(a.folder_id.cmp(&b.folder_id))
            .then(a.tree_rank.cmp(&b.tree_rank))
            .then(a.document_id.cmp(&b.document_id))
    });
    for (rank, member) in members.iter().enumerate() {
        tx.execute("UPDATE aggregate_memberships SET folder_id = ?1, tree_rank = ?2, updated_at = ?3 WHERE document_id = ?4",
            params![target.id,rank as i64,timestamp,member.document_id]).map_err(|e|e.to_string())?;
    }
    for id in &ids {
        tx.execute(
            "UPDATE import_batches SET aggregate_folder_id = ?1 WHERE aggregate_folder_id = ?2",
            params![target.id, id],
        )
        .map_err(|e| e.to_string())?;
    }
    if before
        .active_folder_id
        .as_ref()
        .is_some_and(|id| ids.contains(id))
    {
        tx.execute("UPDATE aggregate_settings SET active_folder_id = ?1, updated_at = ?2 WHERE singleton_id = 1", params![target.id,timestamp]).map_err(|e|e.to_string())?;
    }
    tx.execute(
        "UPDATE aggregate_folders SET sort_mode = ?1, updated_at = ?2 WHERE id = ?3",
        params![input.sort_mode, timestamp, target.id],
    )
    .map_err(|e| e.to_string())?;
    for id in ids.iter().filter(|id| **id != target.id) {
        tx.execute("DELETE FROM aggregate_folders WHERE id = ?1", [id])
            .map_err(|e| e.to_string())?;
    }
    let after = capture(&tx, &ids)?;
    tx.commit().map_err(|e| format!("合并未提交：{e}"))?;
    Ok(MergeAggregateReceipt {
        target_id: target.id.clone(),
        undo: UndoAggregateMergeInput {
            folder_ids: ids,
            expected: after,
            restore: before,
        },
    })
}

fn restore_at(
    root: &Path,
    input: UndoAggregateMergeInput,
) -> Result<UndoAggregateMergeInput, String> {
    validate_ids(&input.folder_ids)?;
    let mut connection = open_database(root)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let current = capture(&tx, &input.folder_ids)?;
    if current != input.expected {
        return Err(tree_undo_conflict("合并涉及的文件夹、归属或导入记录已变化"));
    }
    // A receipt may reverse membership placement, never invent/remove documents.
    if input.restore.folders.is_empty()
        || input.restore.folders.iter().any(|f| {
            !input.folder_ids.contains(&f.id)
                || f.parent_id
                    .as_ref()
                    .is_some_and(|id| input.folder_ids.contains(id))
        })
        || input
            .restore
            .memberships
            .iter()
            .map(|m| &m.document_id)
            .collect::<Vec<_>>()
            != current
                .memberships
                .iter()
                .map(|m| &m.document_id)
                .collect::<Vec<_>>()
        || input
            .restore
            .imports
            .iter()
            .map(|m| &m.id)
            .collect::<Vec<_>>()
            != current.imports.iter().map(|m| &m.id).collect::<Vec<_>>()
    {
        return Err("总集合并撤销记录无效".into());
    }
    let timestamp = now_millis()?.max(
        current
            .folders
            .iter()
            .chain(&input.restore.folders)
            .map(|f| f.updated_at)
            .max()
            .unwrap_or(0)
            .saturating_add(1),
    );
    for f in &input.restore.folders {
        validate_sort_mode(&f.sort_mode)?;
        validate_aggregate_folder_name(&f.name)?;
        tx.execute("INSERT INTO aggregate_folders(id,parent_id,name,sort_mode,tree_rank,created_at,updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(id) DO UPDATE SET parent_id=excluded.parent_id,name=excluded.name,sort_mode=excluded.sort_mode,tree_rank=excluded.tree_rank,created_at=excluded.created_at,updated_at=excluded.updated_at",
            params![f.id,f.parent_id,f.name,f.sort_mode,f.tree_rank,f.created_at,timestamp]).map_err(|e|format!("无法恢复总集结构：{e}"))?;
    }
    for m in &input.restore.memberships {
        if !input.restore.folders.iter().any(|f| f.id == m.folder_id) {
            return Err("恢复归属不在合并范围内".into());
        }
        tx.execute("UPDATE aggregate_memberships SET folder_id=?1,tree_rank=?2,created_at=?3,updated_at=?4 WHERE document_id=?5",params![m.folder_id,m.tree_rank,m.created_at,timestamp,m.document_id]).map_err(|e|e.to_string())?;
    }
    for link in &input.restore.imports {
        if !input.restore.folders.iter().any(|f| f.id == link.folder_id) {
            return Err("恢复导入归属不在合并范围内".into());
        }
        tx.execute(
            "UPDATE import_batches SET aggregate_folder_id=?1 WHERE id=?2",
            params![link.folder_id, link.id],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute(
        "UPDATE aggregate_settings SET active_folder_id=?1,updated_at=?2 WHERE singleton_id=1",
        params![input.restore.active_folder_id, now_millis()?],
    )
    .map_err(|e| e.to_string())?;
    for id in input
        .folder_ids
        .iter()
        .filter(|id| !input.restore.folders.iter().any(|f| f.id == **id))
    {
        tx.execute("DELETE FROM aggregate_folders WHERE id=?1", [id])
            .map_err(|e| e.to_string())?;
    }
    let after = capture(&tx, &input.folder_ids)?;
    tx.commit()
        .map_err(|e| format!("总集合并撤销未提交：{e}"))?;
    Ok(UndoAggregateMergeInput {
        folder_ids: input.folder_ids,
        expected: after,
        restore: current,
    })
}

#[tauri::command]
pub async fn merge_aggregate_folders(
    window: WebviewWindow,
    input: MergeAggregateFoldersInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<MergeAggregateReceipt, String> {
    crate::diagnostics::blocking_request(
        window,
        "merge_aggregate_folders",
        diagnostic,
        move |root| merge_at(&root, input),
    )
    .await
}

#[tauri::command]
pub async fn undo_aggregate_merge(
    window: WebviewWindow,
    input: UndoAggregateMergeInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<UndoAggregateMergeInput, String> {
    crate::diagnostics::blocking_request(window, "undo_aggregate_merge", diagnostic, move |root| {
        restore_at(&root, input)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn setup() -> (tempfile::TempDir, Vec<String>) {
        let root = tempfile::tempdir().unwrap();
        initialize_vault_at(root.path()).unwrap();
        let ids: Vec<_> = ["最早", "较新", "无关"]
            .iter()
            .map(|name| {
                create_aggregate_folder_at(
                    root.path(),
                    &CreateAggregateFolderInput {
                        name: Some((*name).into()),
                        parent_id: None,
                    },
                )
                .unwrap()
                .id
            })
            .collect();
        let connection = open_database(root.path()).unwrap();
        for (index, id) in ids.iter().enumerate() {
            connection
                .execute(
                    "UPDATE aggregate_folders SET created_at=?1 WHERE id=?2",
                    params![index as i64 + 1, id],
                )
                .unwrap();
        }
        (root, ids)
    }
    fn input(root: &Path, ids: &[String]) -> MergeAggregateFoldersInput {
        let connection = open_database(root).unwrap();
        MergeAggregateFoldersInput {
            folders: ids
                .iter()
                .map(|id| MergeFolderVersion {
                    id: id.clone(),
                    updated_at: aggregate_folder_by_id(&connection, id)
                        .unwrap()
                        .unwrap()
                        .updated_at,
                })
                .collect(),
            target_id: ids[0].clone(),
            sort_mode: "created".into(),
        }
    }
    #[test]
    fn merge_keeps_documents_import_links_and_supports_guarded_undo_redo() {
        let (root, ids) = setup();
        let path = root.path();
        let doc1 = create_document_at(path, "普通正文一").unwrap();
        let doc2 = create_document_at(path, "普通正文二").unwrap();
        for (doc, id) in [(&doc1, &ids[0]), (&doc2, &ids[1])] {
            assign_document_to_aggregate_at(
                path,
                &AssignDocumentToAggregateInput {
                    document_id: doc.id.clone(),
                    folder_id: id.clone(),
                },
            )
            .unwrap();
        }
        let connection = open_database(path).unwrap();
        connection
            .execute(
                "INSERT INTO import_batches VALUES ('batch',?1,1,2,1)",
                [&ids[1]],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE aggregate_settings SET active_folder_id=?1 WHERE singleton_id=1",
                [&ids[1]],
            )
            .unwrap();
        let before = capture(&connection, &ids[..2]).unwrap();
        let bodies: Vec<(String, String, String, i64)> = connection
            .prepare("SELECT id,body,folder_id,updated_at FROM documents ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        let receipt = merge_at(path, input(path, &ids[..2])).unwrap();
        assert_eq!(receipt.target_id, ids[0]);
        let after = capture(&connection, &ids[..2]).unwrap();
        assert_eq!(after.folders.len(), 1);
        assert_eq!(after.folders[0].sort_mode, "created");
        assert!(after.memberships.iter().all(|m| m.folder_id == ids[0]));
        assert_eq!(after.imports[0].folder_id, ids[0]);
        assert_eq!(after.active_folder_id, Some(ids[0].clone()));
        let redo = restore_at(path, receipt.undo).unwrap();
        let restored = capture(&connection, &ids[..2]).unwrap();
        assert_eq!(restored.folders.len(), 2);
        assert_eq!(restored.imports, before.imports);
        assert_eq!(
            restored
                .memberships
                .iter()
                .map(|m| (&m.document_id, &m.folder_id, m.tree_rank))
                .collect::<Vec<_>>(),
            before
                .memberships
                .iter()
                .map(|m| (&m.document_id, &m.folder_id, m.tree_rank))
                .collect::<Vec<_>>()
        );
        let undo = restore_at(path, redo).unwrap();
        assert_eq!(capture(&connection, &ids[..2]).unwrap().folders.len(), 1);
        let now: Vec<(String, String, String, i64)> = connection
            .prepare("SELECT id,body,folder_id,updated_at FROM documents ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        assert_eq!(bodies, now);
        // Another window changes a membership; an old undo cannot override it.
        connection
            .execute(
                "UPDATE aggregate_memberships SET folder_id=?1 WHERE document_id=?2",
                params![ids[2], doc2.id],
            )
            .unwrap();
        assert!(restore_at(path, undo)
            .unwrap_err()
            .contains("TREE_UNDO_CONFLICT"));
    }
    #[test]
    fn nested_stale_target_and_changed_default_are_rejected_without_writes() {
        let (root, ids) = setup();
        let path = root.path();
        let connection = open_database(path).unwrap();
        let before = capture(&connection, &ids[..2]).unwrap();
        let mut wrong = input(path, &ids[..2]);
        wrong.target_id = ids[1].clone();
        assert!(merge_at(path, wrong).is_err());
        assert_eq!(capture(&connection, &ids[..2]).unwrap(), before);
        let mut stale = input(path, &ids[..2]);
        stale.folders[0].updated_at -= 1;
        assert!(merge_at(path, stale).is_err());
        connection
            .execute(
                "UPDATE folder_creation_preferences SET aggregate_document_sort='title'",
                [],
            )
            .unwrap();
        assert!(merge_at(path, input(path, &ids[..2]))
            .unwrap_err()
            .contains("默认排序"));
        connection
            .execute(
                "UPDATE folder_creation_preferences SET aggregate_document_sort='created'",
                [],
            )
            .unwrap();
        create_aggregate_folder_at(
            path,
            &CreateAggregateFolderInput {
                name: Some("嵌套".into()),
                parent_id: Some(ids[0].clone()),
            },
        )
        .unwrap();
        assert!(merge_at(path, input(path, &ids[..2]))
            .unwrap_err()
            .contains("嵌套"));
        assert!(aggregate_folder_by_id(&connection, &ids[1])
            .unwrap()
            .is_some());
    }
    #[test]
    fn failure_after_membership_updates_rolls_back_entire_merge() {
        let (root, ids) = setup();
        let path = root.path();
        let doc = create_document_at(path, "回滚正文").unwrap();
        assign_document_to_aggregate_at(
            path,
            &AssignDocumentToAggregateInput {
                document_id: doc.id,
                folder_id: ids[1].clone(),
            },
        )
        .unwrap();
        let connection = open_database(path).unwrap();
        let before = capture(&connection, &ids[..2]).unwrap();
        connection.execute_batch("CREATE TRIGGER fail_merge BEFORE DELETE ON aggregate_folders BEGIN SELECT RAISE(ABORT,'simulated failure'); END;").unwrap();
        assert!(merge_at(path, input(path, &ids[..2]))
            .unwrap_err()
            .contains("simulated failure"));
        assert_eq!(capture(&connection, &ids[..2]).unwrap(), before);
    }
    #[test]
    fn equal_creation_times_choose_stable_id_and_other_library_is_unchanged() {
        let (root, mut ids) = setup();
        let (other, other_ids) = setup();
        let connection = open_database(root.path()).unwrap();
        connection
            .execute("UPDATE aggregate_folders SET created_at=1", [])
            .unwrap();
        ids.sort();
        let other_connection = open_database(other.path()).unwrap();
        let before = capture(&other_connection, &other_ids).unwrap();
        let receipt = merge_at(root.path(), input(root.path(), &ids)).unwrap();
        assert_eq!(receipt.target_id, ids[0]);
        assert_eq!(capture(&other_connection, &other_ids).unwrap(), before);
    }
}
