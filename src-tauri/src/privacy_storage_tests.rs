use super::*;

#[test]
fn private_reference_survives_application_of_a_polish_candidate_to_its_public_host() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    let source = create_document_at(root, "合成私密段落").unwrap();
    let ref_id = Uuid::now_v7().to_string();
    let marker = format!("[[tr-ref:{ref_id}]]");
    let body = format!("普通句子 {marker}。");
    let host = create_document_at(root, &body).unwrap();
    let db = open_database(root).unwrap();
    db.execute("INSERT INTO paragraph_refs(id,document_id,excerpt) VALUES (?1,?2,'合成私密段落')",
        params![ref_id, source.id]).unwrap();
    db.execute("INSERT INTO private_documents VALUES (?1,1)", [&source.id]).unwrap();
    let mut input = ApplyAiPolishInput {
        document_id: host.id.clone(), expected_body: body.clone(),
        new_body: "变通顺的句子 〔私密引用〕。".into(), candidate_id: None, ai_job_id: None,
    };
    assert!(apply_ai_polish_at(root, &input).unwrap_err().contains("段落引用"));
    assert_eq!(get_document(&db, &host.id).unwrap().body, body);
    input.new_body = format!("变通顺的句子 {marker}。");
    assert_eq!(apply_ai_polish_at(root, &input).unwrap().body, input.new_body);
}

#[test]
fn private_tag_merge_history_and_its_migrated_aliases_share_the_undo_visibility_gate() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("tag-history.idea-vault");
    initialize_vault_at(&path).unwrap();
    let first = create_document_at(&path, "封存稿甲").unwrap();
    let second = create_document_at(&path, "公开但待回收的稿件").unwrap();
    for (id, names) in [
        (&first.id, vec!["旧标记", "常用标记"]),
        (&second.id, vec!["旧标记"]),
    ] {
        add_manual_tags_at(
            &path,
            &AddManualTagsInput {
                document_id: id.clone(),
                tags: names.into_iter().map(str::to_owned).collect(),
            },
        )
        .unwrap();
    }
    let tags = list_tags_at(&path).unwrap();
    let source = tags.iter().find(|tag| tag.name == "旧标记").unwrap();
    let target = tags.iter().find(|tag| tag.name == "常用标记").unwrap();
    let merged = merge_tags_at(
        &path,
        &MergeTagsInput {
            source_tag_id: source.id.clone(),
            target_tag_id: target.id.clone(),
        },
    )
    .unwrap();
    let mut db = open_database(&path).unwrap();
    // Old schema versions omitted these alias snapshot fields. Exercise the
    // timestamp / normalized-name fallback against the migrated data.
    db.execute("UPDATE tag_merge_revisions SET source_name_alias_id=NULL,source_name_alias_created_at=NULL WHERE id=?1",[&merged.id]).unwrap();
    crate::privacy::change_visibility(&mut db, &first.id, true).unwrap();
    assert!(list_tag_merge_revisions_at(&path).unwrap().is_empty());
    assert_eq!(
        undo_tag_merge_at(&path, &merged.id).unwrap_err(),
        "标签融合历史不存在"
    );
    let visible = list_tags_at(&path).unwrap();
    assert_eq!(visible[0].document_count, 1);
    assert!(!visible[0].aliases.iter().any(|alias| alias == "旧标记"));
    crate::privacy::change_visibility(&mut db, &second.id, true).unwrap();
    assert!(list_tags_at(&path).unwrap().is_empty());
    assert!(list_tag_merge_revisions_at(&path).unwrap().is_empty());
    crate::privacy::change_visibility(&mut db, &second.id, false).unwrap();
    db.execute(
        "UPDATE documents SET status='trashed' WHERE id=?1",
        [&second.id],
    )
    .unwrap();
    assert!(list_tag_merge_revisions_at(&path).unwrap().is_empty());
    crate::privacy::change_visibility(&mut db, &first.id, false).unwrap();
    assert_eq!(list_tag_merge_revisions_at(&path).unwrap().len(), 1);
    assert_eq!(list_tags_at(&path).unwrap()[0].aliases, vec!["旧标记"]);
}

#[test]
fn private_documents_hide_from_lists_relations_tags_history_and_stale_writes() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path().join("isolated.idea-vault");
    initialize_vault_at(&root).unwrap();
    let public = create_document_at(&root, "公开").unwrap();
    let secret = create_document_at(&root, "只有封存便条含此字串").unwrap();
    let title = apply_manual_title_at(
        &root,
        &ApplyManualTitleInput {
            document_id: secret.id.clone(),
            title: "封存".into(),
        },
    )
    .unwrap();
    add_manual_tags_at(
        &root,
        &AddManualTagsInput {
            document_id: secret.id.clone(),
            tags: vec!["仅封存内容使用".into()],
        },
    )
    .unwrap();
    let relation = create_document_relation_at(
        &root,
        &CreateDocumentRelationInput {
            from_document_id: public.id.clone(),
            to_document_id: secret.id.clone(),
            relation_type: "related_to".into(),
        },
    )
    .unwrap();
    let mut db = open_database(&root).unwrap();
    crate::privacy::change_visibility(&mut db, &secret.id, true).unwrap();
    assert_eq!(list_documents_at(&root).unwrap().len(), 1);
    assert!(get_active_document_at(&root, &secret.id).is_err());
    assert_eq!(
        collection_member_ids(&db, "folder", Some("inbox"), None).unwrap(),
        vec![public.id.clone()]
    );
    assert!(list_title_revisions_at(&root, &secret.id)
        .unwrap()
        .is_empty());
    assert!(list_document_relations_at(&root, &public.id)
        .unwrap()
        .is_empty());
    assert!(list_document_relations_at(&root, &secret.id).is_err());
    assert!(delete_document_relation_at(&root, &relation.id).is_err());
    assert!(!list_tags_at(&root)
        .unwrap()
        .iter()
        .any(|t| t.name == "仅封存内容使用"));
    assert!(aggregate_snapshot_at(&root)
        .unwrap()
        .memberships
        .iter()
        .all(|member| member.document_id != secret.id));
    assert!(save_document_checked_at(
        &root,
        &SaveDocumentCheckedInput {
            id: secret.id.clone(),
            body: "迟到的普通保存".into(),
            expected_body: title.body.clone(),
            force: true,
            passages: Vec::new(),
        }
    )
    .is_err());
    assert!(apply_manual_title_at(
        &root,
        &ApplyManualTitleInput {
            document_id: secret.id.clone(),
            title: "迟到标题".into()
        }
    )
    .is_err());
    crate::privacy::change_visibility(&mut db, &secret.id, false).unwrap();
    assert_eq!(get_document(&db, &secret.id).unwrap().body, title.body);
    assert_eq!(
        list_document_relations_at(&root, &public.id).unwrap()[0].related_title,
        "封存"
    );
    assert_eq!(list_tags_at(&root).unwrap()[0].document_count, 1);
    assert_eq!(list_title_revisions_at(&root, &secret.id).unwrap().len(), 1);
}
