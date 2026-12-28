use super::*;
use rusqlite::params;
use sha2::{Digest, Sha256};

fn path(project: &Path, run: Option<&str>) -> PathBuf {
    let base = project.join(".local/manual-acceptance");
    match run {
        Some(run) => base.join("qa").join(run).join(DIRECTORY),
        None => base.join(DIRECTORY),
    }
}

fn body(db: &Connection, id: &str) -> String {
    db.query_row("SELECT body FROM documents WHERE id=?1", [id], |r| r.get(0))
        .unwrap()
}

fn count(db: &Connection, query: &str) -> i64 {
    db.query_row(query, [], |r| r.get(0)).unwrap()
}

#[test]
fn prepared_fixtures_have_independent_identity_and_real_resources() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), None);
    let status = prepare_at(project.path(), &root).unwrap();
    let qa = path(project.path(), Some("人工复验-01"));
    let copy = prepare_at(project.path(), &qa).unwrap();
    assert_ne!(status.vault_id, copy.vault_id);
    assert_eq!(
        status,
        Status {
            vault_id: status.vault_id.clone(),
            ..copy
        }
    );
    let db = readonly(&root).unwrap();
    let overview = body(&db, &status.overview_id);
    assert!(!overview.contains("{{"));
    let images = crate::asset::parse_asset_markdown_references(&overview);
    assert!(overview.contains("U~~审查~~\n### 建议亲手试的三件事"));
    assert_eq!(images.len(), 3);
    assert_eq!(images[1].asset_id, images[2].asset_id);
    let mut dimensions = Vec::new();
    for reference in &images {
        let image = crate::asset::get_image_asset_at(&root, &reference.asset_id)
            .unwrap()
            .unwrap();
        let payload =
            fs::read(crate::asset::verify_image_asset_file(&root, &image).unwrap()).unwrap();
        assert_eq!(&payload[..8], b"\x89PNG\r\n\x1a\n");
        let width = u32::from_be_bytes(payload[16..20].try_into().unwrap());
        let height = u32::from_be_bytes(payload[20..24].try_into().unwrap());
        dimensions.push((width, height));
    }
    assert!(dimensions.contains(&(128, 128)) && dimensions.contains(&(96, 576)));
    let files = crate::file_snapshot::references(&overview);
    assert_eq!(files.len(), 1);
    let file = crate::file_snapshot::get_at(&root, &files[0].asset_id).unwrap();
    let stored = crate::file_snapshot::verify_at(&root, &file).unwrap();
    assert_eq!(
        fs::read(stored).unwrap(),
        fs::read(&file.source_path).unwrap()
    );
    assert!(file.source_path.contains("站台观察单.txt"));
    assert_eq!(count(&db, "SELECT COUNT(*) FROM document_assets"), 13);
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM document_file_snapshots"),
        2
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM document_relations"), 1);
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title_origin='temporary'
        AND title_locked=0 AND draft_closed=1 AND draft_visible=1 AND blank_draft_number=1 AND length(body)>0 AND proposed_title IS NULL"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='无标题 2' AND body=''
        AND title_origin='temporary' AND blank_draft_number=2 AND cleanup_protected=0 AND draft_closed=1"), 1);
    assert_eq!(status.batch, "M37");
    assert!(overview.contains("窗口叠放、同库粘回原图和剪切摘录"));
    let reuse: String = db.query_row("SELECT body FROM documents WHERE title='原图粘回练习'", [], |r| r.get(0)).unwrap();
    assert_eq!(reuse.matches("](thoughtrail-asset://").count(), 1);
    assert!(reuse.contains(" \"tr-width=360\")") && !reuse.contains("{{"));
    assert_eq!(count(&db, "SELECT count(*) FROM side_drafts s JOIN documents d ON d.id=s.document_id
        WHERE d.title='摘录剪切练习' AND s.name='剪切收集' AND s.archived_at IS NULL"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='无标题 18' AND length(body)>0"), 1);
    assert!(overview.contains("粘贴图片替换选区、多段摘录和采纳拟题"));
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title IN ('无标题 14','无标题 15','无标题 16','无标题 17')
        AND title_origin='temporary' AND title_locked=0 AND draft_visible=1 AND proposed_title IS NOT NULL
        AND proposed_body_hash=content_hash"), 4);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='无标题 13' AND proposed_title IS NULL AND length(body)>0"), 1);
    assert_eq!(count(&db, "SELECT count(*) FROM side_drafts s JOIN documents d ON d.id=s.document_id
        WHERE d.title='多段摘录练习' AND s.name='摘录收集' AND s.archived_at IS NULL"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='图片替换练习' AND body LIKE '%【把这几个字换成图片】%'"), 1);
    assert!(overview.contains("竖图尺寸和多段选择"));
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='长稿到底'"), 1);
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title='长稿滚过文末'"), 0);
    let gallery: String = db.query_row("SELECT body FROM documents WHERE title='长图对照'", [], |r| r.get(0)).unwrap();
    assert_eq!(gallery.matches("](thoughtrail-asset://").count(), 5);
    assert_eq!(gallery.matches(" \"tr-width=480\")").count(), 1);
    assert!(!gallery.contains("{{"));
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE title IN ('无标题 10','无标题 11','无标题 12')
        AND title_origin='temporary' AND title_locked=0 AND proposed_title IS NULL AND length(body)>0"), 3);
    let m34_home: String = db.query_row("SELECT id FROM documents WHERE title='M34 本轮验收'", [], |r| r.get(0)).unwrap();
    assert!(overview.contains("并排写正文和侧稿"));
    assert!(overview.contains("收起侧稿和归档侧稿"));
    assert_eq!(db.query_row("SELECT count(*) FROM side_drafts WHERE document_id=?1 AND archived_at IS NULL",
        [&m34_home], |r| r.get::<_, i64>(0)).unwrap(), 2);
    assert_eq!(db.query_row("SELECT name FROM side_drafts WHERE document_id=?1 AND archived_at IS NOT NULL",
        [&m34_home], |r| r.get::<_, String>(0)).unwrap(), "上周记录");
    assert!(overview.contains("灯塔交接记"));
    assert_eq!(count(&db, "SELECT count(*) FROM side_drafts s JOIN documents d ON d.id=s.document_id
        WHERE d.title='灯塔交接记' AND s.name IN ('采访提纲','二稿') AND length(s.body)>0"), 2);
    let route: String = db
        .query_row(
            "SELECT body FROM documents WHERE title='河岸路线'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(route.matches("水尺").count(), 4);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) FROM documents WHERE body LIKE '%野菱七六%'"
        ),
        1
    );
    assert_eq!(count(&db, "SELECT COUNT(*) FROM documents WHERE proposed_title='雾散后的班船' AND proposed_body_hash=content_hash"), 1);
    let copy_doc = body(&readonly(&qa).unwrap(), &status.overview_id);
    assert_eq!(copy_doc, overview);
}

#[test]
fn prepare_and_scoped_restore_respect_edits_and_preferences() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("rebuild"));
    let initial = prepare_at(project.path(), &root).unwrap();
    let db = storage::open_database(&root).unwrap();
    let outside = storage::create_document_at(&root, "我在未整理里试写的内容").unwrap();
    let samples: String = db
        .query_row(
            "SELECT folder_id FROM documents WHERE id=?1",
            [&initial.draft_id],
            |r| r.get(0),
        )
        .unwrap();
    let scratch_inside =
        storage::create_document_in_folder_at(&root, "作者的批次内试写", &samples).unwrap();
    let first_body = body(&db, &initial.draft_id);
    let overview = body(&db, &initial.overview_id);
    db.execute(
        "UPDATE documents SET body='我给常驻索引补了几句' WHERE id=?1",
        [&initial.overview_id],
    )
    .unwrap();
    db.execute("UPDATE documents SET folder_id='inbox',status='trashed',title='已试过命名',body='初次试写' WHERE id=?1", [&initial.draft_id]).unwrap();
    db.execute(
        "UPDATE documents SET proposed_title='应清除的旧拟题' WHERE id=?1",
        [&initial.draft_id],
    )
    .unwrap();
    db.execute("DELETE FROM documents WHERE id=?1", [&initial.home_id])
        .unwrap();
    db.execute(
        "UPDATE folders SET name='试改批次名' WHERE id=?1",
        [&initial.batch_folder_id],
    )
    .unwrap();
    db.execute_batch(
        "INSERT INTO folders(id,name,rank,created_at,updated_at)
        SELECT 'custom-batch','M27','old',1,1;
        UPDATE resource_preferences SET snapshot_limit_bytes=3145728;
        UPDATE aggregate_settings SET capacity_limit=7, root_sort_mode='title';
        UPDATE organization_control SET folders_first=1;
        UPDATE ai_queue_state SET paused=1;",
    )
    .unwrap();
    assert_eq!(prepare_at(project.path(), &root).unwrap(), initial);
    assert_eq!(body(&db, &initial.draft_id), "初次试写");
    assert_eq!(body(&db, &initial.overview_id), "我给常驻索引补了几句");
    seed::restore(&root, &initial.vault_id, Scope::Batch).unwrap();
    assert_eq!(body(&db, &initial.draft_id), first_body);
    assert_eq!(body(&db, &initial.overview_id), "我给常驻索引补了几句");
    assert_eq!(body(&db, &outside.id), "我在未整理里试写的内容");
    assert_eq!(body(&db, &scratch_inside.id), "作者的批次内试写");
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM folders WHERE id='custom-batch' AND name='M27'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM documents WHERE title='M28 本轮验收'"
        ),
        1
    );
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM documents WHERE proposed_title='应清除的旧拟题'"
        ),
        0
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    // A second restore may repeat after the author accidentally clicks twice.
    seed::restore(&root, &initial.vault_id, Scope::Batch).unwrap();
    let ordinary_source = project.path().join("测试用的外部原件.txt");
    fs::write(&ordinary_source, "仅供导入").unwrap();
    let attached = crate::file_snapshot::import_at(&root, &ordinary_source).unwrap();
    let owned_payload = root.join(attached.relative_path);
    assert!(owned_payload.is_file());
    db.execute(
        "INSERT INTO paragraph_refs(id,document_id,excerpt) VALUES('removed-source','former-document','已删除试稿的摘录')",
        [],
    ).unwrap();
    seed::restore(&root, &initial.vault_id, Scope::All).unwrap();
    assert_eq!(count(&db, "SELECT COUNT(*) FROM paragraph_refs"), 0);
    assert_eq!(body(&db, &initial.overview_id), overview);
    assert_eq!(
        count(
            &db,
            "SELECT count(*) FROM documents WHERE body IN ('我在未整理里试写的内容', '作者的批次内试写', '初次试写')"
        ),
        0
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM folders WHERE id='custom-batch'"),
        0
    );
    assert_eq!(
        count(&db, "SELECT snapshot_limit_bytes FROM resource_preferences"),
        3145728
    );
    assert_eq!(
        count(
            &db,
            "SELECT capacity_limit FROM aggregate_settings WHERE root_sort_mode='title'"
        ),
        7
    );
    assert_eq!(
        count(&db, "SELECT folders_first FROM organization_control"),
        1
    );
    assert_eq!(count(&db, "SELECT paused FROM ai_queue_state"), 1);
    assert_eq!(
        count(&db, "SELECT count(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM resource_cleanup_pending"),
        0
    );
    assert!(!owned_payload.exists());
    assert_eq!(fs::read_to_string(ordinary_source).unwrap(), "仅供导入");
    assert_eq!(
        Location::resolve(project.path(), &root)
            .unwrap()
            .owner()
            .unwrap()
            .vault_id,
        initial.vault_id
    );
}

#[test]
fn restoring_a_missing_sample_does_not_take_an_authors_numbered_title() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("reserved-number"));
    let status = prepare_at(project.path(), &root).unwrap();
    let db = storage::open_database(&root).unwrap();
    let original = body(&db, &status.draft_id);
    let reserved: i64 = db
        .query_row(
            "SELECT blank_draft_number FROM documents WHERE id=?1",
            [&status.draft_id],
            |row| row.get(0),
        )
        .unwrap();
    db.execute("DELETE FROM documents WHERE id=?1", [&status.draft_id])
        .unwrap();
    let independent = storage::create_document_at(&root, "作者自己的巡河手记").unwrap();
    let title = format!("无标题 {reserved}");
    db.execute(
        "UPDATE documents SET title=?2,title_origin='manual',title_locked=1 WHERE id=?1",
        params![independent.id, title],
    )
    .unwrap();
    seed::restore(&root, &status.vault_id, Scope::Batch).unwrap();
    let matching: Vec<String> = db
        .prepare("SELECT id FROM documents WHERE title=?1")
        .unwrap()
        .query_map([title], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(matching, [independent.id]);
    assert_eq!(body(&db, &status.draft_id), original);
}

#[test]
#[ignore = "requires a previous development build's acceptance helper"]
fn upgrades_a_fixture_created_by_the_previous_native_helper() {
    let helper = std::env::var_os("THOUGHTRAIL_PREVIOUS_ACCEPTANCE_HELPER").expect(
        "set THOUGHTRAIL_PREVIOUS_ACCEPTANCE_HELPER to the previous development build's helper",
    );
    let cases = project().join(".local/manual-acceptance/qa");
    fs::create_dir_all(&cases).unwrap();
    let case = tempfile::Builder::new()
        .prefix("previous-native-")
        .tempdir_in(cases)
        .unwrap();
    let root = case.path().join(DIRECTORY);
    let previous = std::process::Command::new(helper)
        .arg("--prepare")
        .arg(&root)
        .output()
        .unwrap();
    assert!(
        previous.status.success(),
        "{}",
        String::from_utf8_lossy(&previous.stderr)
    );
    let previous: Value = serde_json::from_slice(&previous.stdout).unwrap();
    let old_home = previous["homeId"].as_str().unwrap();
    let id = previous["vaultId"].as_str().unwrap();
    let original = "上一版作者保留的两段。  \r\n第二段。\r\n";
    let original_hash = format!("{:x}", Sha256::digest(original.as_bytes()));
    let old_version = {
        let db = storage::open_database(&root).unwrap();
        db.execute(
            "UPDATE documents SET body=?2,content_hash=?3 WHERE id=?1",
            params![old_home, original, original_hash],
        )
        .unwrap();
        count(&db, "SELECT MAX(version) FROM schema_migrations")
    };
    let pending = prepare_at(project(), &root).unwrap();
    assert!(pending.pending_upgrade);
    assert_eq!(pending.vault_id, id);
    assert_ne!(pending.batch, previous["batch"].as_str().unwrap());
    {
        let db = readonly(&root).unwrap();
        assert_eq!(
            count(&db, "SELECT MAX(version) FROM schema_migrations"),
            old_version
        );
        assert_eq!(body(&db, old_home), original);
    }
    storage::initialize_vault_at(&root).unwrap();
    seed::install_new_batches(&root, id).unwrap();
    let ready = prepare_at(project(), &root).unwrap();
    assert!(!ready.pending_upgrade);
    assert_eq!(ready.home_id, pending.home_id);
    let db = readonly(&root).unwrap();
    assert_eq!(
        count(&db, "SELECT MAX(version) FROM schema_migrations"),
        storage::SCHEMA_VERSION
    );
    assert_eq!(
        count(&db, "SELECT COUNT(*) FROM pragma_foreign_key_check"),
        0
    );
    assert_eq!(body(&db, old_home), original);
    assert!(!body(&db, &ready.home_id).is_empty());
    let backups = root.join("backups");
    let records = fs::read_dir(&backups)
        .unwrap()
        .map(Result::unwrap)
        .map(|entry| entry.path());
    let record: Value = records
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .filter_map(|path| serde_json::from_slice(&fs::read(path).unwrap()).ok())
        .find(|record: &Value| {
            record["kind"] == "migration" && record["schemaVersion"] == old_version
        })
        .expect("the old schema should have its own migration backup");
    let backup_file =
        checked_path(&backups, Path::new(record["fileName"].as_str().unwrap())).unwrap();
    let backup_db =
        Connection::open_with_flags(backup_file, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    assert_eq!(body(&backup_db, old_home), original);
    assert_eq!(
        count(&backup_db, "SELECT MAX(version) FROM schema_migrations"),
        old_version
    );
}

#[test]
fn unrelated_targets_foreign_databases_and_unexpected_ids_are_never_adopted() {
    let project = tempfile::tempdir().unwrap();
    for target in [
        project.path().join(DIRECTORY),
        project.path().join(".local/other").join(DIRECTORY),
        project
            .path()
            .join(".local/manual-acceptance/qa")
            .join(DIRECTORY),
        project
            .path()
            .join(".local/manual-acceptance/qa/a/b")
            .join(DIRECTORY),
    ] {
        assert!(prepare_at(project.path(), &target).is_err());
        assert!(!target.exists());
    }
    let foreign_project = tempfile::tempdir().unwrap();
    let other = path(foreign_project.path(), None);
    assert!(prepare_at(project.path(), &other).is_err());
    assert!(!other.exists());
    let unowned = path(project.path(), None);
    fs::create_dir_all(&unowned).unwrap();
    fs::write(unowned.join("我的原有文件"), "原样保留").unwrap();
    assert!(prepare_at(project.path(), &unowned).is_err());
    assert!(!unowned.join("vault.sqlite3").exists());
    assert_eq!(
        fs::read_to_string(unowned.join("我的原有文件")).unwrap(),
        "原样保留"
    );

    let qa = path(project.path(), Some("identity"));
    let status = prepare_at(project.path(), &qa).unwrap();
    let wrong = Uuid::now_v7().to_string();
    assert!(owned_location(project.path(), &qa, &wrong).is_none());
    assert!(seed::restore(&qa, &wrong, Scope::All).is_err());
    let db = storage::open_database(&qa).unwrap();
    db.execute("UPDATE manual_acceptance_owner SET vault_id=?1", [wrong])
        .unwrap();
    assert!(owned_location(project.path(), &qa, &status.vault_id).is_none());
    assert!(prepare_at(project.path(), &qa).is_err());
    assert!(!body(&db, &status.home_id).is_empty());
}

#[test]
fn only_the_daily_fixture_reads_bounded_author_preferences() {
    let project = tempfile::tempdir().unwrap();
    let daily = path(project.path(), None);
    let qa = path(project.path(), Some("preferences"));
    let daily_id = prepare_at(project.path(), &daily).unwrap().vault_id;
    let qa_id = prepare_at(project.path(), &qa).unwrap().vault_id;
    let daily = owned_location(project.path(), &daily, &daily_id).unwrap();
    let qa = owned_location(project.path(), &qa, &qa_id).unwrap();
    assert!(read_preferences(&daily).unwrap().is_none());
    let file = daily.root.parent().unwrap().join("author-preferences.json");
    fs::write(
        &file,
        "\u{feff}{\"values\":{\"editor\":\"中文\"},\"ignored\":42}",
    )
    .unwrap();
    fs::write(
        qa.root.parent().unwrap().join("author-preferences.json"),
        b"wrong",
    )
    .unwrap();
    assert_eq!(
        read_preferences(&daily).unwrap().unwrap(),
        serde_json::json!({"values":{"editor":"中文"}})
    );
    assert!(read_preferences(&qa).unwrap().is_none());
    fs::write(&file, vec![b' '; 256 * 1024 + 1]).unwrap();
    assert!(read_preferences(&daily).is_err());
}

#[test]
fn a_failed_batch_is_atomic_and_can_be_retried() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("retry"));
    let status = prepare_at(project.path(), &root).unwrap();
    let db = storage::open_database(&root).unwrap();
    db.execute(
        "UPDATE documents SET body=?2 WHERE id=?1",
        params![status.home_id, "保留至整批恢复成功"],
    )
    .unwrap();
    db.execute_batch(
        "CREATE TRIGGER prevent_seed BEFORE INSERT ON manual_acceptance_batches
        BEGIN SELECT RAISE(ABORT,'injected failure'); END;",
    )
    .unwrap();
    assert!(seed::restore(&root, &status.vault_id, Scope::Batch).is_err());
    assert_eq!(body(&db, &status.home_id), "保留至整批恢复成功");
    db.execute_batch("DROP TRIGGER prevent_seed").unwrap();
    seed::restore(&root, &status.vault_id, Scope::Batch).unwrap();
    assert_ne!(body(&db, &status.home_id), "保留至整批恢复成功");
}

#[test]
fn directories_published_by_concurrent_preparers_share_one_complete_identity() {
    let project = tempfile::tempdir().unwrap();
    let target = path(project.path(), Some("parallel"));
    std::thread::scope(|s| {
        let first = s.spawn(|| prepare_at(project.path(), &target).unwrap());
        let second = s.spawn(|| prepare_at(project.path(), &target).unwrap());
        assert_eq!(first.join().unwrap(), second.join().unwrap());
    });
    let db = readonly(&target).unwrap();
    assert_eq!(
        count(&db, "SELECT count(*) FROM manual_acceptance_owner"),
        1
    );
    assert_eq!(count(&db, "SELECT count(*) FROM documents"), 59);
    assert_eq!(
        count(&db, "SELECT count(*) FROM manual_acceptance_batches"),
        10
    );
}

#[test]
fn portable_qa_uses_the_guest_known_folder_and_never_adopts_the_author_library() {
    let dir = tempfile::tempdir().unwrap();
    let local_data = dir.path().join("客体用户本地数据");
    fs::create_dir(&local_data).unwrap();
    let missing_project = dir.path().join("主机路径在客体不存在");
    let sandbox = local_data.join(SANDBOX_DIR);
    let qa = path(&sandbox, Some("独立复验"));
    let resolve = |path: &Path| Location::resolve_in(&missing_project, Some(&local_data), path);
    let status = prepare_location(resolve(&qa).unwrap()).unwrap();
    let location = resolve(&qa).unwrap();
    assert_eq!(location.owner().unwrap().vault_id, status.vault_id);
    assert_eq!(prepare_location(resolve(&qa).unwrap()).unwrap(), status);
    fs::write(
        location
            .root
            .parent()
            .unwrap()
            .join("author-preferences.json"),
        b"invalid",
    )
    .unwrap();
    assert!(read_preferences(&location).unwrap().is_none());
    for blocked in [
        path(&sandbox, None),
        sandbox.join(".local/manual-acceptance/qa").join(DIRECTORY),
        path(&local_data.join("other"), Some("run")),
        path(&dir.path().join(SANDBOX_DIR), Some("run")),
    ] {
        assert!(resolve(&blocked).is_err());
        assert!(!blocked.exists());
    }
    assert!(Location::resolve_in(&missing_project, None, &qa).is_err());
    let host_project = dir.path().join("宿主项目");
    fs::create_dir(&host_project).unwrap();
    let host = path(&host_project, Some("独立复验"));
    let host_status = prepare_at(&host_project, &host).unwrap();
    assert_ne!(host_status.vault_id, status.vault_id);
    fs::copy(host.join(MARKER), location.root.join(MARKER)).unwrap();
    assert!(location.owner().is_err());
}

#[cfg(windows)]
#[test]
fn a_locked_old_payload_does_not_hide_a_committed_restore() {
    use std::os::windows::fs::OpenOptionsExt;

    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("locked-payload"));
    let status = prepare_at(project.path(), &root).unwrap();
    let db = storage::open_database(&root).unwrap();
    let original = project.path().join("外部原文件.txt");
    fs::write(&original, "原件不参与重建").unwrap();
    let imported = crate::file_snapshot::import_at(&root, &original).unwrap();
    let payload = root.join(&imported.relative_path);
    let held = fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&payload)
        .unwrap();
    db.execute(
        "UPDATE documents SET body='待复位的首页' WHERE id=?1",
        [&status.home_id],
    )
    .unwrap();
    seed::restore(&root, &status.vault_id, Scope::All).unwrap();
    assert_ne!(body(&db, &status.home_id), "待复位的首页");
    assert_eq!(
        count(&db, "SELECT count(*) FROM resource_cleanup_pending"),
        1
    );
    drop(held);
    seed::restore(&root, &status.vault_id, Scope::All).unwrap();
    assert_eq!(
        count(&db, "SELECT count(*) FROM resource_cleanup_pending"),
        0
    );
    assert!(!payload.exists());
    assert_eq!(fs::read_to_string(&original).unwrap(), "原件不参与重建");
}

#[test]
fn new_delivery_discards_previous_trials_then_same_batch_reopens_in_place() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("批次切换"));
    let original = prepare_at(project.path(), &root).unwrap();
    let archives = root.parent().unwrap().join("archives");
    let historical = archives.join("旧交付");
    fs::create_dir_all(&historical).unwrap();
    fs::write(historical.join("留存记录"), "上次明确归档的试写").unwrap();
    let old = &original.vault_id;
    let window = Uuid::now_v7().to_string();
    let other = Uuid::now_v7().to_string();
    let other_window = Uuid::now_v7().to_string();
    let record = serde_json::json!({"id":window,"libraryId":old,"libraryPath":root,
        "payload":{"version":1,"bodies":[{"body":"未落盘的恢复文本"}]}});
    let foreign = serde_json::json!({"id":other_window,"libraryId":other,"libraryPath":project.path().join("旁库.idea-vault"),
        "payload":{"version":1}});
    let journal = project.path().join("window-session-v1.json");
    let saved = serde_json::json!({"version":1,"windows":{&window:&record,&other_window:&foreign},
        "organizer":{"recentTabs":{old:[{"id":"old-tab"}]}, "layouts":{"layout":{"name":"组合","windows":[&foreign,&record]}},
        "groups":{"pair":{"name":"两库","members":[&window,&other_window]}}}});
    fs::write(&journal, serde_json::to_vec(&saved).unwrap()).unwrap();
    {
        let db = storage::open_database(&root).unwrap();
        db.execute(
            "DELETE FROM manual_acceptance_batches WHERE name=?1",
            [original.batch],
        )
        .unwrap();
        db.execute(
            "UPDATE documents SET body='跨批前试写' WHERE id=?1",
            [&original.overview_id],
        )
        .unwrap();
        db.execute(
            "UPDATE resource_preferences SET snapshot_limit_bytes=3145728",
            [],
        )
        .unwrap();
        db.execute(
            "INSERT INTO workspace_pinned_documents(document_id,position) VALUES(?1,1)",
            [&original.home_id],
        )
        .unwrap();
    }
    let run =
        || delivery::rotate(Location::resolve(project.path(), &root).unwrap(), &journal).unwrap();
    fs::write(&journal, b"partial recovery record").unwrap();
    assert!(
        delivery::rotate(Location::resolve(project.path(), &root).unwrap(), &journal).is_err()
    );
    assert_eq!(
        body(&readonly(&root).unwrap(), &original.overview_id),
        "跨批前试写"
    );
    assert_eq!(fs::read(&journal).unwrap(), b"partial recovery record");
    fs::write(&journal, serde_json::to_vec(&saved).unwrap()).unwrap();
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        let held = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(3)
            .open(root.join("vault.sqlite3"))
            .unwrap();
        assert!(
            delivery::rotate(Location::resolve(project.path(), &root).unwrap(), &journal).is_err()
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&journal).unwrap()).unwrap(),
            saved
        );
        assert_eq!(
            body(&readonly(&root).unwrap(), &original.overview_id),
            "跨批前试写"
        );
        drop(held);
    }
    storage::open_database(&root)
        .unwrap()
        .execute("UPDATE resource_preferences SET snapshot_limit_bytes=4194304", [])
        .unwrap();
    let fresh = run();
    assert_ne!(fresh.vault_id, *old);
    assert_eq!(fs::read_dir(&archives).unwrap().count(), 1);
    assert_eq!(fs::read_to_string(historical.join("留存记录")).unwrap(), "上次明确归档的试写");
    assert!(!root.parent().unwrap().join(format!(".replaced-manual-acceptance-{}", fresh.vault_id)).exists());
    assert!(!root.join(".discard-previous-vault").exists());
    let active: Value = serde_json::from_slice(&fs::read(&journal).unwrap()).unwrap();
    assert!(active["windows"].get(&window).is_none());
    assert_eq!(active["windows"][&other_window], foreign);
    assert_eq!(
        active["organizer"]["groups"]["pair"]["members"],
        serde_json::json!([other_window])
    );
    assert_eq!(
        active["organizer"]["layouts"]["layout"]["windows"],
        serde_json::json!([foreign])
    );
    let db = storage::open_database(&root).unwrap();
    assert_ne!(body(&db, &fresh.overview_id), "跨批前试写");
    assert_eq!(
        count(&db, "SELECT snapshot_limit_bytes FROM resource_preferences"),
        4194304
    );
    assert_eq!(
        count(&db, "SELECT count(*) FROM workspace_pinned_documents"),
        0
    );
    db.execute(
        "UPDATE documents SET body='同批继续写' WHERE id=?1",
        [&fresh.home_id],
    )
    .unwrap();
    drop(db);
    assert_eq!(run(), fresh);
    assert_eq!(
        body(&readonly(&root).unwrap(), &fresh.home_id),
        "同批继续写"
    );
    assert_eq!(
        fs::read_dir(root.parent().unwrap().join("archives"))
            .unwrap()
            .count(),
        1
    );
}

#[test]
fn interrupted_exchange_recovers_owned_data_and_keeps_legacy_archives() {
    for legacy in [false, true] {
        let project = tempfile::tempdir().unwrap();
        let root = path(project.path(), Some("publication"));
        let parent = root.parent().unwrap();
        let previous = prepare_at(project.path(), &root).unwrap();
        let location = Location::resolve(project.path(), &root).unwrap();
        let journal = parent.join("window-session-v1.json");
        let next = parent.join(".next-manual-acceptance");
        fs::create_dir(&next).unwrap();
        let next_id = populate(&location, &next).unwrap();
        fs::write(next.join(".previous-vault-id"), &previous.vault_id).unwrap();
        let retired = if legacy {
            let id = Uuid::now_v7().to_string();
            fs::write(next.join(".archive-id"), &id).unwrap();
            let archive = parent.join("archives").join(id);
            fs::create_dir_all(&archive).unwrap();
            archive.join(DIRECTORY)
        } else {
            parent.join(format!(".replaced-manual-acceptance-{next_id}"))
        };
        fs::rename(&root, &retired).unwrap();
        let published = delivery::rotate(location, &journal).unwrap();
        assert_eq!(published.vault_id, next_id);
        assert_eq!(retired.exists(), legacy);
        assert!(!next.exists());
        assert!(!root.join(".discard-previous-vault").exists());
    }
}

#[test]
fn interrupted_cleanup_refuses_unowned_files_then_finishes_with_the_original_marker() {
    let project = tempfile::tempdir().unwrap();
    let root = path(project.path(), Some("cleanup"));
    let parent = root.parent().unwrap();
    let previous = prepare_at(project.path(), &root).unwrap();
    let location = Location::resolve(project.path(), &root).unwrap();
    let journal = parent.join("window-session-v1.json");
    let next = parent.join(".next-manual-acceptance");
    fs::create_dir(&next).unwrap();
    let next_id = populate(&location, &next).unwrap();
    let retired = parent.join(format!(".replaced-manual-acceptance-{next_id}"));
    fs::rename(&root, &retired).unwrap();
    fs::write(next.join(".previous-vault-id"), &previous.vault_id).unwrap();
    fs::write(next.join(".discard-previous-vault"), &previous.vault_id).unwrap();
    fs::rename(&next, &root).unwrap();
    let marker = fs::read(retired.join(MARKER)).unwrap();
    fs::remove_file(retired.join(MARKER)).unwrap();
    assert!(delivery::rotate(location.clone(), &journal).is_err());
    assert!(retired.join("vault.sqlite3").is_file());
    fs::write(retired.join(MARKER), fs::read(root.join(MARKER)).unwrap()).unwrap();
    assert!(delivery::rotate(location.clone(), &journal).is_err());
    assert!(retired.join("vault.sqlite3").is_file());
    fs::write(retired.join(MARKER), marker).unwrap();
    fs::remove_file(retired.join("vault.sqlite3")).unwrap();
    let current = delivery::rotate(location, &journal).unwrap();
    assert_eq!(current.vault_id, next_id);
    assert!(!root.join(".discard-previous-vault").exists());
    assert!(!retired.exists());
}
