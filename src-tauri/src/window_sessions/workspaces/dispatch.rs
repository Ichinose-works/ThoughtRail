use super::*;
use catalog::{tab_ids, Library};
use sha2::{Digest, Sha256};

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Action {
    SetPin {
        document_id: String,
        pinned: bool,
    },
    MovePin {
        document_id: String,
        direction: Direction,
    },
    OpenDocument {
        document_id: String,
        #[serde(default)]
        recent: bool,
    },
    Activate {
        window_id: String,
        document_id: Option<String>,
    },
    Park {
        window_id: String,
    },
    Restore {
        window_id: String,
    },
    CreateGroup {
        name: String,
    },
    RenameGroup {
        group_id: String,
        name: String,
    },
    RemoveGroup {
        group_id: String,
    },
    AssignGroup {
        window_id: String,
        group_id: Option<String>,
    },
    RestoreGroup {
        group_id: String,
    },
    CreateLayout {
        name: String,
    },
    UpdateLayout {
        layout_id: String,
    },
    RestoreLayout {
        layout_id: String,
    },
    RemoveLayout {
        layout_id: String,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Direction {
    Up,
    Down,
}

fn name(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 100 || value.chars().any(char::is_control) {
        return Err("请输入 1 至 100 字的名称".into());
    }
    Ok(value.to_owned())
}

pub(super) fn update_pins(
    ctx: &WindowLibraryContext,
    document_id: &str,
    pinned: Option<bool>,
    direction: Option<Direction>,
) -> Result<(), String> {
    let identity = crate::storage::inspect_existing_vault_at(Path::new(&ctx.library_path))?;
    if identity.library_id != ctx.library_id {
        return Err("想法库位置已变化，置顶列表未更新".into());
    }
    let mut connection = crate::storage::open_database(&identity.canonical_root)?;
    let tx = connection
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let available: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM public_documents WHERE id=?1 AND status!='trashed')",
            [document_id],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    if !available {
        return Err("此文档已不在当前想法库的可用列表中".into());
    }
    if let Some(pinned) = pinned {
        if pinned {
            tx.execute(
                "INSERT OR IGNORE INTO workspace_pinned_documents(document_id,position)
                VALUES(?1, (SELECT COALESCE(MAX(position),0)+1 FROM workspace_pinned_documents))",
                [document_id],
            )
            .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "DELETE FROM workspace_pinned_documents WHERE document_id=?1",
                [document_id],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    if let Some(direction) = direction {
        let pins = {
            let mut q = tx.prepare("SELECT p.document_id,p.position FROM workspace_pinned_documents p
                JOIN public_documents d ON d.id=p.document_id WHERE d.status!='trashed' ORDER BY p.position,p.document_id")
                .map_err(|e|e.to_string())?;
            let rows = q
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?
        };
        let index = pins
            .iter()
            .position(|(id, _)| id == document_id)
            .ok_or("置顶文档已发生变化")?;
        let other = match direction {
            Direction::Up => index.saturating_sub(1),
            Direction::Down => (index + 1).min(pins.len() - 1),
        };
        if index != other {
            // Only exchange the two visible positions. Hidden favorites keep their place.
            tx.execute(
                "UPDATE workspace_pinned_documents SET position=CASE document_id
                    WHEN ?1 THEN ?3 WHEN ?2 THEN ?4 END WHERE document_id IN (?1,?2)",
                rusqlite::params![pins[index].0, pins[other].0, pins[other].1, pins[index].1],
            )
            .map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())
}

fn live_label(app: &AppHandle, id: &str) -> Result<Option<String>, String> {
    let label = locked(app, |inner| {
        Ok(inner
            .bindings
            .iter()
            .find(|(_, value)| value.as_str() == id)
            .map(|(label, _)| label.clone()))
    })?;
    Ok(label.filter(|label| app.get_webview_window(label).is_some()))
}
fn focus(app: &AppHandle, label: &str) -> Result<(), String> {
    let native = app.get_webview_window(label).ok_or("目标窗口已关闭")?;
    let _ = app.emit_to(label, "thoughtrail-explicit-window-focus", ());
    native
        .unminimize()
        .and_then(|_| native.show())
        .and_then(|_| native.set_focus())
        .map_err(|e| e.to_string())
}

async fn request(
    app: &AppHandle,
    label: &str,
    library_id: &str,
    kind: &'static str,
    document_id: Option<String>,
    view_state: Option<Value>,
    layout: Option<WindowRecord>,
) -> Result<(), String> {
    let request_id = identifier();
    let (reply, result) = tokio::sync::oneshot::channel();
    locked(app, |inner| {
        if inner.organizer.requests.contains_key(label)
            || inner.organizer.parking.contains_key(label)
            || inner.organizer.applying_layout.contains(label)
        {
            return Err("目标窗口正在处理另一项操作，请稍后重试".into());
        }
        inner.organizer.requests.insert(
            label.into(),
            PendingRequest {
                request: Request {
                    kind,
                    request_id: request_id.clone(),
                    library_id: library_id.into(),
                    document_id,
                    view_state,
                },
                layout,
                taken: false,
                reply,
            },
        );
        Ok(())
    })?;
    let _ = app.emit_to(label, "thoughtrail-workspace-request", ());
    let outcome = tokio::time::timeout(Duration::from_secs(30), result).await;
    locked(app, |inner| {
        if inner
            .organizer
            .requests
            .get(label)
            .is_some_and(|r| r.request.request_id == request_id)
        {
            inner.organizer.requests.remove(label);
        }
        Ok(())
    })?;
    outcome
        .map_err(|_| "目标窗口尚未完成操作，可稍后重试")?
        .map_err(|_| "目标窗口已关闭")?
}

#[tauri::command]
pub(crate) async fn take_workspace_request(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Option<Request>, String> {
    locked(&app, |inner| {
        Ok(inner
            .organizer
            .requests
            .get_mut(window.label())
            .filter(|r| !r.taken)
            .map(|r| {
                r.taken = true;
                r.request.clone()
            }))
    })
}
#[tauri::command]
pub(crate) async fn finish_workspace_request(
    app: AppHandle,
    window: WebviewWindow,
    request_id: String,
    error: Option<String>,
) -> Result<(), String> {
    locked(&app, |inner| {
        let current = inner
            .organizer
            .requests
            .get(window.label())
            .ok_or("请求已结束")?;
        if current.request.request_id != request_id {
            return Err("请求已失效".into());
        }
        if current.layout.is_some() && error.is_none() {
            return Err("布局尚未应用".into());
        }
        if let Some(pending) = inner.organizer.requests.remove(window.label()) {
            let _ = pending.reply.send(error.map_or(Ok(()), Err));
        }
        Ok(())
    })
}
#[tauri::command]
pub(crate) async fn accept_workspace_layout(
    app: AppHandle,
    window: WebviewWindow,
    request_id: String,
) -> Result<(), String> {
    let ctx = context(&app, window.label())?;
    locked(&app, |inner| {
        let pending = inner
            .organizer
            .requests
            .get(window.label())
            .filter(|r| r.request.request_id == request_id)
            .ok_or("布局请求已失效")?;
        let record = pending.layout.clone().ok_or("布局记录不可用")?;
        if record.library_id != ctx.library_id
            || inner.bindings.get(window.label()) != Some(&record.id)
        {
            return Err("窗口已切换工作区，布局没有覆盖当前窗口".into());
        }
        edit(inner, |journal| {
            journal.windows.insert(record.id.clone(), record.clone());
            Ok(())
        })?;
        inner.seeds.insert(window.label().to_string(), record);
        inner
            .organizer
            .applying_layout
            .insert(window.label().to_string());
        inner
            .organizer
            .explicit_restore
            .insert(window.label().to_string());
        inner
            .organizer
            .renderer
            .insert(window.label().into(), String::new());
        if let Some(pending) = inner.organizer.requests.remove(window.label()) {
            let _ = pending.reply.send(Ok(()));
        }
        Ok(())
    })
}

async fn park(app: &AppHandle, id: &str) -> Result<(), String> {
    let label = live_label(app, id)?.ok_or("窗口已关闭或已暂存")?;
    let native = app.get_webview_window(&label).ok_or("窗口已关闭")?;
    locked(app, |inner| reserve_park(inner, &label, id))?;
    if let Err(error) = native.close() {
        locked(app, |inner| cancel_park(inner, &label))?;
        return Err(error.to_string());
    }
    let deadline = Instant::now() + Duration::from_secs(65);
    loop {
        let (pending, parked) = locked(app, |inner| {
            Ok((
                inner.organizer.parking.contains_key(&label),
                inner.journal.organizer.parked.contains_key(id),
            ))
        })?;
        if !pending {
            return if parked {
                Ok(())
            } else {
                Err("窗口保持打开，暂存未完成".into())
            };
        }
        if Instant::now() >= deadline {
            return Err("暂存仍在等待窗口保存，请检查原窗口".into());
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }
}

// A named layout can point to a window that has since switched libraries.
// A deterministic alternate ID makes later loads find the same replacement.
fn alternate_id(id: &str, library_id: &str, attempt: usize) -> String {
    let hash = Sha256::digest(format!("layout/{id}/{library_id}/{attempt}"));
    let mut bytes = [0u8; 16];
    bytes.copy_from_slice(&hash[..16]);
    bytes[6] = (bytes[6] & 15) | 0x40;
    bytes[8] = (bytes[8] & 63) | 0x80;
    Uuid::from_bytes(bytes).to_string()
}

async fn ready_label(app: &AppHandle, id: &str) -> Result<String, String> {
    let deadline = Instant::now() + Duration::from_secs(35);
    loop {
        let (pending, label) = locked(app, |inner| {
            Ok((
                inner.organizer.opening.contains(id),
                inner
                    .bindings
                    .iter()
                    .find(|(_, v)| v.as_str() == id)
                    .map(|(k, _)| k.clone()),
            ))
        })?;
        if !pending {
            return label
                .filter(|label| app.get_webview_window(label).is_some())
                .ok_or_else(|| "目标窗口已关闭".into());
        }
        if Instant::now() >= deadline {
            return Err("窗口尚未就绪，保存的记录仍可重试".into());
        }
        tokio::time::sleep(Duration::from_millis(60)).await;
    }
}

async fn restore_one(
    app: &AppHandle,
    mut record: WindowRecord,
    layout: bool,
) -> Result<String, String> {
    record = privacy::for_restore(record)?;
    let origin_id = record.id.clone();
    if layout {
        for attempt in 0..256 {
            let conflict = locked(app, |inner| {
                Ok(find_record(&inner.journal, &record.id)
                    .is_some_and(|live| live.library_id != record.library_id))
            })?;
            if !conflict {
                break;
            }
            record.id = alternate_id(&origin_id, &record.library_id, attempt);
        }
    }
    // A single reservation covers concurrent restore buttons, independent of native construction.
    let (label, created) = locked(app, |inner| {
        if inner.group.is_some() {
            return Err("窗口正在整体关闭".into());
        }
        if let Some((label, _)) = inner.bindings.iter().find(|(_, id)| *id == &record.id) {
            if inner.organizer.parking.contains_key(label) {
                return Err("窗口正在暂存，请稍后重试".into());
            }
            return Ok((label.clone(), false));
        }
        let label = format!("workspace-{}", record.id);
        inner.organizer.opening.insert(record.id.clone());
        inner.bindings.insert(label.clone(), record.id.clone());
        inner.seeds.insert(label.clone(), record.clone());
        inner.organizer.explicit_restore.insert(label.clone());
        Ok((label, true))
    })?;
    if created {
        let build = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::App("index.html?window=workspace".into()),
        )
        .title(crate::language::pick("ThoughtRail — 恢复窗口", "ThoughtRail — Restoring window"))
        .inner_size(1400., 900.)
        .min_inner_size(960., 640.)
        .visible(false)
        .disable_drag_drop_handler()
        .build();
        match build {
            Ok(child) => {
                crate::webview_health::install(&child);
                let _ = crate::app_icon::apply_to_window(&child);
            }
            Err(error) => {
                locked(app, |inner| {
                    inner.seeds.remove(&label);
                    inner.organizer.explicit_restore.remove(&label);
                    inner.bindings.remove(&label);
                    inner.organizer.opening.remove(&record.id);
                    Ok(())
                })?;
                return Err(format!("无法打开窗口，保存的记录仍可重试：{error}"));
            }
        }
    }
    let label = ready_label(app, &record.id).await?;
    if !created && layout {
        let id = record.library_id.clone();
        request(app, &label, &id, "layout", None, None, Some(record)).await?;
        let deadline = Instant::now() + Duration::from_secs(35);
        while locked(app, |inner| {
            Ok(inner.organizer.applying_layout.contains(&label))
        })? {
            if Instant::now() >= deadline {
                return Err("布局已保存，窗口尚未完成载入，请检查目标窗口".into());
            }
            tokio::time::sleep(Duration::from_millis(60)).await;
        }
        if app.get_webview_window(&label).is_none() {
            return Err("布局恢复期间目标窗口已关闭".into());
        }
    }
    Ok(label)
}

async fn activate(app: &AppHandle, id: &str, document_id: Option<String>) -> Result<(), String> {
    let mut record = locked(app, |inner| {
        find_record(&inner.journal, id)
            .cloned()
            .ok_or_else(|| "找不到保存的窗口".into())
    })?;
    if let Some(minimized) = record.payload.pointer_mut("/presentation/minimized") {
        *minimized = Value::Bool(false);
    }
    let library_id = record.library_id.clone();
    if let Some(doc) = document_id.as_deref() {
        if Library::open(&record.library_path, &library_id)?
            .document(doc)?
            .is_none()
        {
            return Err("目标文档已不可用".into());
        }
    }
    let label = restore_one(app, record, false).await?;
    focus(app, &label)?;
    if let Some(document) = document_id {
        request(
            app,
            &label,
            &library_id,
            "document",
            Some(document),
            None,
            None,
        )
        .await?;
    }
    Ok(())
}

async fn open_document(
    app: &AppHandle,
    ctx: &WindowLibraryContext,
    caller: &str,
    document: String,
    recent: bool,
) -> Result<(), String> {
    if Library::open(&ctx.library_path, &ctx.library_id)?
        .document(&document)?
        .is_none()
    {
        return Err("目标文档已不可用".into());
    }
    let mut order = crate::launch_requests::focus_order(app);
    order.retain(|label| label != caller);
    order.push(caller.to_string());
    let native = app.webview_windows();
    let target = locked(app, |inner| {
        Ok(inner
            .bindings
            .iter()
            .filter(|(label, id)| {
                native.contains_key(*label)
                    && !inner.organizer.parking.contains_key(*label)
                    && inner.journal.windows.get(*id).is_some_and(|r| {
                        r.library_id == ctx.library_id && tab_ids(&r.payload).contains(&document)
                    })
            })
            .max_by_key(|(label, _)| order.iter().position(|entry| entry == *label))
            .map(|(label, _)| label.clone()))
    })?;
    let view = if recent && target.is_none() {
        locked(app, |inner| {
            Ok(inner
                .journal
                .organizer
                .recent_tabs
                .get(&ctx.library_id)
                .and_then(|tabs| tabs.iter().find(|tab| tab.id == document))
                .and_then(|tab| tab.view.clone()))
        })?
    } else {
        None
    };
    let target = target.unwrap_or_else(|| caller.to_string());
    focus(app, &target)?;
    request(
        app,
        &target,
        &ctx.library_id,
        "document",
        Some(document),
        view,
        None,
    )
    .await
}

async fn live_snapshot(app: &AppHandle) -> Result<Vec<WindowRecord>, String> {
    let native = app.webview_windows();
    let mut entries = Vec::new();
    for label in native
        .keys()
        .filter(|label| label.as_str() == "main" || label.starts_with("workspace-"))
    {
        let ctx = context(app, label).map_err(|_| "有窗口尚未载入想法库，请稍后保存布局")?;
        entries.push((label.clone(), ctx.library_id));
    }
    if entries.is_empty() {
        return Err("当前没有可以保存的窗口".into());
    }
    for (label, library_id) in &entries {
        request(app, label, library_id, "snapshot", None, None, None).await?;
    }
    locked(app, |inner| {
        entries
            .iter()
            .map(|(label, library_id)| {
                inner
                    .bindings
                    .get(label)
                    .and_then(|id| inner.journal.windows.get(id))
                    .filter(|r| &r.library_id == library_id)
                    .map(presentation)
                    .ok_or_else(|| "窗口已变化，请重新保存布局".into())
            })
            .collect()
    })
}

async fn restore_many(
    app: &AppHandle,
    mut records: Vec<WindowRecord>,
    layout_id: Option<&str>,
    caller: &str,
) -> Result<(), String> {
    let caller_id = locked(app, |inner| Ok(inner.bindings.get(caller).cloned()))?;
    records.sort_by_key(|r| Some(&r.id) == caller_id.as_ref());
    let mut errors = Vec::new();
    for record in records {
        // Leave the initiating renderer in place to report failures in its other members.
        if layout_id.is_some() && !errors.is_empty() && Some(&record.id) == caller_id.as_ref() {
            break;
        }
        let id = record.id.clone();
        if let Err(error) = restore_one(app, record, layout_id.is_some()).await {
            errors.push(error);
        } else if let Some(layout_id) = layout_id {
            locked(app, |inner| {
                edit(inner, |journal| {
                    let layout = journal
                        .organizer
                        .layouts
                        .get_mut(layout_id)
                        .ok_or("布局已移除")?;
                    layout.restored_member(&id);
                    Ok(())
                })
            })?;
        }
    }
    if errors.is_empty() {
        Ok(())
    } else {
        Err(format!("部分窗口未恢复，可再次恢复：{}", errors.join("；")))
    }
}

#[tauri::command]
pub(crate) async fn workspace_action(
    app: AppHandle,
    window: WebviewWindow,
    input: Action,
    binding_generation: Option<u64>,
) -> Result<(), String> {
    let ctx = context(&app, window.label())?;
    if binding_generation.is_some_and(|expected| expected != ctx.binding_generation) {
        return Err("窗口已切换想法库，请重新打开窗口面板".into());
    }
    let caller = window.label();
    let result = match input {
        Action::SetPin {
            document_id,
            pinned,
        } => update_pins(&ctx, &document_id, Some(pinned), None),
        Action::MovePin {
            document_id,
            direction,
        } => update_pins(&ctx, &document_id, None, Some(direction)),
        Action::OpenDocument {
            document_id,
            recent,
        } => open_document(&app, &ctx, caller, document_id, recent).await,
        Action::Activate {
            window_id,
            document_id,
        } => activate(&app, &window_id, document_id).await,
        Action::Park { window_id } => park(&app, &window_id).await,
        Action::Restore { window_id } => activate(&app, &window_id, None).await,
        Action::RestoreGroup { group_id } => {
            let records = locked(&app, |inner| {
                parked_members(&inner.journal.organizer, &group_id)
            })?;
            restore_many(&app, records, None, caller).await
        }
        Action::RestoreLayout { layout_id } => {
            let records = locked(&app, |inner| {
                if inner.organizer.restoring_layouts.contains(&layout_id) {
                    return Err("此布局正在恢复".into());
                }
                let records = edit(inner, |journal| {
                    Ok(journal
                        .organizer
                        .layouts
                        .get_mut(&layout_id)
                        .ok_or("找不到布局")?
                        .start_restore())
                })?;
                inner.organizer.restoring_layouts.insert(layout_id.clone());
                Ok(records)
            })?;
            let result = restore_many(&app, records, Some(&layout_id), caller).await;
            locked(&app, |inner| {
                inner.organizer.restoring_layouts.remove(&layout_id);
                Ok(())
            })?;
            result
        }
        Action::CreateLayout { name: raw } => {
            let name = name(&raw)?;
            let windows = live_snapshot(&app).await?;
            locked(&app, |inner| {
                edit(inner, |journal| {
                    journal.organizer.layouts.insert(
                        identifier(),
                        Layout {
                            name,
                            windows,
                            pending: None,
                        },
                    );
                    Ok(())
                })
            })
        }
        Action::UpdateLayout { layout_id } => {
            let windows = live_snapshot(&app).await?;
            locked(&app, |inner| {
                if inner.organizer.restoring_layouts.contains(&layout_id) {
                    return Err("恢复完成后可更新布局".into());
                }
                edit(inner, |journal| {
                    let layout = journal
                        .organizer
                        .layouts
                        .get_mut(&layout_id)
                        .ok_or("找不到布局")?;
                    layout.windows = windows;
                    layout.pending = None;
                    Ok(())
                })
            })
        }
        other => locked(&app, |inner| {
            if matches!(&other, Action::RemoveLayout{layout_id} if inner.organizer.restoring_layouts.contains(layout_id))
            {
                return Err("恢复完成后可移除布局".into());
            }
            edit(inner, |journal| {
                match other {
                    Action::CreateGroup { name: raw } => {
                        journal.organizer.groups.insert(
                            identifier(),
                            Group {
                                name: name(&raw)?,
                                members: vec![],
                            },
                        );
                    }
                    Action::RenameGroup {
                        group_id,
                        name: raw,
                    } => {
                        journal
                            .organizer
                            .groups
                            .get_mut(&group_id)
                            .ok_or("找不到工作组")?
                            .name = name(&raw)?
                    }
                    Action::RemoveGroup { group_id } => {
                        journal
                            .organizer
                            .groups
                            .remove(&group_id)
                            .ok_or("找不到工作组")?;
                    }
                    Action::AssignGroup {
                        window_id,
                        group_id,
                    } => {
                        if find_record(journal, &window_id).is_none() {
                            return Err("窗口记录已变化".into());
                        }
                        for group in journal.organizer.groups.values_mut() {
                            group.members.retain(|id| id != &window_id);
                        }
                        if let Some(id) = group_id {
                            journal
                                .organizer
                                .groups
                                .get_mut(&id)
                                .ok_or("找不到工作组")?
                                .members
                                .push(window_id);
                        }
                    }
                    Action::RemoveLayout { layout_id } => {
                        journal
                            .organizer
                            .layouts
                            .remove(&layout_id)
                            .ok_or("找不到布局")?;
                    }
                    _ => unreachable!(),
                }
                Ok(())
            })
        }),
    };
    changed(&app);
    result
}
