use super::*;
use std::sync::{Arc, Barrier};
use tempfile::tempdir;

fn eligibility(path: &Path, id: &str) -> (Option<i64>, bool) {
    open_database(path)
        .unwrap()
        .query_row(
            "SELECT blank_draft_number, blank_draft_recyclable = 1 AND cleanup_protected = 0 FROM documents WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap()
}

fn save(path: &Path, id: &str, body: &str) {
    save_document_at(
        path,
        &SaveDocumentInput {
            id: id.into(),
            body: body.into(),
        },
    )
    .unwrap();
}

#[test]
fn concurrent_numbering_is_persistent_library_local_and_never_reuses_a_deleted_number() {
    let directory = tempdir().unwrap();
    let path = directory.path().join("a.idea-vault");
    initialize_vault_at(&path).unwrap();
    let barrier = Arc::new(Barrier::new(8));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            let path = path.clone();
            let barrier = barrier.clone();
            std::thread::spawn(move || {
                barrier.wait();
                (0..4)
                    .map(|_| create_document_at(&path, "").unwrap().title)
                    .collect::<Vec<_>>()
            })
        })
        .collect();
    let mut numbers: Vec<i64> = workers
        .into_iter()
        .flat_map(|worker| worker.join().unwrap())
        .map(|title| title.strip_prefix("无标题 ").unwrap().parse().unwrap())
        .collect();
    numbers.sort_unstable();
    assert_eq!(numbers, (1..=32).collect::<Vec<_>>());
    let removed = list_documents_at(&path).unwrap().remove(0);
    trash_document_at(&path, &removed.id).unwrap();
    // Exercise actual deletion; numbering lives outside document history.
    open_database(&path)
        .unwrap()
        .execute("DELETE FROM documents WHERE id = ?1", [&removed.id])
        .unwrap();
    assert_eq!(create_document_at(&path, "").unwrap().title, "无标题 33");
    assert_eq!(
        create_document_at(&directory.path().join("b.idea-vault"), "")
            .unwrap()
            .title,
        "无标题 1"
    );
}

#[test]
fn body_edit_clear_preserves_default_title_until_first_close_deletes_the_draft() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    let draft = create_document_at(path, "").unwrap();
    assert_eq!(eligibility(path, &draft.id), (Some(1), true));
    save(path, &draft.id, "第一行绝不是标题\n正文");
    let stored = get_document(&open_database(path).unwrap(), &draft.id).unwrap();
    assert_eq!(stored.title, "无标题 1");
    assert!(!stored.title_locked);
    assert!(eligibility(path, &draft.id).1);
    save(path, &draft.id, " \n\t\u{3000}");
    assert_eq!(
        list_documents_at(path).unwrap().len(),
        1,
        "clearing is not deletion"
    );
    assert!(close_first_draft_for_test(path, &draft.id).unwrap());
    assert!(list_documents_at(path).unwrap().is_empty());
    assert!(list_revisions_at(path, &draft.id).unwrap().is_empty());
    assert!(list_trashed_documents_at(path).unwrap().is_empty());
    assert_eq!(create_document_at(path, "").unwrap().title, "无标题 2");
}

#[test]
fn only_untouched_successfully_closed_drafts_return_their_number() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    let first = create_document_at(path, "").unwrap();
    let second = create_document_at(path, "").unwrap();
    assert!(close_first_draft_for_test(path, &first.id).unwrap());
    let next = create_document_at(path, "").unwrap();
    assert_eq!(next.title, first.title);
    assert_ne!(next.id, first.id);
    assert_eq!(get_document(&open_database(path).unwrap(), &second.id).unwrap().title, "无标题 2");
    assert_eq!(create_document_at(path, "").unwrap().title, "无标题 3");
}

#[test]
fn a_manual_title_that_claims_a_returned_number_keeps_it_reserved() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    let blank = create_document_at(path, "").unwrap();
    let written = create_document_at(path, "正文").unwrap();
    assert!(close_first_draft_for_test(path, &blank.id).unwrap());
    for title in [blank.title.as_str(), "后来采用的标题"] {
        apply_manual_title_at(path, &ApplyManualTitleInput {
            document_id: written.id.clone(),
            title: title.to_owned(),
        }).unwrap();
    }
    assert_eq!(create_document_at(path, "").unwrap().title, "无标题 3");
}

#[test]
fn manual_ai_and_same_text_title_decisions_permanently_keep_empty_documents() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    for (origin, requested) in [
        ("manual", "保留标题"),
        ("ai", "AI 标题"),
        ("manual", ""),
        ("ai", ""),
    ] {
        let draft = create_document_at(path, "").unwrap();
        let title = if requested.is_empty() {
            &draft.title
        } else {
            requested
        };
        let applied = apply_document_title_at(
            path,
            &draft.id,
            title,
            origin,
            origin == "manual",
            "before_manual_title",
            "测试标题",
        )
        .unwrap();
        assert_eq!(applied.title_origin, origin);
        assert_eq!(applied.title_locked, origin == "manual");
        assert!(applied.temporary_draft && applied.draft_visible);
        assert!(!eligibility(path, &draft.id).1);
        // Simulate even a complete metadata/title undo; eligibility is not restored.
        open_database(path).unwrap().execute(
            "UPDATE documents SET title = ?1, title_origin = 'temporary', title_locked = 0 WHERE id = ?2",
            params![draft.title, draft.id],
        ).unwrap();
        assert!(!close_first_draft_for_test(path, &draft.id).unwrap());
        assert!(!get_document(&open_database(path).unwrap(), &draft.id).unwrap().temporary_draft);
    }
}

#[test]
fn invalid_title_does_not_consume_draft_eligibility() {
    let directory = tempdir().unwrap();
    let draft = create_document_at(directory.path(), "").unwrap();
    assert!(apply_manual_title_at(
        directory.path(),
        &ApplyManualTitleInput {
            document_id: draft.id.clone(),
            title: " ".into(),
        }
    )
    .is_err());
    assert!(eligibility(directory.path(), &draft.id).1);
}

#[test]
fn manual_organization_move_tags_and_relationships_survive_clearing_and_undo() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    let folder = create_folder_at(
        path,
        &CreateFolderInput {
            name: "保留".into(),
            parent_id: None,
        },
    )
    .unwrap();
    let moved = create_document_at(path, "").unwrap();
    move_document_at(
        path,
        &MoveDocumentInput {
            document_id: moved.id.clone(),
            folder_id: folder.id,
        },
    )
    .unwrap();
    move_document_at(
        path,
        &MoveDocumentInput {
            document_id: moved.id.clone(),
            folder_id: "inbox".into(),
        },
    )
    .unwrap();
    let organized = create_document_at(path, "").unwrap();
    update_manual_organization_at(
        path,
        &UpdateManualOrganizationInput {
            document_id: organized.id.clone(),
            document_type: "资料".into(),
            type_locked: true,
            series_name: "".into(),
            series_locked: false,
            tags: vec![],
        },
    )
    .unwrap();
    let tagged = create_document_at(path, "").unwrap();
    add_manual_tags_at(
        path,
        &AddManualTagsInput {
            document_id: tagged.id.clone(),
            tags: vec!["保留".into()],
        },
    )
    .unwrap();
    open_database(path)
        .unwrap()
        .execute(
            "DELETE FROM document_tags WHERE document_id = ?1",
            [&tagged.id],
        )
        .unwrap();
    let from = create_document_at(path, "").unwrap();
    let to = create_document_at(path, "").unwrap();
    let relation = create_document_relation_at(
        path,
        &CreateDocumentRelationInput {
            from_document_id: from.id.clone(),
            to_document_id: to.id.clone(),
            relation_type: "related_to".into(),
        },
    )
    .unwrap();
    delete_document_relation_at(path, &relation.id).unwrap();
    for kept in [moved, organized, tagged, from, to] {
        assert!(
            !close_first_draft_for_test(path, &kept.id).unwrap(),
            "{} was manually organized",
            kept.title
        );
    }
}

#[test]
fn automatic_aggregate_membership_keeps_eligibility_but_manual_assignment_and_reorder_do_not() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    let automatic = create_document_at(path, "").unwrap();
    auto_assign_document_to_aggregate_at(path, &automatic.id).unwrap();
    assert!(eligibility(path, &automatic.id).1);
    let manually_assigned = create_document_at(path, "").unwrap();
    let folder_id: String = open_database(path)
        .unwrap()
        .query_row(
            "SELECT folder_id FROM aggregate_memberships WHERE document_id = ?1",
            [&manually_assigned.id],
            |row| row.get(0),
        )
        .unwrap();
    assign_document_to_aggregate_at(
        path,
        &AssignDocumentToAggregateInput {
            document_id: manually_assigned.id.clone(),
            folder_id,
        },
    )
    .unwrap();
    assert!(!eligibility(path, &manually_assigned.id).1);
    reorder_documents_at(
        path,
        &ReorderDocumentsInput {
            folder_id: "inbox".into(),
            ordered_document_ids: vec![manually_assigned.id, automatic.id.clone()],
        },
    )
    .unwrap();
    assert!(!eligibility(path, &automatic.id).1);
}

#[test]
fn v21_migration_does_not_guess_eligibility_from_old_title_or_blank_body() {
    let mut connection = Connection::open_in_memory().unwrap();
    connection.execute_batch("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)").unwrap();
    for (version, sql) in [
        MIGRATION_1,
        MIGRATION_2,
        MIGRATION_3,
        MIGRATION_4,
        MIGRATION_5,
        MIGRATION_6,
        MIGRATION_7,
        MIGRATION_8,
        MIGRATION_9,
        MIGRATION_10,
        MIGRATION_11,
    ]
    .into_iter()
    .enumerate()
    {
        run_migration(&mut connection, version as i64 + 1, sql).unwrap();
    }
    run_revision_grouping_migration(&mut connection).unwrap();
    for (version, sql) in [
        MIGRATION_13,
        MIGRATION_14,
        MIGRATION_15,
        MIGRATION_16,
        MIGRATION_17,
        MIGRATION_18,
        MIGRATION_19,
    ]
    .into_iter()
    .enumerate()
    {
        run_migration(&mut connection, version as i64 + 13, sql).unwrap();
    }
    run_required_aggregate_membership_migration(&mut connection).unwrap();
    run_migration(&mut connection, 21, MIGRATION_21).unwrap();
    connection.execute(
        "INSERT INTO documents(id,title,title_origin,body,folder_id,created_at,updated_at,content_hash) VALUES ('old','无标题 1','temporary','','inbox',1,1,'old')", [],
    ).unwrap();
    apply_migrations(&mut connection).unwrap();
    apply_migrations(&mut connection).unwrap();
    let state: (String, Option<i64>, bool) = connection
        .query_row(
            "SELECT title,blank_draft_number,blank_draft_recyclable FROM documents WHERE id='old'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    assert_eq!(state, ("无标题 1".into(), None, false));
    assert_eq!(
        installed_schema_version(&connection).unwrap(),
        SCHEMA_VERSION
    );
}

#[test]
fn failed_creation_rolls_back_number_and_draft_in_the_same_transaction() {
    let directory = tempdir().unwrap();
    let path = directory.path();
    initialize_vault_at(path).unwrap();
    let connection = open_database(path).unwrap();
    connection.execute_batch("CREATE TRIGGER reject_test_draft BEFORE INSERT ON documents BEGIN SELECT RAISE(ABORT, 'test write failure'); END;").unwrap();
    assert!(create_document_at(path, "").is_err());
    connection
        .execute_batch("DROP TRIGGER reject_test_draft;")
        .unwrap();
    assert_eq!(create_document_at(path, "").unwrap().title, "无标题 1");
}
