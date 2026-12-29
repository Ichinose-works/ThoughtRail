use super::*;

fn record(root: &Path, library: &str, active: &str, other: &str) -> WindowRecord {
    WindowRecord {
        id: identifier(),
        library_id: library.into(),
        library_path: root.to_string_lossy().into_owned(),
        payload: json!({"version":1,"temporaryIds":[active],"bodies":[{"id":active,"title":"旧标题","body":"未保存正文"}],
            "titleDrafts":[{"id":active,"value":"待确认标题"}],"sidebarNameDrafts":[],
            "rangeTitle":"范围","search":{"query":"","fields":"all","wholeLibrary":false},
            "selection":{"ids":[active,other],"mode":true,"flowOnly":false},"previewId":active,
            "dialogs":{"settings":false,"aiQueue":false,"transfer":false},
            "sidebar":{"workspace":{"activeDocumentId":active,"pinnedIds":[active,other],
                "viewMode":"single","activeFolderId":"inbox",
                "documentViews":[{"documentId":active,"anchor":4,"head":4,"scrollTop":42,"updatedAt":5}]}},
            "placement":{"x":380,"y":71},"quickPair":{"ids":[active,other]}}),
    }
}

#[test]
fn park_last_is_durable_can_cancel_and_stays_in_group_on_reopen() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("journal.json");
    let library = identifier();
    let active = identifier();
    let window = record(dir.path(), &library, &active, &identifier());
    let id = window.id.clone();
    let mut inner = Inner {
        path: path.clone(),
        journal: read_journal(&path).unwrap(),
        ..Default::default()
    };
    inner.journal.windows.insert(id.clone(), window);
    inner.journal.organizer.groups.insert(
        "writing".into(),
        Group {
            name: "写作".into(),
            members: vec![id.clone()],
        },
    );
    inner.bindings.insert("main".into(), id.clone());
    assert_eq!(
        close_mode_for(&mut inner, "main", HashSet::from(["main".to_owned()])).unwrap(),
        Some(format!("park:{id}"))
    );
    commit_park(&mut inner, "main", &id).unwrap();
    let stored = read_journal(&path).unwrap();
    assert!(stored.windows.is_empty());
    assert!(stored.organizer.closed.is_empty());
    assert_eq!(group_for(&stored.organizer, &id), Some("writing"));
    assert_eq!(stored.organizer.parked[&id].payload["placement"]["x"], 380);
    assert_eq!(
        stored.organizer.parked[&id].payload["bodies"][0]["body"],
        "未保存正文"
    );
    assert!(parked_documents(&dir.path().canonicalize().unwrap()).contains(&active));
    let landing = landing_window(&stored.organizer).unwrap();
    assert_ne!(landing.id, id);
    assert!(catalog::tab_ids(&landing.payload).is_empty());
    assert_eq!(landing.payload["bodies"], json!([]));
    cancel_park(&mut inner, "main").unwrap();
    assert!(!parked_documents(&dir.path().canonicalize().unwrap()).contains(&active));
    let restored = read_journal(&path).unwrap();
    assert!(restored.windows.contains_key(&id));
    assert!(!restored.organizer.parked.contains_key(&id));
    assert_eq!(group_for(&restored.organizer, &id), Some("writing"));
    remember_closed_window(&mut inner, &id).unwrap();
    assert_eq!(
        inner.journal.organizer.closed[&id].record.payload["bodies"],
        json!([])
    );
    assert_eq!(group_for(&inner.journal.organizer, &id), Some("writing"));
}

#[test]
fn failed_park_write_leaves_original_live_record_intact() {
    let dir = tempfile::tempdir().unwrap();
    let mut inner = Inner {
        path: dir.path().to_path_buf(),
        ..Default::default()
    };
    let window = record(dir.path(), &identifier(), &identifier(), &identifier());
    let id = window.id.clone();
    inner.journal.windows.insert(id.clone(), window);
    inner.organizer.parking.insert("main".into(), id.clone());
    assert!(commit_park(&mut inner, "main", &id).is_err());
    assert!(inner.journal.windows.contains_key(&id));
    assert!(inner.journal.organizer.parked.is_empty());
    assert!(inner.organizer.park_committed.is_empty());
}

#[test]
fn mixed_group_restores_only_parked_members_and_keeps_membership_across_retries() {
    let dir = tempfile::tempdir().unwrap();
    let mut journal = Journal::default();
    let library = identifier();
    let mut ids = Vec::new();
    for index in 0..3 {
        let rec = record(dir.path(), &library, &identifier(), &identifier());
        ids.push(rec.id.clone());
        match index {
            0 => {
                journal.windows.insert(rec.id.clone(), rec);
            }
            1 => {
                journal.organizer.parked.insert(rec.id.clone(), rec);
            }
            _ => {
                journal.organizer.closed.insert(
                    rec.id.clone(),
                    ClosedWindow {
                        record: rec,
                        order: identifier(),
                    },
                );
            }
        }
    }
    journal.organizer.groups.insert(
        "group".into(),
        Group {
            name: "写作".into(),
            members: ids.clone(),
        },
    );
    let pending = parked_members(&journal.organizer, "group").unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].id, ids[1]);
    let restored = journal.organizer.parked.remove(&ids[1]).unwrap();
    journal.windows.insert(restored.id.clone(), restored);
    assert!(parked_members(&journal.organizer, "group").unwrap().is_empty());
    assert!(journal.organizer.closed.contains_key(&ids[2]));
    assert_eq!(journal.organizer.groups["group"].members, ids);
}

#[test]
fn titlebar_close_respects_group_membership_and_session_exit() {
    let mut inner = Inner::default();
    let id = identifier();
    inner.bindings.insert("main".into(), id.clone());
    inner.journal.organizer.groups.insert(
        "writing".into(),
        Group { name: "写作".into(), members: vec![id.clone()] },
    );
    let labels = HashSet::from(["main".into(), "other".into()]);
    assert_eq!(close_mode_for(&mut inner, "other", labels.clone()).unwrap(), None);
    assert_eq!(
        close_mode_for(&mut inner, "main", labels.clone()).unwrap(),
        Some(format!("park:{id}"))
    );
    cancel_park(&mut inner, "main").unwrap();
    for label in &labels {
        inner.close_requests.insert(label.clone(), Instant::now());
    }
    let batch = close_mode_for(&mut inner, "main", labels.clone()).unwrap().unwrap();
    assert_eq!(inner.group.as_ref().unwrap().id, batch);
    assert_eq!(close_mode_for(&mut inner, "other", labels.clone()).unwrap(), Some(batch));
    assert!(inner.organizer.parking.is_empty());
    inner.group = None;
    inner.close_requests.clear();
    inner.journal.organizer.groups.get_mut("writing").unwrap().members.clear();
    assert_eq!(close_mode_for(&mut inner, "main", labels).unwrap(), None);
}

#[test]
fn unfinished_layout_retries_only_missing_windows_then_becomes_fully_reusable() {
    let dir = tempfile::tempdir().unwrap();
    let first = record(dir.path(), &identifier(), &identifier(), &identifier());
    let second = record(dir.path(), &identifier(), &identifier(), &identifier());
    let (first_id, second_id) = (first.id.clone(), second.id.clone());
    let mut layout = Layout {
        name: "布局".into(),
        windows: vec![first, second],
        pending: None,
    };
    assert_eq!(layout.start_restore().len(), 2);
    layout.restored_member(&first_id);
    let mut restarted: Layout =
        serde_json::from_slice(&serde_json::to_vec(&layout).unwrap()).unwrap();
    assert_eq!(restarted.start_restore()[0].id, second_id);
    assert_eq!(restarted.start_restore().len(), 1);
    restarted.restored_member(&second_id);
    assert_eq!(restarted.start_restore().len(), 2);
}

#[test]
fn layouts_never_replay_old_text_and_private_tabs_stay_out_of_pins_and_restore() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("fixture.idea-vault");
    let vault = crate::storage::initialize_vault_at(&root).unwrap();
    let a = crate::storage::create_document_in_folder_at(&root, "a", "inbox")
        .unwrap()
        .id;
    let b = crate::storage::create_document_in_folder_at(&root, "b", "inbox")
        .unwrap()
        .id;
    let ctx = WindowLibraryContext {
        window_id: identifier(),
        library_id: vault.vault_id.clone(),
        library_name: "合成库".into(),
        library_path: root.to_string_lossy().into_owned(),
        binding_generation: 1,
    };
    for id in [&a, &b, &a] {
        dispatch::update_pins(&ctx, id, Some(true), None).unwrap();
    }
    let library = catalog::Library::open(&ctx.library_path, &ctx.library_id).unwrap();
    assert_eq!(library.pins().unwrap(), vec![a.clone(), b.clone()]);
    dispatch::update_pins(&ctx, &b, None, Some(dispatch::Direction::Up)).unwrap();
    assert_eq!(library.pins().unwrap(), vec![b.clone(), a.clone()]);
    let mut source = record(&root, &vault.vault_id, &a, &b);
    let snapshot = presentation(&source);
    assert_eq!(snapshot.payload["bodies"], json!([]));
    assert_eq!(snapshot.payload["titleDrafts"], json!([]));
    assert_eq!(
        snapshot.payload["sidebar"]["workspace"]["documentViews"][0]["scrollTop"],
        42
    );
    let db = crate::storage::open_database(&root).unwrap();
    let tag = identifier();
    db.execute("INSERT INTO tags(id,name,normalized_name,created_at,updated_at) VALUES(?1,'note+tag','note+tag',1,1)",[&tag]).unwrap();
    db.execute(
        "INSERT INTO document_tags(document_id,tag_id,source,created_at) VALUES(?1,?2,'manual',1)",
        rusqlite::params![a, tag],
    )
    .unwrap();
    let scope = "tag:note%2Btag";
    assert!(privacy::public_tag_scope(&db, scope).unwrap());
    source.payload["sidebar"]["workspace"]["activeFolderId"] = json!(scope);
    source.payload["sidebar"]["tags"] = json!([scope]);
    source.payload["sidebar"]["workspace"]["flowPlaces"] = json!(["inbox", scope]);
    db.execute(
        "INSERT INTO private_documents(document_id,hidden_at) VALUES(?1,1)",
        [&a],
    )
    .unwrap();
    assert_eq!(library.pins().unwrap(), vec![b.clone()]);
    assert!(dispatch::update_pins(&ctx, &a, Some(true), None).is_err());
    let clean = privacy::for_restore(source).unwrap();
    assert_eq!(
        clean.payload["sidebar"]["workspace"]["activeFolderId"],
        "inbox"
    );
    assert!(clean.payload["sidebar"]["tags"]
        .as_array()
        .unwrap()
        .is_empty());
    assert_eq!(
        clean.payload["sidebar"]["workspace"]["flowPlaces"],
        json!(["inbox"])
    );
    assert_eq!(catalog::tab_ids(&clean.payload), vec![b]);
    assert_eq!(clean.payload["quickPair"], Value::Null);
    assert_eq!(clean.payload["bodies"], json!([]));
    assert_eq!(clean.payload["titleDrafts"], json!([]));
    assert_eq!(
        clean.payload["sidebar"]["workspace"]["documentViews"],
        json!([])
    );
    assert!(!clean.payload.to_string().contains(&a));
}
