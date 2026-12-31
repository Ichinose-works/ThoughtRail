use super::*;

pub(super) struct Library {
    pub(super) name: String,
    pub(super) connection: crate::diagnostics::DatabaseConnection,
}
impl Library {
    pub(super) fn open(path: &str, id: &str) -> Result<Self, String> {
        let identity = crate::storage::inspect_existing_vault_at(Path::new(path))?;
        if identity.library_id != id {
            return Err("想法库路径与保存的库身份不一致".into());
        }
        let connection = super::open_readonly(&identity.canonical_root)?;
        Ok(Self {
            name: identity.name,
            connection,
        })
    }
    pub(super) fn document(&self, id: &str) -> Result<Option<Doc>, String> {
        self.connection
            .query_row(
                "SELECT title, CASE WHEN title_origin='temporary' AND title_locked=0
                AND proposed_body_hash=content_hash THEN proposed_title END
               FROM public_documents WHERE id=?1 AND status!='trashed'",
                [id],
                |row| {
                    Ok(Doc {
                        id: id.into(),
                        title: row.get(0)?,
                        proposed_title: row.get(1)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
    }
    fn documents(&self, ids: &[String]) -> Result<Vec<Doc>, String> {
        ids.iter()
            .filter_map(|id| self.document(id).transpose())
            .collect()
    }
    pub(super) fn pins(&self) -> Result<Vec<String>, String> {
        let mut query = self
            .connection
            .prepare(
                "SELECT p.document_id FROM workspace_pinned_documents p JOIN public_documents d
                ON d.id=p.document_id WHERE d.status!='trashed' ORDER BY p.position,p.document_id",
            )
            .map_err(|error| error.to_string())?;
        let rows = query
            .query_map([], |row| row.get(0))
            .map_err(|error| error.to_string())?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|error| error.to_string())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Doc {
    id: String,
    title: String,
    proposed_title: Option<String>,
}

pub(super) fn tab_ids(payload: &Value) -> Vec<String> {
    let workspace = &payload["sidebar"]["workspace"];
    let mut ids = Vec::new();
    let mut add = |value: &Value| {
        if let Some(id) = value.as_str() {
            if !ids.iter().any(|existing| existing == id) {
                ids.push(id.to_string());
            }
        }
    };
    add(&workspace["activeDocumentId"]);
    add(&payload["previewId"]);
    if let Some(pinned) = workspace["pinnedIds"].as_array() {
        pinned.iter().for_each(&mut add);
    }
    if let Some(pair) = payload["quickPair"]["ids"].as_array() {
        pair.iter().for_each(add);
    }
    ids
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowEntry {
    id: String,
    library_id: String,
    library_name: String,
    state: &'static str,
    scope: Option<String>,
    active_id: Option<String>,
    docs: Vec<Doc>,
    group_id: Option<String>,
}
struct IndexedWindow {
    entry: WindowEntry,
    path: String,
    ids: Vec<String>,
    tag_scope: Option<String>,
}
impl IndexedWindow {
    fn from_record(record: &WindowRecord, state: &'static str, organizer: &Organizer) -> Self {
        let workspace = &record.payload["sidebar"]["workspace"];
        let scope = (workspace["viewMode"].as_str() == Some("flow")
            || record.payload["quickPair"].is_object())
        .then(|| record.payload["rangeTitle"].as_str())
        .flatten()
        .map(str::to_owned);
        Self {
            entry: WindowEntry {
                id: record.id.clone(),
                library_id: record.library_id.clone(),
                library_name: String::new(),
                state,
                scope,
                docs: vec![],
                active_id: workspace["activeDocumentId"].as_str().map(str::to_owned),
                group_id: group_for(organizer, &record.id).map(str::to_owned),
            },
            path: record.library_path.clone(),
            ids: tab_ids(&record.payload),
            tag_scope: workspace["activeFolderId"]
                .as_str()
                .filter(|id| id.starts_with("tag:"))
                .map(str::to_owned),
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GroupEntry {
    id: String,
    name: String,
    window_ids: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LayoutEntry {
    id: String,
    name: String,
    window_count: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Overview {
    current_window_id: Option<String>,
    pins: Vec<Doc>,
    tabs: Vec<Doc>,
    windows: Vec<WindowEntry>,
    groups: Vec<GroupEntry>,
    layouts: Vec<LayoutEntry>,
}

#[tauri::command]
pub(crate) async fn workspace_pins(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<String>, String> {
    let ctx = context(&app, window.label())?;
    tauri::async_runtime::spawn_blocking(move || {
        Library::open(&ctx.library_path, &ctx.library_id)?.pins()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn workspace_overview(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Overview, String> {
    let ctx = context(&app, window.label())?;
    let label = window.label().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        let order = crate::launch_requests::focus_order(&app);
        let native = app.webview_windows();
        // Capture identifiers under the journal lock. Titles come from each vault's public
        // view. Large pending editor bodies and named layout snapshots never enter this index.
        let (current_window_id, rows, recent_ids, groups, layouts) = locked(&app, |inner| {
            let journal = &inner.journal;
            let organizer = &journal.organizer;
            let bindings = &inner.bindings;
            let recent_ids = organizer
                .recent_tabs
                .get(&ctx.library_id)
                .into_iter()
                .flatten()
                .map(|tab| tab.id.clone())
                .collect::<Vec<_>>();
            let mut rows = Vec::new();
            let mut live: Vec<_> = bindings
                .iter()
                .filter(|(label, _)| native.contains_key(*label))
                .filter_map(|(label, id)| journal.windows.get(id).map(|record| (label, record)))
                .collect();
            live.sort_by_key(|(label, _)| {
                std::cmp::Reverse(order.iter().position(|name| name == *label))
            });
            let live_ids: HashSet<_> = live.iter().map(|(_, record)| record.id.as_str()).collect();
            rows.extend(
                live.iter()
                    .map(|(_, record)| IndexedWindow::from_record(record, "open", organizer)),
            );
            rows.extend(
                organizer
                    .parked
                    .values()
                    .rev()
                    .map(|record| IndexedWindow::from_record(record, "parked", organizer)),
            );
            rows.extend(
                journal
                    .windows
                    .values()
                    .filter(|record| !live_ids.contains(record.id.as_str()))
                    .map(|record| IndexedWindow::from_record(record, "closed", organizer)),
            );
            let mut recent: Vec<_> = organizer.closed.values().collect();
            recent.sort_by(|a, b| b.order.cmp(&a.order));
            rows.extend(
                recent
                    .into_iter()
                    .map(|entry| IndexedWindow::from_record(&entry.record, "closed", organizer)),
            );
            let groups = organizer
                .groups
                .iter()
                .map(|(id, g)| GroupEntry {
                    id: id.clone(),
                    name: g.name.clone(),
                    window_ids: g.members.clone(),
                })
                .collect();
            let layouts = organizer
                .layouts
                .iter()
                .map(|(id, l)| LayoutEntry {
                    id: id.clone(),
                    name: l.name.clone(),
                    window_count: l.windows.len(),
                })
                .collect();
            Ok((
                bindings.get(&label).cloned(),
                rows,
                recent_ids,
                groups,
                layouts,
            ))
        })?;
        let caller = Library::open(&ctx.library_path, &ctx.library_id)?;
        let pins = caller.documents(&caller.pins()?)?;
        let tabs = caller.documents(&recent_ids)?;
        let mut libraries = HashMap::from([(
            (ctx.library_id.clone(), ctx.library_path.clone()),
            Some(caller),
        )]);
        let mut windows = Vec::with_capacity(rows.len());
        for IndexedWindow {
            mut entry,
            path,
            ids,
            tag_scope,
        } in rows
        {
            let library = libraries
                .entry((entry.library_id.clone(), path.clone()))
                .or_insert_with(|| Library::open(&path, &entry.library_id).ok())
                .as_ref();
            entry.docs = library
                .and_then(|db| db.documents(&ids).ok())
                .unwrap_or_default();
            entry.active_id = entry
                .active_id
                .filter(|id| entry.docs.iter().any(|d| &d.id == id));
            let hidden_scope = tag_scope.as_ref().is_some_and(|view| {
                !library.is_some_and(|db| {
                    privacy::public_tag_scope(&db.connection, view).unwrap_or(false)
                })
            });
            if library.is_none() || hidden_scope || (!ids.is_empty() && entry.docs.is_empty()) {
                entry.scope = None;
            }
            entry.library_name = library
                .map(|db| db.name.clone())
                .unwrap_or_else(|| crate::language::pick("想法库不可用", "Library unavailable").into());
            windows.push(entry);
        }
        Ok(Overview {
            current_window_id,
            pins,
            tabs,
            windows,
            groups,
            layouts,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn remember_closed_tab(
    app: AppHandle,
    window: WebviewWindow,
    document_id: String,
    view_state: Option<Value>,
    binding_generation: Option<u64>,
) -> Result<(), String> {
    let ctx = context(&app, window.label())?;
    if binding_generation.is_some_and(|expected| expected != ctx.binding_generation) {
        return Err("窗口已切换想法库".into());
    }
    let view = view_state.filter(|v| {
        v["documentId"].as_str() == Some(&document_id)
            && ["anchor", "head", "scrollTop", "updatedAt"]
                .iter()
                .all(|key| v[key].as_f64().is_some_and(|n| n >= 0.0))
            && v.to_string().len() < 16_384
    });
    tauri::async_runtime::spawn_blocking(move || {
        if Library::open(&ctx.library_path, &ctx.library_id)?
            .document(&document_id)?
            .is_none()
        {
            return Ok(());
        }
        locked(&app, |inner| {
            edit(inner, |journal| {
                let tabs = journal
                    .organizer
                    .recent_tabs
                    .entry(ctx.library_id)
                    .or_default();
                tabs.retain(|entry| entry.id != document_id);
                tabs.insert(
                    0,
                    ClosedTab {
                        id: document_id,
                        view,
                    },
                );
                tabs.truncate(40);
                Ok(())
            })
        })?;
        changed(&app);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
