use super::*;

pub(super) const MIGRATION_25: &str = r#"
CREATE TABLE folder_creation_preferences (
    singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
    ordinary_document_sort TEXT NOT NULL CHECK(ordinary_document_sort IN ('manual', 'created', 'updated', 'title')),
    aggregate_document_sort TEXT NOT NULL CHECK(aggregate_document_sort IN ('manual', 'created', 'updated', 'title'))
);
INSERT INTO folder_creation_preferences VALUES (1, 'manual', 'created');
"#;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderCreationDefaults {
    pub(super) ordinary_document_sort: String,
    pub(super) aggregate_document_sort: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderCreationDefaultsPatch {
    ordinary_document_sort: Option<String>,
    aggregate_document_sort: Option<String>,
}

pub(super) fn defaults(connection: &Connection) -> Result<FolderCreationDefaults, String> {
    connection.query_row("SELECT ordinary_document_sort, aggregate_document_sort FROM folder_creation_preferences WHERE singleton_id = 1", [],
        |row| Ok(FolderCreationDefaults { ordinary_document_sort: row.get(0)?, aggregate_document_sort: row.get(1)? }))
        .map_err(|error| format!("无法读取新建文件夹默认排序：{error}"))
}

#[tauri::command]
pub(crate) async fn get_folder_creation_defaults(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FolderCreationDefaults, String> {
    crate::diagnostics::blocking_request(
        window,
        "get_folder_creation_defaults",
        diagnostic,
        move |root| {
            let connection = open_database(&root)?;
            defaults(&connection)
        },
    )
    .await
}

#[tauri::command]
pub(crate) async fn set_folder_creation_defaults(
    window: WebviewWindow,
    input: FolderCreationDefaultsPatch,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<FolderCreationDefaults, String> {
    crate::diagnostics::blocking_request(
        window,
        "set_folder_creation_defaults",
        diagnostic,
        move |root| save_defaults(&root, input),
    )
    .await
}

fn save_defaults(
    root: &Path,
    input: FolderCreationDefaultsPatch,
) -> Result<FolderCreationDefaults, String> {
    if let Some(sort) = &input.ordinary_document_sort {
        validate_sort_mode(sort)?;
    }
    if let Some(sort) = &input.aggregate_document_sort {
        validate_sort_mode(sort)?;
    }
    let connection = open_database(root)?;
    connection.execute("UPDATE folder_creation_preferences SET ordinary_document_sort = COALESCE(?1, ordinary_document_sort), aggregate_document_sort = COALESCE(?2, aggregate_document_sort) WHERE singleton_id = 1",
        params![input.ordinary_document_sort, input.aggregate_document_sort]).map_err(|error| format!("无法保存新建文件夹默认排序：{error}"))?;
    defaults(&connection)
}

/// Prepend a newly committed item without changing siblings' timestamps or sort mode.
pub(super) fn prepend_library_item(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    item: LibraryTreeItemInput,
) -> Result<(), String> {
    let mut order: Vec<_> = library_tree_children(transaction, parent_id)?
        .into_iter()
        .filter(|row| row.kind != item.kind || row.id != item.id)
        .map(|row| LibraryTreeItemInput {
            kind: row.kind,
            id: row.id,
        })
        .collect();
    order.insert(0, item);
    write_library_tree_order_with_time(transaction, parent_id, &order, None)
}

pub(super) fn prepend_aggregate_item(
    transaction: &Transaction<'_>,
    parent_id: Option<&str>,
    item: LibraryTreeItemInput,
) -> Result<(), String> {
    let mut order: Vec<_> = aggregate_tree_children(transaction, parent_id)?
        .into_iter()
        .filter(|(_, active)| *active)
        .map(|(item, _)| item)
        .filter(|current| current.kind != item.kind || current.id != item.id)
        .collect();
    order.insert(0, item);
    write_aggregate_tree_order_with_time(transaction, parent_id, &order, None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn folder(root: &Path, name: &str, parent: Option<String>) -> StoredFolder {
        create_folder_at(
            root,
            &CreateFolderInput {
                name: name.into(),
                parent_id: parent,
            },
        )
        .unwrap()
    }
    fn aggregate(root: &Path, name: &str, parent: Option<String>) -> StoredAggregateFolder {
        create_aggregate_folder_at(
            root,
            &CreateAggregateFolderInput {
                name: Some(name.into()),
                parent_id: parent,
            },
        )
        .unwrap()
    }

    #[test]
    fn creation_defaults_only_affect_future_folders_and_are_library_scoped() {
        let a = tempdir().unwrap();
        let b = tempdir().unwrap();
        for root in [a.path(), b.path()] {
            initialize_vault_at(root).unwrap();
        }
        let old = folder(a.path(), "以前的普通文件夹", None);
        let old_aggregate = aggregate(a.path(), "以前的总集子文件夹", None);
        assert_eq!(old.sort_mode, "manual");
        assert_eq!(old_aggregate.sort_mode, "created");
        save_defaults(
            a.path(),
            FolderCreationDefaultsPatch {
                ordinary_document_sort: Some("title".into()),
                ..Default::default()
            },
        )
        .unwrap();
        save_defaults(
            a.path(),
            FolderCreationDefaultsPatch {
                aggregate_document_sort: Some("updated".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(folder(a.path(), "新普通", None).sort_mode, "title");
        assert_eq!(aggregate(a.path(), "新总集", None).sort_mode, "updated");
        assert_eq!(
            list_folders_at(a.path())
                .unwrap()
                .iter()
                .find(|f| f.id == old.id)
                .unwrap()
                .sort_mode,
            "manual"
        );
        assert_eq!(
            aggregate_folder_by_id(&open_database(a.path()).unwrap(), &old_aggregate.id)
                .unwrap()
                .unwrap()
                .sort_mode,
            "created"
        );
        assert_eq!(folder(b.path(), "另一库", None).sort_mode, "manual");
        assert!(save_defaults(
            a.path(),
            FolderCreationDefaultsPatch {
                ordinary_document_sort: Some("invalid".into()),
                ..Default::default()
            }
        )
        .is_err());
        assert_eq!(
            defaults(&open_database(a.path()).unwrap())
                .unwrap()
                .ordinary_document_sort,
            "title"
        );
    }

    #[test]
    fn manual_creations_prepend_without_changing_existing_times_or_draft_eligibility() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        initialize_vault_at(root).unwrap();
        let parent = folder(root, "父级", None);
        let first = create_document_in_folder_at(root, "已有正文", &parent.id).unwrap();
        let child = folder(root, "子级", Some(parent.id.clone()));
        let latest = create_document_in_folder_at(root, "", &parent.id).unwrap();
        let mut connection = open_database(root).unwrap();
        let tx = connection.transaction().unwrap();
        assert_eq!(
            library_tree_children(&tx, Some(&parent.id))
                .unwrap()
                .iter()
                .map(|row| row.id.as_str())
                .collect::<Vec<_>>(),
            [&latest.id, &child.id, &first.id]
        );
        assert_eq!(
            get_document(&tx, &first.id).unwrap().updated_at,
            first.updated_at
        );
        assert_eq!(get_document(&tx, &latest.id).unwrap().sequence, 0);
        assert!(get_document(&tx, &latest.id).unwrap().temporary_draft);
        assert!(!get_document(&tx, &latest.id).unwrap().draft_visible);
        let actual_time: i64 = tx
            .query_row(
                "SELECT updated_at FROM folders WHERE id = ?1",
                [&child.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(actual_time, child.updated_at);
    }

    #[test]
    fn aggregate_siblings_prepend_independently_of_their_internal_document_sort() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        initialize_vault_at(root).unwrap();
        let parent = aggregate(root, "总集父级", None);
        let first = aggregate(root, "旧子级", Some(parent.id.clone()));
        let latest = aggregate(root, "新子级", Some(parent.id.clone()));
        let mut connection = open_database(root).unwrap();
        let tx = connection.transaction().unwrap();
        let order = aggregate_tree_children(&tx, Some(&parent.id)).unwrap();
        assert_eq!(
            order
                .iter()
                .map(|(item, _)| item.id.as_str())
                .collect::<Vec<_>>(),
            [&latest.id, &first.id]
        );
        assert_eq!(
            aggregate_folder_by_id(&tx, &parent.id)
                .unwrap()
                .unwrap()
                .sort_mode,
            "created"
        );
        assert_eq!(
            aggregate_folder_by_id(&tx, &first.id)
                .unwrap()
                .unwrap()
                .updated_at,
            first.updated_at
        );
    }

    #[test]
    fn automatic_aggregate_uses_defaults_and_manual_insertions_preserve_hidden_drafts() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        initialize_vault_at(root).unwrap();
        save_defaults(
            root,
            FolderCreationDefaultsPatch {
                aggregate_document_sort: Some("manual".into()),
                ..Default::default()
            },
        )
        .unwrap();
        let first = create_document_at(root, "已有正文").unwrap();
        let hidden = create_document_at(root, "").unwrap();
        let mut connection = open_database(root).unwrap();
        let tx = connection.transaction().unwrap();
        let aggregate_id: String = tx
            .query_row(
                "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
                [&hidden.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(
            aggregate_folder_by_id(&tx, &aggregate_id)
                .unwrap()
                .unwrap()
                .sort_mode,
            "manual"
        );
        let all = aggregate_tree_children(&tx, Some(&aggregate_id)).unwrap();
        assert!(
            all.iter()
                .position(|(item, _)| item.id == hidden.id)
                .unwrap()
                < all
                    .iter()
                    .position(|(item, _)| item.id == first.id)
                    .unwrap()
        );
        let actual = get_document(&tx, &hidden.id).unwrap();
        assert!(!actual.draft_visible);
        assert!(actual.temporary_draft);
    }

    #[test]
    fn v25_migration_adds_defaults_without_reordering_existing_folders_or_documents() {
        let directory = tempdir().unwrap();
        let root = directory.path();
        initialize_vault_at(root).unwrap();
        let old = folder(root, "已有文件夹", None);
        let old_aggregate = aggregate(root, "已有总集", None);
        let document = create_document_in_folder_at(root, "原正文", &old.id).unwrap();
        let mut connection = open_database(root).unwrap();
        let old_aggregate = aggregate_folder_by_id(&connection, &old_aggregate.id)
            .unwrap()
            .unwrap();
        connection.execute_batch("DROP TABLE folder_creation_preferences; DELETE FROM schema_migrations WHERE version = 25;").unwrap();
        run_migration(&mut connection, 25, MIGRATION_25).unwrap();
        let restored = get_document(&connection, &document.id).unwrap();
        assert_eq!(restored.body, document.body);
        assert_eq!(
            (
                restored.tree_rank,
                restored.updated_at,
                restored.temporary_draft
            ),
            (
                document.tree_rank,
                document.updated_at,
                document.temporary_draft
            )
        );
        let actual = aggregate_folder_by_id(&connection, &old_aggregate.id)
            .unwrap()
            .unwrap();
        assert_eq!(
            (actual.tree_rank, actual.sort_mode, actual.updated_at),
            (
                old_aggregate.tree_rank,
                old_aggregate.sort_mode,
                old_aggregate.updated_at
            )
        );
        assert_eq!(
            defaults(&connection).unwrap().aggregate_document_sort,
            "created"
        );
    }
}
