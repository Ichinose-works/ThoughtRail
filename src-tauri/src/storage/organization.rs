//! The desktop and external organizer share one checked, transactional metadata path.
use super::*;
use serde_json::{json, Value};
pub(crate) mod watch;

pub(crate) const MIGRATION_28: &str = "
CREATE TABLE organization_control(singleton_id INTEGER PRIMARY KEY CHECK(singleton_id=1), folders_first INTEGER NOT NULL DEFAULT 0, generation INTEGER NOT NULL DEFAULT 0);
INSERT INTO organization_control(singleton_id) VALUES(1);
CREATE TABLE organization_undo(id TEXT PRIMARY KEY, before_json TEXT NOT NULL, after_json TEXT NOT NULL, created_at INTEGER NOT NULL);
";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Folder {
    id: String,
    parent_id: Option<String>,
    name: String,
    sort_mode: String,
    tree_rank: i64,
    rank: String,
    created_at: i64,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct DocumentPosition {
    id: String,
    folder_id: Option<String>,
    status: String,
    tree_rank: i64,
    sequence: i64,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Membership {
    id: String,
    folder_id: String,
    tree_rank: i64,
}
#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct Structure {
    folders: Vec<Folder>,
    aggregate_folders: Vec<Folder>,
    documents: Vec<DocumentPosition>,
    memberships: Vec<Membership>,
    aggregate_root_sort: String,
}
#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Space {
    Library,
    Aggregate,
}
impl Space {
    fn table(self) -> &'static str {
        match self {
            Self::Library => "folders",
            Self::Aggregate => "aggregate_folders",
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Operation {
    CreateFolder {
        space: Space,
        id: String,
        parent_id: Option<String>,
        name: String,
    },
    RenameFolder {
        space: Space,
        id: String,
        name: String,
    },
    MoveDocument {
        space: Space,
        id: String,
        folder_id: String,
    },
    Reorder {
        space: Space,
        parent_id: Option<String>,
        items: Vec<LibraryTreeItemInput>,
    },
}
#[derive(Debug, Deserialize)]
#[serde(
    tag = "command",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Snapshot,
    Apply {
        expected_revision: String,
        operations: Vec<Operation>,
    },
    Undo {
        undo_id: String,
    },
    SetFoldersFirst {
        enabled: bool,
    },
    FoldersFirstOnce {
        space: Space,
        parent_id: Option<String>,
        items: Vec<LibraryTreeItemInput>,
    },
}

fn capture(db: &Connection) -> Result<Structure, String> {
    let folders = |table: &str, rank: &str| -> Result<Vec<Folder>, String> {
        let mut stmt = db.prepare(&format!("SELECT id,parent_id,name,sort_mode,tree_rank,{rank},created_at FROM {table} ORDER BY id")).map_err(|e|e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(Folder {
                    id: r.get(0)?,
                    parent_id: r.get(1)?,
                    name: r.get(2)?,
                    sort_mode: r.get(3)?,
                    tree_rank: r.get(4)?,
                    rank: r.get(5)?,
                    created_at: r.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
    };
    let mut stmt = db
        .prepare("SELECT id,folder_id,status,tree_rank,sequence FROM public_documents ORDER BY id")
        .map_err(|e| e.to_string())?;
    let documents = stmt
        .query_map([], |r| {
            Ok(DocumentPosition {
                id: r.get(0)?,
                folder_id: r.get(1)?,
                status: r.get(2)?,
                tree_rank: r.get(3)?,
                sequence: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    let mut stmt = db.prepare(
        "SELECT m.document_id,m.folder_id,m.tree_rank FROM aggregate_memberships m
         JOIN public_documents d ON d.id=m.document_id ORDER BY m.document_id"
    ).map_err(|e|e.to_string())?;
    let memberships = stmt
        .query_map([], |r| {
            Ok(Membership {
                id: r.get(0)?,
                folder_id: r.get(1)?,
                tree_rank: r.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    Ok(Structure {
        folders: folders("folders", "rank")?,
        aggregate_folders: folders("aggregate_folders", "''")?,
        documents,
        memberships,
        aggregate_root_sort: db
            .query_row(
                "SELECT root_sort_mode FROM aggregate_settings WHERE singleton_id=1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?,
    })
}
fn revision(state: &Structure) -> Result<String, String> {
    Ok(format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(state).map_err(|e| e.to_string())?)
    ))
}
fn status(db: &Connection) -> Result<Value, String> {
    db.query_row(
        "SELECT folders_first,generation FROM organization_control WHERE singleton_id=1",
        [],
        |r| Ok(json!({"foldersFirst":r.get::<_,bool>(0)?,"generation":r.get::<_,i64>(1)?})),
    )
    .map_err(|e| e.to_string())
}
fn require_parent(tx: &Transaction<'_>, space: Space, parent: Option<&str>) -> Result<(), String> {
    if let Some(id) = parent {
        let exists: bool = tx
            .query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM {} WHERE id=?1)", space.table()),
                [id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        if !exists {
            return Err("目标文件夹不存在".into());
        }
    }
    Ok(())
}
fn validate_name(
    tx: &Transaction<'_>,
    space: Space,
    id: &str,
    parent: Option<&str>,
    name: &str,
) -> Result<String, String> {
    let name = validate_folder_name(name)?;
    let condition = match space {
        Space::Library => "AND parent_id IS ?3",
        Space::Aggregate => "AND (?3 IS NULL OR ?3 IS NOT NULL)",
    };
    let exists: bool = tx
        .query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM {} WHERE name=?1 AND id!=?2 {condition})",
                space.table()
            ),
            params![name, id, parent],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if exists {
        return Err("目标范围已有同名文件夹".into());
    }
    Ok(name)
}
fn perform(tx: &Transaction<'_>, op: &Operation) -> Result<(), String> {
    let now = now_millis()?;
    match op {
        Operation::CreateFolder {
            space,
            id,
            parent_id,
            name,
        } => {
            Uuid::parse_str(id).map_err(|_| "新文件夹需要 UUID".to_string())?;
            require_parent(tx, *space, parent_id.as_deref())?;
            if matches!(space, Space::Library) && parent_id.as_deref() == Some("inbox") {
                return Err("未整理不能包含子文件夹".into());
            }
            let name = validate_name(tx, *space, id, parent_id.as_deref(), name)?;
            let duplicate:bool=tx.query_row("SELECT EXISTS(SELECT 1 FROM folders WHERE id=?1 UNION ALL SELECT 1 FROM aggregate_folders WHERE id=?1 UNION ALL SELECT 1 FROM documents WHERE id=?1)",[id],|r|r.get(0)).map_err(|e|e.to_string())?;
            if duplicate {
                return Err("新文件夹 ID 已存在".into());
            }
            let defaults = folder_creation::defaults(tx)?;
            match space {
                Space::Library => {
                    tx.execute("INSERT INTO folders(id,parent_id,name,rank,sort_mode,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?1,?4,0,?5,?5)",params![id,parent_id,name,defaults.ordinary_document_sort,now]).map_err(|e|e.to_string())?;
                    folder_creation::prepend_library_item(
                        tx,
                        parent_id.as_deref(),
                        LibraryTreeItemInput {
                            kind: "folder".into(),
                            id: id.clone(),
                        },
                    )?;
                }
                Space::Aggregate => {
                    tx.execute("INSERT INTO aggregate_folders(id,parent_id,name,sort_mode,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?4,0,?5,?5)",params![id,parent_id,name,defaults.aggregate_document_sort,now]).map_err(|e|e.to_string())?;
                    folder_creation::prepend_aggregate_item(
                        tx,
                        parent_id.as_deref(),
                        LibraryTreeItemInput {
                            kind: "folder".into(),
                            id: id.clone(),
                        },
                    )?;
                }
            }
        }
        Operation::RenameFolder { space, id, name } => {
            if id == "inbox" {
                return Err("不能重命名固定未整理目录".into());
            }
            require_parent(tx, *space, Some(id))?;
            let parent: Option<String> = tx
                .query_row(
                    &format!("SELECT parent_id FROM {} WHERE id=?1", space.table()),
                    [id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let name = validate_name(tx, *space, id, parent.as_deref(), name)?;
            tx.execute(
                &format!(
                    "UPDATE {} SET name=?1,updated_at=?2 WHERE id=?3",
                    space.table()
                ),
                params![name, now, id],
            )
            .map_err(|e| e.to_string())?;
        }
        Operation::MoveDocument {
            space,
            id,
            folder_id,
        } => {
            crate::privacy::require_public(tx, id)?;
            require_assignable_aggregate_document(tx, id)?;
            require_parent(tx, *space, Some(folder_id))?;
            match space {
                Space::Library => {
                    tx.execute("UPDATE documents SET folder_id=?1,status=CASE WHEN ?1='inbox' THEN 'inbox' ELSE 'organized' END,updated_at=?2 WHERE id=?3",params![folder_id,now,id]).map_err(|e|e.to_string())?;
                    folder_creation::prepend_library_item(
                        tx,
                        Some(folder_id),
                        LibraryTreeItemInput {
                            kind: "document".into(),
                            id: id.clone(),
                        },
                    )?;
                }
                Space::Aggregate => {
                    assign_aggregate_membership(tx, id, folder_id, now)?;
                    folder_creation::prepend_aggregate_item(
                        tx,
                        Some(folder_id),
                        LibraryTreeItemInput {
                            kind: "document".into(),
                            id: id.clone(),
                        },
                    )?;
                }
            }
        }
        Operation::Reorder {
            space,
            parent_id,
            items,
        } => {
            require_parent(tx, *space, parent_id.as_deref())?;
            let current: Vec<_> = match space {
                Space::Library => library_tree_children(tx, parent_id.as_deref())?
                    .into_iter()
                    .map(|v| LibraryTreeItemInput {
                        kind: v.kind,
                        id: v.id,
                    })
                    .collect(),
                Space::Aggregate => aggregate_tree_children(tx, parent_id.as_deref())?
                    .into_iter()
                    .filter(|(_, active)| *active)
                    .map(|(v, _)| v)
                    .collect(),
            };
            let keys = |values: &[LibraryTreeItemInput]| {
                values
                    .iter()
                    .map(|i| library_tree_key(&i.kind, &i.id))
                    .collect::<HashSet<_>>()
            };
            if items.len() != current.len()
                || keys(items).len() != items.len()
                || keys(items) != keys(&current)
            {
                return Err("目录成员已变化，排序必须包含当前同级的全部项目且不能重复".into());
            }
            match space {
                Space::Library => {
                    write_library_tree_order(tx, parent_id.as_deref(), items, now)?;
                    if let Some(id) = parent_id {
                        tx.execute(
                            "UPDATE folders SET sort_mode='manual',updated_at=?1 WHERE id=?2",
                            params![now, id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
                Space::Aggregate => {
                    write_aggregate_tree_order(tx, parent_id.as_deref(), items, now)?;
                    if let Some(id) = parent_id {
                        tx.execute("UPDATE aggregate_folders SET sort_mode='manual',updated_at=?1 WHERE id=?2",params![now,id]).map_err(|e|e.to_string())?;
                    } else {
                        tx.execute("UPDATE aggregate_settings SET root_sort_mode='manual',updated_at=?1 WHERE singleton_id=1",[now]).map_err(|e|e.to_string())?;
                    }
                }
            }
        }
    }
    Ok(())
}

fn restore(tx: &Transaction<'_>, before: &Structure, after: &Structure) -> Result<(), String> {
    let now = now_millis()?;
    // Insert parents before descendants; only metadata in the stored receipt is restored.
    for (space, wanted, current) in [
        (Space::Library, &before.folders, &after.folders),
        (
            Space::Aggregate,
            &before.aggregate_folders,
            &after.aggregate_folders,
        ),
    ] {
        // Free names before inserts/removals too: undoing rename + create can reuse a name.
        for f in current.iter().filter(|f| {
            wanted
                .iter()
                .find(|old| old.id == f.id)
                .is_none_or(|old| old.name != f.name)
        }) {
            tx.execute(
                &format!("UPDATE {} SET name=?1 WHERE id=?2", space.table()),
                params![format!("__undo_{}", Uuid::now_v7()), f.id],
            )
            .map_err(|e| e.to_string())?;
        }
        let mut available: HashSet<_> = current.iter().map(|f| f.id.clone()).collect();
        let mut pending: Vec<_> = wanted
            .iter()
            .filter(|f| !available.contains(&f.id))
            .collect();
        while !pending.is_empty() {
            let index = pending
                .iter()
                .position(|f| f.parent_id.as_ref().is_none_or(|id| available.contains(id)))
                .ok_or("无法恢复文件夹层级")?;
            let f = pending.remove(index);
            match space {
                Space::Library => {
                    tx.execute("INSERT INTO folders(id,parent_id,name,rank,sort_mode,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",params![f.id,f.parent_id,f.name,f.rank,f.sort_mode,f.tree_rank,f.created_at,now]).map_err(|e|e.to_string())?;
                }
                Space::Aggregate => {
                    tx.execute("INSERT INTO aggregate_folders(id,parent_id,name,sort_mode,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",params![f.id,f.parent_id,f.name,f.sort_mode,f.tree_rank,f.created_at,now]).map_err(|e|e.to_string())?;
                }
            }
            available.insert(f.id.clone());
        }
        for f in wanted
            .iter()
            .filter(|f| current.iter().find(|old| old.id == f.id) != Some(*f))
        {
            tx.execute(&format!("UPDATE {} SET parent_id=?1,name=?2,sort_mode=?3,tree_rank=?4,updated_at=?5 WHERE id=?6",space.table()),params![f.parent_id,f.name,f.sort_mode,f.tree_rank,now,f.id]).map_err(|e|e.to_string())?;
            if matches!(space, Space::Library) {
                tx.execute(
                    "UPDATE folders SET rank=?1 WHERE id=?2",
                    params![f.rank, f.id],
                )
                .map_err(|e| e.to_string())?;
            }
        }
    }
    for d in before
        .documents
        .iter()
        .filter(|d| after.documents.iter().find(|old| old.id == d.id) != Some(*d))
    {
        tx.execute(
            "UPDATE documents SET folder_id=?1,status=?2,updated_at=?3 WHERE id=?4",
            params![d.folder_id, d.status, now, d.id],
        )
        .map_err(|e| e.to_string())?;
        // A folder change invokes the legacy append trigger. Restore the exact
        // mixed sibling position only after that trigger has finished.
        tx.execute(
            "UPDATE documents SET tree_rank=?1,sequence=?2 WHERE id=?3",
            params![d.tree_rank, d.sequence, d.id],
        )
        .map_err(|e| e.to_string())?;
    }
    for m in &after.memberships {
        if !before.memberships.iter().any(|old| old.id == m.id) {
            tx.execute(
                "DELETE FROM aggregate_memberships WHERE document_id=?1",
                [&m.id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    for m in before
        .memberships
        .iter()
        .filter(|m| after.memberships.iter().find(|old| old.id == m.id) != Some(*m))
    {
        tx.execute("INSERT INTO aggregate_memberships(document_id,folder_id,tree_rank,created_at,updated_at) VALUES(?1,?2,?3,?4,?4) ON CONFLICT(document_id) DO UPDATE SET folder_id=excluded.folder_id,tree_rank=excluded.tree_rank,updated_at=excluded.updated_at",params![m.id,m.folder_id,m.tree_rank,now]).map_err(|e|e.to_string())?;
    }
    for (space, wanted, current) in [
        (Space::Library, &before.folders, &after.folders),
        (
            Space::Aggregate,
            &before.aggregate_folders,
            &after.aggregate_folders,
        ),
    ] {
        let mut remove: Vec<_> = current
            .iter()
            .filter(|f| !wanted.iter().any(|old| old.id == f.id))
            .collect();
        while !remove.is_empty() {
            let index = remove
                .iter()
                .position(|f| {
                    !remove
                        .iter()
                        .any(|child| child.parent_id.as_deref() == Some(&f.id))
                })
                .ok_or("无法撤销文件夹层级")?;
            let f = remove.remove(index);
            let occupied: bool = tx.query_row(match space {
                Space::Library => "SELECT EXISTS(SELECT 1 FROM documents d JOIN private_documents p ON p.document_id=d.id WHERE d.folder_id=?1)",
                Space::Aggregate => "SELECT EXISTS(SELECT 1 FROM aggregate_memberships m JOIN private_documents p ON p.document_id=m.document_id WHERE m.folder_id=?1)",
            }, [&f.id], |r| r.get(0)).map_err(|e| e.to_string())?;
            if occupied {
                return Err("目录内容已变化，无法撤销删除该文件夹".into());
            }
            tx.execute(
                &format!("DELETE FROM {} WHERE id=?1", space.table()),
                [&f.id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    if before.aggregate_root_sort != after.aggregate_root_sort {
        tx.execute(
            "UPDATE aggregate_settings SET root_sort_mode=?1,updated_at=?2 WHERE singleton_id=1",
            params![before.aggregate_root_sort, now],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn record(
    tx: &Transaction<'_>,
    before: &Structure,
    after: &Structure,
) -> Result<Option<String>, String> {
    if before == after {
        return Ok(None);
    }
    let id = Uuid::now_v7().to_string();
    tx.execute(
        "INSERT INTO organization_undo(id,before_json,after_json,created_at) VALUES(?1,?2,?3,?4)",
        params![
            id,
            serde_json::to_string(before).map_err(|e| e.to_string())?,
            serde_json::to_string(after).map_err(|e| e.to_string())?,
            now_millis()?
        ],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM organization_undo WHERE id NOT IN (SELECT id FROM organization_undo ORDER BY created_at DESC,id DESC LIMIT 100)",[]).map_err(|e|e.to_string())?;
    Ok(Some(id))
}

pub(crate) fn execute(root: &Path, request: Request) -> Result<Value, String> {
    if !root.join("vault.sqlite3").is_file() {
        return Err("请指定现有 .idea-vault 目录，入口不会自动创建库".into());
    }
    ensure_vault_ready_at(root)?;
    let mut db = open_database(root)?;
    let read_only = matches!(request, Request::Snapshot);
    let tx = db
        .transaction_with_behavior(if read_only {
            TransactionBehavior::Deferred
        } else {
            TransactionBehavior::Immediate
        })
        .map_err(|e| e.to_string())?;
    let before = capture(&tx)?;
    if read_only {
        let mut stmt = tx
            .prepare("SELECT id,title,body FROM public_documents WHERE status!='trashed' ORDER BY id")
            .map_err(|e| e.to_string())?;
        let rows = stmt.query_map([], |r| Ok((r.get::<_,String>(0)?, r.get::<_,String>(1)?, r.get::<_,String>(2)?)))
            .map_err(|e| e.to_string())?;
        let mut documents = Vec::new();
        for row in rows {
            let (id, title, body) = row.map_err(|e| e.to_string())?;
            let title = crate::paragraph_refs::redact_for_external(&tx, &title)?;
            let body = crate::storage::side_drafts::passages::visible(&tx, &id, body)?;
            let body = crate::paragraph_refs::redact_for_external(&tx, &body)?;
            documents.push(json!({ "id": id, "title": title, "body": body }));
        }
        return Ok(
            json!({"revision":revision(&before)?,"structure":before,"documents":documents,"status":status(&tx)?}),
        );
    }
    match request {
        Request::Apply {
            expected_revision,
            operations,
        } => {
            if expected_revision != revision(&before)? {
                return Err("目录已变化，请重新读取再整理；未执行任何操作".into());
            }
            if operations.is_empty() || operations.len() > 1000 {
                return Err("每批需要 1～1000 项整理操作".into());
            }
            for operation in operations {
                perform(&tx, &operation)?;
            }
        }
        Request::Undo { undo_id } => {
            let saved: Option<(String, String)> = tx
                .query_row(
                    "SELECT before_json,after_json FROM organization_undo WHERE id=?1",
                    [&undo_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (restore_json, expected_json) = saved.ok_or("撤销记录不存在、已使用或已过期")?;
            let expected: Structure =
                serde_json::from_str(&expected_json).map_err(|e| e.to_string())?;
            let wanted: Structure =
                serde_json::from_str(&restore_json).map_err(|e| e.to_string())?;
            if before != expected {
                return Err("目录已被其他操作改变，未强制撤销；正文不会被覆盖".into());
            }
            restore(&tx, &wanted, &before)?;
            if capture(&tx)? != wanted {
                return Err("撤销后的目录校验失败，未提交任何更改".into());
            }
            tx.execute("DELETE FROM organization_undo WHERE id=?1", [undo_id])
                .map_err(|e| e.to_string())?;
        }
        Request::SetFoldersFirst { enabled } => {
            tx.execute(
                "UPDATE organization_control SET folders_first=?1 WHERE singleton_id=1",
                [enabled],
            )
            .map_err(|e| e.to_string())?;
        }
        Request::FoldersFirstOnce {
            space,
            parent_id,
            mut items,
        } => {
            items.sort_by_key(|item| item.kind != "folder");
            perform(
                &tx,
                &Operation::Reorder {
                    space,
                    parent_id,
                    items,
                },
            )?;
        }
        Request::Snapshot => unreachable!(),
    }
    let after = capture(&tx)?;
    let undo_id = record(&tx, &before, &after)?;
    tx.execute(
        "UPDATE organization_control SET generation=generation+1 WHERE singleton_id=1",
        [],
    )
    .map_err(|e| e.to_string())?;
    let result = json!({"revision":revision(&after)?,"undoId":undo_id,"status":status(&tx)?});
    tx.commit().map_err(|e| e.to_string())?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn organize_library(
    window: WebviewWindow,
    request: Request,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Value, String> {
    crate::diagnostics::blocking_request(window, "organize_library", diagnostic, move |root| {
        execute(&root, request)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(root: &Path, value: Value) -> Result<Value, String> {
        execute(root, serde_json::from_value(value).unwrap())
    }
    fn fixture() -> (tempfile::TempDir, String, String) {
        let root = tempfile::tempdir().unwrap();
        initialize_vault_at(root.path()).unwrap();
        let doc = create_document_at(root.path(), "正文需要保留").unwrap().id;
        let folder = create_folder_at(
            root.path(),
            &CreateFolderInput {
                name: "初始目录".into(),
                parent_id: None,
            },
        )
        .unwrap()
        .id;
        (root, doc, folder)
    }
    fn apply(root: &Path, operations: Value) -> Result<Value, String> {
        let rev = request(root, json!({"command":"snapshot"})).unwrap()["revision"].clone();
        request(
            root,
            json!({"command":"apply","expectedRevision":rev,"operations":operations}),
        )
    }
    #[test]
    fn privacy_snapshot_and_reorder_exclude_hidden_positions_and_guard_old_undo() {
        let (root, secret, folder) = fixture();
        let vault = root.path();
        let visible = create_document_at(vault, "可以交给整理器的正文").unwrap().id;
        let receipt = apply(vault, json!([
            {"action":"moveDocument","space":"library","id":secret,"folderId":folder},
            {"action":"moveDocument","space":"library","id":visible,"folderId":folder}
        ])).unwrap();
        let db = open_database(vault).unwrap();
        let anchor=Uuid::now_v7().to_string();
        db.execute("INSERT INTO paragraph_refs(id,document_id,excerpt) VALUES(?1,?2,'仅私密摘录')", params![anchor,secret]).unwrap();
        db.execute("UPDATE documents SET body=?1 WHERE id=?2", params![format!("公开正文 [[tr-ref:{anchor}]]"),visible]).unwrap();
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&secret]).unwrap();
        let position = || db.query_row("SELECT folder_id,tree_rank,sequence FROM documents WHERE id=?1", [&secret],
            |r| Ok((r.get::<_,String>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?))).unwrap();
        let original = position();
        let snapshot = request(vault, json!({"command":"snapshot"})).unwrap();
        let text = serde_json::to_string(&snapshot).unwrap();
        for value in [&secret, &anchor, "仅私密摘录", "正文需要保留"] { assert!(!text.contains(value)); }
        assert!(text.contains("公开正文 〔私密引用〕"));
        for space in ["aggregate","library"] {
            assert!(apply(vault, json!([{"action":"moveDocument","space":space,"id":secret,"folderId":folder}])).is_err());
        }
        apply(vault, json!([{"action":"reorder","space":"library","parentId":folder,"items":[{"kind":"document","id":visible}]}])).unwrap();
        assert!(request(vault, json!({"command":"undo","undoId":receipt["undoId"]})).is_err());
        assert_eq!(position(), original);
    }

    #[test]
    fn batch_undo_redo_preserves_new_body_and_both_trees() {
        let (root, doc, parent) = fixture();
        let root = root.path();
        let child = Uuid::now_v7().to_string();
        let aggregate = Uuid::now_v7().to_string();
        let before = capture(&open_database(root).unwrap()).unwrap();
        let receipt=apply(root,json!([
            {"action":"createFolder","space":"library","id":child,"parentId":parent,"name":"新子目录"},
            {"action":"moveDocument","space":"library","id":doc,"folderId":child},
            {"action":"createFolder","space":"aggregate","id":aggregate,"parentId":null,"name":"新总集"},
            {"action":"moveDocument","space":"aggregate","id":doc,"folderId":aggregate},
            {"action":"renameFolder","space":"library","id":parent,"name":"改名目录"}
        ])).unwrap();
        let after = capture(&open_database(root).unwrap()).unwrap();
        save_document_at(
            root,
            &SaveDocumentInput {
                id: doc.clone(),
                body: "整理后继续输入".into(),
            },
        )
        .unwrap();
        let inverse = request(root, json!({"command":"undo","undoId":receipt["undoId"]})).unwrap();
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), before);
        let db = open_database(root).unwrap();
        assert_eq!(
            db.query_row("SELECT body FROM documents WHERE id=?1", [&doc], |r| r
                .get::<_, String>(
                0
            ))
            .unwrap(),
            "整理后继续输入"
        );
        request(root, json!({"command":"undo","undoId":inverse["undoId"]})).unwrap();
        assert_eq!(capture(&db).unwrap(), after);
        assert!(request(root, json!({"command":"undo","undoId":receipt["undoId"]})).is_err());
    }
    #[test]
    fn move_undo_restores_the_exact_middle_slot_among_documents_and_folders() {
        let (root, doc, parent) = fixture();
        let root = root.path();
        let other = create_document_at(root, "另一篇").unwrap().id;
        let child = Uuid::now_v7().to_string();
        apply(root, json!([
            {"action":"createFolder","space":"library","id":child,"parentId":parent,"name":"子目录"},
            {"action":"moveDocument","space":"library","id":doc,"folderId":parent},
            {"action":"moveDocument","space":"library","id":other,"folderId":parent},
            {"action":"reorder","space":"library","parentId":parent,"items":[{"kind":"folder","id":child},{"kind":"document","id":doc},{"kind":"document","id":other}]}
        ])).unwrap();
        let before = capture(&open_database(root).unwrap()).unwrap();
        let receipt = apply(
            root,
            json!([
                {"action":"moveDocument","space":"library","id":doc,"folderId":child}
            ]),
        )
        .unwrap();
        let after = capture(&open_database(root).unwrap()).unwrap();
        let inverse = request(root, json!({"command":"undo","undoId":receipt["undoId"]})).unwrap();
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), before);
        request(root, json!({"command":"undo","undoId":inverse["undoId"]})).unwrap();
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), after);
    }
    #[test]
    fn invalid_batch_and_stale_revision_are_atomic() {
        let (root, doc, parent) = fixture();
        let root = root.path();
        let first = request(root, json!({"command":"snapshot"})).unwrap();
        let before = capture(&open_database(root).unwrap()).unwrap();
        assert!(apply(
            root,
            json!([
                {"action":"renameFolder","space":"library","id":parent,"name":"不应保留"},
                {"action":"moveDocument","space":"library","id":doc,"folderId":"不存在"}
            ])
        )
        .is_err());
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), before);
        apply(
            root,
            json!([{"action":"renameFolder","space":"library","id":parent,"name":"其他窗口"}]),
        )
        .unwrap();
        assert!(request(root,json!({"command":"apply","expectedRevision":first["revision"],"operations":[{"action":"moveDocument","space":"library","id":doc,"folderId":parent}]})).is_err());
    }
    #[test]
    fn stale_undo_and_cross_library_tokens_never_overwrite() {
        let (root, doc, parent) = fixture();
        let (other, _, _) = fixture();
        let receipt = apply(
            root.path(),
            json!([{"action":"moveDocument","space":"library","id":doc,"folderId":parent}]),
        )
        .unwrap();
        assert!(request(
            other.path(),
            json!({"command":"undo","undoId":receipt["undoId"]})
        )
        .is_err());
        create_document_at(root.path(), "其他窗口的新文档").unwrap();
        let before = capture(&open_database(root.path()).unwrap()).unwrap();
        assert!(request(
            root.path(),
            json!({"command":"undo","undoId":receipt["undoId"]})
        )
        .is_err());
        assert_eq!(
            capture(&open_database(root.path()).unwrap()).unwrap(),
            before
        );
    }
    #[test]
    fn once_is_stable_manual_and_global_switch_does_not_reorder() {
        let (root, doc, parent) = fixture();
        let root = root.path();
        let child = Uuid::now_v7().to_string();
        apply(root,json!([
            {"action":"createFolder","space":"library","id":child,"parentId":parent,"name":"子目录"},
            {"action":"moveDocument","space":"library","id":doc,"folderId":parent}
        ])).unwrap();
        let before = capture(&open_database(root).unwrap()).unwrap();
        request(root, json!({"command":"setFoldersFirst","enabled":true})).unwrap();
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), before);
        let receipt=request(root,json!({"command":"foldersFirstOnce","space":"library","parentId":parent,"items":[{"kind":"document","id":doc},{"kind":"folder","id":child}]})).unwrap();
        let mut db = open_database(root).unwrap();
        let tx = db.transaction().unwrap();
        let children = library_tree_children(&tx, Some(&parent)).unwrap();
        assert_eq!(children[0].id, child);
        drop(tx);
        request(root, json!({"command":"undo","undoId":receipt["undoId"]})).unwrap();
        assert_eq!(capture(&db).unwrap(), before);
        assert_eq!(status(&db).unwrap()["foldersFirst"], true);
    }
    #[test]
    fn aggregate_rename_and_create_with_reused_name_can_undo_and_redo() {
        let (root, _, _) = fixture();
        let root = root.path();
        let a = Uuid::now_v7().to_string();
        let b = Uuid::now_v7().to_string();
        apply(
            root,
            json!([{"action":"createFolder","space":"aggregate","id":a,"name":"A"}]),
        )
        .unwrap();
        let receipt = apply(
            root,
            json!([
                {"action":"renameFolder","space":"aggregate","id":a,"name":"B"},
                {"action":"createFolder","space":"aggregate","id":b,"name":"A"}
            ]),
        )
        .unwrap();
        let after = capture(&open_database(root).unwrap()).unwrap();
        let inverse = request(root, json!({"command":"undo","undoId":receipt["undoId"]})).unwrap();
        request(root, json!({"command":"undo","undoId":inverse["undoId"]})).unwrap();
        assert_eq!(capture(&open_database(root).unwrap()).unwrap(), after);
    }
}
