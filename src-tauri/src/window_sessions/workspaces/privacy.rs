use super::*;

pub(crate) fn public_tag_scope(db: &Connection, view: &str) -> Result<bool, String> {
    let Some(encoded) = view.strip_prefix("tag:") else {
        return Ok(true);
    };
    // Sidebar tag IDs use encodeURIComponent. URL query decoding recovers the original Unicode.
    let url = tauri::Url::parse(&format!(
        "tauri://scope/?tag={}",
        encoded.replace('+', "%2B")
    ))
    .map_err(|_| "标签范围格式无效")?;
    let Some((_, tag)) = url.query_pairs().next() else {
        return Ok(false);
    };
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM tags t JOIN document_tags dt ON dt.tag_id=t.id
        JOIN public_documents d ON d.id=dt.document_id WHERE t.name=?1 AND d.status!='trashed')",
        [tag.as_ref()],
        |row| row.get(0),
    )
    .map_err(|error| error.to_string())
}

fn scrub_tag_scopes(db: &Connection, payload: &mut Value) -> Result<(), String> {
    let mut views = HashSet::new();
    for path in [
        "/sidebar/workspace/activeFolderId",
        "/quickPair/origin/folderId",
    ] {
        if let Some(view) = payload
            .pointer(path)
            .and_then(Value::as_str)
            .filter(|id| id.starts_with("tag:"))
        {
            views.insert(view.to_string());
        }
    }
    for path in [
        "/sidebar/tags",
        "/sidebar/documentGroups",
        "/sidebar/workspace/flowPlaces",
    ] {
        views.extend(
            payload
                .pointer(path)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .filter(|id| id.starts_with("tag:"))
                .map(str::to_owned),
        );
    }
    let mut hidden = HashSet::new();
    for view in views {
        if !public_tag_scope(db, &view)? {
            hidden.insert(view);
        }
    }
    if hidden.is_empty() {
        return Ok(());
    }
    for (folder, anchor) in [
        (
            "/sidebar/workspace/activeFolderId",
            "/sidebar/workspace/flowAnchor",
        ),
        ("/quickPair/origin/folderId", "/quickPair/origin/flowAnchor"),
    ] {
        if payload
            .pointer(folder)
            .and_then(Value::as_str)
            .is_some_and(|id| hidden.contains(id))
        {
            if let Some(value) = payload.pointer_mut(folder) {
                *value = json!("inbox");
            }
            if let Some(value) = payload.pointer_mut(anchor) {
                *value = Value::Null;
            }
            payload["rangeTitle"] = Value::Null;
        }
    }
    for path in [
        "/sidebar/tags",
        "/sidebar/documentGroups",
        "/sidebar/workspace/flowPlaces",
    ] {
        if let Some(values) = payload.pointer_mut(path).and_then(Value::as_array_mut) {
            values.retain(|v| !v.as_str().is_some_and(|id| hidden.contains(id)));
        }
    }
    Ok(())
}

fn remove_ids(payload: &mut Value, blocked: &HashSet<String>) {
    if blocked.is_empty() {
        return;
    }
    let hidden = |value: &Value| value.as_str().is_some_and(|id| blocked.contains(id));
    let active_hidden = payload
        .pointer("/sidebar/workspace/activeDocumentId")
        .is_some_and(hidden);
    for path in [
        "/previewId",
        "/sidebar/workspace/activeDocumentId",
        "/panels/historyId",
        "/panels/relationsId",
        "/panels/organizeId",
        "/quickPair/origin/activeId",
        "/quickPair/origin/previewId",
    ] {
        if let Some(value) = payload.pointer_mut(path) {
            if hidden(value) {
                *value = Value::Null;
            }
        }
    }
    for path in [
        "/temporaryIds",
        "/selection/ids",
        "/sidebar/workspace/pinnedIds",
        "/quickPair/origin/selection/ids",
    ] {
        if let Some(values) = payload.pointer_mut(path).and_then(Value::as_array_mut) {
            values.retain(|value| !hidden(value));
        }
    }
    for (path, key) in [
        ("/bodies", "id"),
        ("/titleDrafts", "id"),
        ("/sidebar/workspace/documentViews", "documentId"),
    ] {
        if let Some(values) = payload.pointer_mut(path).and_then(Value::as_array_mut) {
            values.retain(|value| !hidden(&value[key]));
        }
    }
    if let Some(values) = payload
        .get_mut("sidebarNameDrafts")
        .and_then(Value::as_array_mut)
    {
        values.retain(|value| {
            !value["id"]
                .as_str()
                .and_then(|s| s.strip_prefix("document:"))
                .is_some_and(|id| blocked.contains(id))
        });
    }
    for path in [
        "/sidebar/workspace/flowAnchor",
        "/quickPair/origin/flowAnchor",
    ] {
        if let Some(anchor) = payload.pointer_mut(path) {
            if hidden(&anchor["anchor"]["documentId"]) {
                *anchor = Value::Null;
            }
        }
    }
    if payload
        .pointer("/quickPair/ids")
        .and_then(Value::as_array)
        .is_some_and(|ids| ids.iter().any(hidden))
    {
        payload["quickPair"] = Value::Null;
    }
    if active_hidden {
        payload["rangeTitle"] = Value::Null;
        if let Some(query) = payload.pointer_mut("/search/query") {
            *query = json!("");
        }
    }
}

pub(in crate::window_sessions) fn scrub_private(record: &mut WindowRecord) -> Result<(), String> {
    let connection = super::open_readonly(Path::new(&record.library_path))?;
    let migrated:bool = connection.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='private_documents')",[],|r|r.get(0))
        .map_err(|error|error.to_string())?;
    if !migrated {
        return Ok(());
    }
    let mut q = connection
        .prepare("SELECT document_id FROM private_documents")
        .map_err(|error| error.to_string())?;
    let blocked = q
        .query_map([], |r| r.get(0))
        .map_err(|error| error.to_string())?
        .collect::<Result<HashSet<String>, _>>()
        .map_err(|error| error.to_string())?;
    remove_ids(&mut record.payload, &blocked);
    scrub_tag_scopes(&connection, &mut record.payload)?;
    Ok(())
}

pub(crate) fn forget_document(
    app: &AppHandle,
    library_id: &str,
    document_id: &str,
) -> Result<(), String> {
    let blocked = HashSet::from([document_id.to_string()]);
    let scrub = |record: &mut WindowRecord| {
        if record.library_id == library_id {
            remove_ids(&mut record.payload, &blocked);
        }
    };
    locked(app, |inner| {
        edit(inner, |journal| {
            journal.windows.values_mut().for_each(scrub);
            let organizer = &mut journal.organizer;
            organizer.parked.values_mut().for_each(scrub);
            organizer
                .closed
                .values_mut()
                .for_each(|entry| scrub(&mut entry.record));
            for layout in organizer.layouts.values_mut() {
                layout.windows.iter_mut().for_each(scrub);
            }
            if let Some(tabs) = organizer.recent_tabs.get_mut(library_id) {
                tabs.retain(|tab| tab.id != document_id);
            }
            Ok(())
        })?;
        inner.seeds.values_mut().for_each(scrub);
        let cancelled: Vec<_> = inner
            .organizer
            .requests
            .iter()
            .filter(|(_, p)| {
                p.request.library_id == library_id
                    && p.request.document_id.as_deref() == Some(document_id)
            })
            .map(|(label, _)| label.clone())
            .collect();
        for label in cancelled {
            if let Some(pending) = inner.organizer.requests.remove(&label) {
                let _ = pending.reply.send(Err("目标文档已不可用".into()));
            }
        }
        for pending in inner.organizer.requests.values_mut() {
            if let Some(record) = &mut pending.layout {
                scrub(record);
            }
        }
        Ok(())
    })?;
    let _ = app.emit("thoughtrail-workspaces-changed", json!({"invalidate":true}));
    Ok(())
}

pub(super) fn for_restore(mut record: WindowRecord) -> Result<WindowRecord, String> {
    let library = catalog::Library::open(&record.library_path, &record.library_id)?;
    scrub_private(&mut record)?;
    let ids = catalog::tab_ids(&record.payload);
    let mut missing = HashSet::new();
    for id in ids {
        if library.document(&id)?.is_none() {
            missing.insert(id);
        }
    }
    remove_ids(&mut record.payload, &missing);
    Ok(record)
}
