use super::*;
use serde_json::json;

const LIB: &str = "synthetic";
const TEXT: &str = "甲😀\r\n段落。乙";
fn side(db: &Connection, owner: &str, name: &str, ordinal: i32) -> String {
    let id = Uuid::now_v7().to_string();
    db.execute("INSERT INTO side_drafts(id,document_id,name,body,revision,ordinal,created_at,updated_at) VALUES(?1,?2,?3,?4,1,?5,1,1)",
        params![id,owner,name,TEXT,ordinal]).unwrap();
    id
}
fn enqueue(root: &Path, owner: &str, id: &str, name: &str, kind: &str) -> EnqueueAiJobsReceipt {
    enqueue_ai_jobs_at(root,&EnqueueAiJobsInput {
        document_ids:vec![owner.into()], source:"manual".into(),execution_mode:"continuous".into(),
        tasks: vec![AiJobTaskInput{kind:kind.into(),provider:"ollama".into(),model:"synthetic".into(),options:json!({
            "sideDraft":{"id":id,"name":name,"libraryId":LIB,"revision":1},
            "selection":{"selectionStart":5,"selectionEnd":8,"bodyHash":crate::storage::content_hash(TEXT)}
        })}]
    }).unwrap()
}
fn text(db: &Connection, side: &str) -> String {
    db.query_row("SELECT body FROM side_drafts WHERE id=?1", [side], |r| {
        r.get(0)
    })
    .unwrap()
}

#[test]
fn side_queue_uses_side_even_with_blank_main_and_preserves_unicode_range_across_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let main = crate::storage::create_document_at(root, "").unwrap();
    let db = open_database(root).unwrap();
    let a = side(&db, &main.id, "二稿", 1);
    let b = side(&db, &main.id, "提纲", 2);
    let receipt = enqueue(root, &main.id, &a, "二稿", "polish");
    assert_eq!(receipt.created_job_count, 1);
    assert_eq!(
        enqueue(root, &main.id, &a, "二稿", "polish").duplicate_job_count,
        1
    );
    assert_eq!(
        enqueue(root, &main.id, &b, "提纲", "polish").created_job_count,
        1
    );
    let claim = claim_next_ai_job_at(root).unwrap().unwrap();
    assert_eq!(claim.side_body.as_deref(), Some(TEXT));
    assert!(claim.job.document_title.contains("二稿"));
    assert_eq!(claim.job.source_title.as_deref(), Some("二稿"));
    let result =
        json!({"originalText":"段落。","proposal":{"revisedText":"整理稿。","summary":"测试"}});
    complete_ai_job_at(
        root,
        &CompleteAiJobInput {
            id: claim.job.id.clone(),
            attempt_count: 1,
            result,
        },
    )
    .unwrap();
    assert!(apply_at(root, "wrong-library", &claim.job.id).is_err());
    apply_at(root, LIB, &claim.job.id).unwrap();
    assert_eq!(text(&db, &a), "甲😀\r\n整理稿。乙");
    assert_eq!(text(&db, &b), TEXT);
    assert!(apply_at(root, LIB, &claim.job.id).is_err());
    let snapshot: String = db
        .query_row(
            "SELECT body FROM side_draft_revisions WHERE side_id=?1 AND revision=1",
            [&a],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(snapshot, TEXT);
    assert_eq!(
        list_ai_queue_at(root)
            .unwrap()
            .jobs
            .iter()
            .find(|j| j.id == claim.job.id)
            .unwrap()
            .status,
        "applied"
    );
}

#[test]
fn naming_a_side_draft_leaves_its_passages_where_they_are() {
    const PASSAGE: &str = "00000000-0000-4000-8000-000000000001";
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let owner = crate::storage::create_document_at(root, "开头\n旧事\n结尾").unwrap().id;
    let db = open_database(root).unwrap();
    let a = side(&db, &owner, "提纲", 1);
    // The writer's own words repeat the passage, so its text alone would not say which is which.
    let stored = format!("旧事\n\n[[tr-excerpt:{PASSAGE}]]\n");
    db.execute("UPDATE side_drafts SET body=?1 WHERE id=?2", params![stored, a]).unwrap();
    db.execute("INSERT INTO side_passages(id,document_id,side_id,start_at,end_at,tail,text) VALUES(?1,?2,?3,3,5,1,'旧事')",
        params![PASSAGE, owner, a]).unwrap();
    enqueue(root, &owner, &a, "提纲", "title");
    let claim = claim_next_ai_job_at(root).unwrap().unwrap();
    assert_eq!(claim.side_body.as_deref(), Some("旧事\n\n旧事\n"));
    assert_eq!((claim.side_passages[0].from, claim.side_passages[0].to), (4, 6));
    let result = json!({"candidate":{"title":"采访计划"}});
    complete_ai_job_at(root, &CompleteAiJobInput { id: claim.job.id.clone(), attempt_count: 1, result }).unwrap();
    apply_at(root, LIB, &claim.job.id).unwrap();
    assert_eq!(text(&db, &a), stored);
    let name: String = db.query_row("SELECT name FROM side_drafts WHERE id=?1", [&a], |r| r.get(0)).unwrap();
    assert_eq!(name, "采访计划");
}

#[test]
fn side_candidate_cannot_apply_to_main_or_overwrite_another_windows_edits() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let owner = crate::storage::create_document_at(root, "正文原文")
        .unwrap()
        .id;
    let db = open_database(root).unwrap();
    let a = side(&db, &owner, "提纲", 1);
    enqueue(root, &owner, &a, "提纲", "title");
    let claim = claim_next_ai_job_at(root).unwrap().unwrap();
    let result = json!({"candidate":{"title":"采访计划"}});
    complete_ai_job_at(
        root,
        &CompleteAiJobInput {
            id: claim.job.id.clone(),
            attempt_count: 1,
            result,
        },
    )
    .unwrap();
    assert!(apply_ai_title_job_at(
        root,
        &ApplyAiTitleJobInput {
            job_id: claim.job.id.clone(),
            title: "采访计划".into(),
            force: true
        }
    )
    .is_err());
    let owner_before = serde_json::to_value(get_document(&db, &owner).unwrap()).unwrap();
    db.execute(
        "UPDATE side_drafts SET revision=revision+1, body='另一扇窗刚写的文字' WHERE id=?1",
        [&a],
    )
    .unwrap();
    assert!(apply_at(root, LIB, &claim.job.id).is_err());
    assert_eq!(text(&db, &a), "另一扇窗刚写的文字");
    assert_eq!(
        owner_before,
        serde_json::to_value(get_document(&db, &owner).unwrap()).unwrap()
    );
    assert_eq!(
        get_ai_job(&db, &claim.job.id).unwrap().status,
        "awaiting_review"
    );
}

#[test]
fn side_job_rechecks_target_before_dispatch_and_vanishes_with_private_owner() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let owner = crate::storage::create_document_at(root, "不能送给模型的主篇文字")
        .unwrap()
        .id;
    let db = open_database(root).unwrap();
    let a = side(&db, &owner, "侧稿", 1);
    enqueue(root, &owner, &a, "侧稿", "title");
    let claim = claim_next_ai_job_at(root).unwrap().unwrap();
    let target = running_target(root, &claim.job.id, &owner, Some(1))
        .unwrap()
        .unwrap();
    assert_eq!(target.check(&db, &owner).unwrap(), TEXT);
    db.execute("INSERT INTO private_documents VALUES(?1,1)", [&owner])
        .unwrap();
    assert!(target.check(&db, &owner).is_err());
    assert!(list_ai_queue_at(root).unwrap().jobs.is_empty());
    assert!(complete_ai_job_at(
        root,
        &CompleteAiJobInput {
            id: claim.job.id,
            attempt_count: 1,
            result: json!({})
        }
    )
    .is_err());
}
