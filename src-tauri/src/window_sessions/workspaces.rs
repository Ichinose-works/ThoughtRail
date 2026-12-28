//! A stable window ID represents one workspace across live, parked and reopened states.
//! The live map alone participates in automatic crash/session recovery.
use super::*;
use crate::library_registry::{LibraryRegistry, WindowLibraryContext};
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::json;
use tauri::Emitter;

#[cfg(feature = "manual-acceptance")]
mod acceptance;
#[cfg(feature = "manual-acceptance")]
pub(crate) use acceptance::{check_acceptance_journal, reset_acceptance_samples, retire_acceptance_windows};
pub(crate) mod catalog;
pub(crate) mod dispatch;
mod guards;
mod privacy;
#[cfg(test)]
mod tests;
pub(crate) use guards::{is_parked, parked_documents, registered_workspace};
pub(super) use guards::{load_parked_guards, release_restored_guard};
pub(crate) use privacy::{forget_document, public_tag_scope};
pub(super) use privacy::scrub_private;

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub(super) struct Organizer {
    pub(super) parked: BTreeMap<String, WindowRecord>,
    pub(super) closed: BTreeMap<String, ClosedWindow>,
    groups: BTreeMap<String, Group>,
    layouts: BTreeMap<String, Layout>,
    recent_tabs: BTreeMap<String, Vec<ClosedTab>>,
    pub(super) landing: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct ClosedWindow {
    record: WindowRecord,
    order: String,
}
#[derive(Clone, Serialize, Deserialize)]
struct Group {
    name: String,
    members: Vec<String>,
}
#[derive(Clone, Serialize, Deserialize)]
struct Layout {
    name: String,
    windows: Vec<WindowRecord>,
    #[serde(default)]
    pending: Option<Vec<String>>,
}
impl Layout {
    fn start_restore(&mut self) -> Vec<WindowRecord> {
        let pending = self
            .pending
            .get_or_insert_with(|| self.windows.iter().map(|r| r.id.clone()).collect());
        self.windows
            .iter()
            .filter(|r| pending.contains(&r.id))
            .cloned()
            .collect()
    }
    fn restored_member(&mut self, id: &str) {
        if let Some(pending) = &mut self.pending {
            pending.retain(|value| value != id);
            if pending.is_empty() {
                self.pending = None;
            }
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
struct ClosedTab {
    id: String,
    view: Option<Value>,
}

#[derive(Default)]
pub(super) struct Runtime {
    pub(super) parking: HashMap<String, String>,
    pub(super) park_committed: HashSet<String>,
    pub(super) opening: HashSet<String>,
    pub(super) requests: HashMap<String, PendingRequest>,
    pub(super) renderer: HashMap<String, String>,
    pub(super) explicit_restore: HashSet<String>,
    pub(super) registered: HashSet<String>,
    pub(super) applying_layout: HashSet<String>,
    restoring_layouts: HashSet<String>,
}
pub(super) struct PendingRequest {
    request: Request,
    layout: Option<WindowRecord>,
    taken: bool,
    reply: tokio::sync::oneshot::Sender<Result<(), String>>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Request {
    kind: &'static str,
    request_id: String,
    library_id: String,
    document_id: Option<String>,
    view_state: Option<Value>,
}

fn locked<T>(
    app: &AppHandle,
    f: impl FnOnce(&mut Inner) -> Result<T, String>,
) -> Result<T, String> {
    let state = app.state::<WindowSessions>();
    let mut inner = state.0.lock().map_err(|_| "窗口状态正忙")?;
    if inner.path.as_os_str().is_empty() {
        return Err("窗口恢复记录尚未就绪".into());
    }
    f(&mut inner)
}

fn edit<T>(
    inner: &mut Inner,
    mutate: impl FnOnce(&mut Journal) -> Result<T, String>,
) -> Result<T, String> {
    let old = inner.journal.clone();
    let result = mutate(&mut inner.journal).and_then(|value| write_journal(inner).map(|_| value));
    if result.is_err() {
        inner.journal = old;
    }
    result
}
pub(super) fn changed(app: &AppHandle) {
    let _ = app.emit("thoughtrail-workspaces-changed", ());
}
pub(super) fn window_index_changed(
    previous: Option<&WindowRecord>,
    current: &WindowRecord,
) -> bool {
    let Some(previous) = previous else {
        return true;
    };
    previous.library_id != current.library_id
        || [
            "/rangeTitle",
            "/previewId",
            "/quickPair/ids",
            "/sidebar/workspace/activeDocumentId",
            "/sidebar/workspace/pinnedIds",
            "/sidebar/workspace/viewMode",
        ]
        .into_iter()
        .any(|path| previous.payload.pointer(path) != current.payload.pointer(path))
}
pub(super) fn notify_window_index(app: &AppHandle) {
    let _ = app.emit("thoughtrail-workspaces-changed", json!({"windows":true}));
}
fn context(app: &AppHandle, label: &str) -> Result<WindowLibraryContext, String> {
    app.state::<LibraryRegistry>().context_for_window(label)
}
#[track_caller]
pub(crate) fn open_readonly(root: &Path) -> Result<crate::diagnostics::DatabaseConnection, String> {
    let path = root.join("vault.sqlite3");
    crate::diagnostics::open_file(
        &path,
        Some(root),
        "workspace_readonly",
        std::panic::Location::caller(),
        || {
            Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
                .map_err(|error| error.to_string())
        },
    )
}
fn identifier() -> String {
    Uuid::now_v7().to_string()
}
fn group_for<'a>(organizer: &'a Organizer, id: &str) -> Option<&'a str> {
    organizer
        .groups
        .iter()
        .find(|(_, group)| group.members.iter().any(|member| member == id))
        .map(|(key, _)| key.as_str())
}
pub(super) fn validate_organizer(organizer: &Organizer) -> Result<(), String> {
    for (id, entry) in &organizer.closed {
        if id != &entry.record.id {
            return Err("最近关闭的窗口身份无效".into());
        }
        validate_record(&entry.record)?;
    }
    for layout in organizer.layouts.values() {
        for record in &layout.windows {
            validate_record(record)?;
        }
    }
    Ok(())
}
fn find_record<'a>(journal: &'a Journal, id: &str) -> Option<&'a WindowRecord> {
    journal
        .windows
        .get(id)
        .or_else(|| journal.organizer.parked.get(id))
        .or_else(|| journal.organizer.closed.get(id).map(|entry| &entry.record))
}
fn parked_members(organizer: &Organizer, group_id: &str) -> Result<Vec<WindowRecord>, String> {
    let group = organizer
        .groups
        .get(group_id)
        .ok_or("找不到工作组")?;
    Ok(group
        .members
        .iter()
        .filter_map(|id| organizer.parked.get(id).cloned())
        .collect())
}

fn reserve_park(inner: &mut Inner, label: &str, id: &str) -> Result<(), String> {
    if inner.group.is_some()
        || inner.organizer.requests.contains_key(label)
        || inner.organizer.applying_layout.contains(label)
        || inner.organizer.parking.contains_key(label)
    {
        return Err("窗口正在关闭或切换".into());
    }
    inner.organizer.parking.insert(label.into(), id.into());
    Ok(())
}

pub(super) fn park_member_on_close(
    inner: &mut Inner,
    label: &str,
) -> Result<Option<String>, String> {
    let Some(id) = inner.bindings.get(label).cloned() else {
        return Ok(None);
    };
    if group_for(&inner.journal.organizer, &id).is_none() {
        return Ok(None);
    }
    reserve_park(inner, label, &id)?;
    Ok(Some(format!("park:{id}")))
}

// Named layouts and successfully closed windows contain presentation, never old editable text.
fn presentation(record: &WindowRecord) -> WindowRecord {
    let mut snapshot = record.clone();
    let payload = &mut snapshot.payload;
    for key in ["bodies", "temporaryIds", "titleDrafts", "sidebarNameDrafts"] {
        payload[key] = json!([]);
    }
    payload["panels"] = Value::Null;
    payload["dialogs"] = json!({"settings":false, "transfer":false, "aiQueue":false});
    snapshot
}

pub(super) fn landing_window(organizer: &Organizer) -> Option<WindowRecord> {
    let mut blank = presentation(organizer.parked.get(organizer.landing.as_ref()?)?);
    blank.id = identifier();
    let p = &mut blank.payload;
    p["search"] = json!({"query":"", "fields":"all", "wholeLibrary":false});
    p["selection"] = json!({"ids":[], "mode":false, "flowOnly":false});
    p["previewId"] = Value::Null;
    p["quickPair"] = Value::Null;
    p["presentation"] = json!({"maximized":false, "fullscreen":false, "minimized":false});
    p["sidebar"] = json!({"folders":[],"aggregateRoot":false,"aggregateFolders":[],"tags":[],
        "documentGroups":[],"recent":false,"workspace":{"sidebarHidden":false,"sidebarWidth":260,
        "viewMode":"single","activeFolderId":"inbox","activeDocumentId":null,"display":{},
        "pinnedIds":[],"documentViews":[],"flowAnchor":null}});
    Some(blank)
}

pub(super) fn commit_park(inner: &mut Inner, label: &str, id: &str) -> Result<(), String> {
    if inner.organizer.parking.get(label).map(String::as_str) != Some(id) {
        return Err("暂存请求已失效".into());
    }
    edit(inner, |journal| {
        let record = journal.windows.remove(id).ok_or("窗口还没有可暂存的记录")?;
        journal.organizer.parked.insert(id.into(), record);
        if journal.windows.is_empty() {
            journal.organizer.landing = Some(id.into());
        }
        Ok(())
    })?;
    inner.organizer.park_committed.insert(label.into());
    guards::protect(
        inner
            .journal
            .organizer
            .parked
            .get(id)
            .ok_or("暂存记录缺失")?,
    );
    Ok(())
}

pub(super) fn cancel_park(inner: &mut Inner, label: &str) -> Result<(), String> {
    if inner.organizer.park_committed.contains(label) {
        let id = inner
            .organizer
            .parking
            .get(label)
            .cloned()
            .ok_or("暂存窗口身份丢失")?;
        edit(inner, |journal| {
            let record = journal
                .organizer
                .parked
                .remove(&id)
                .ok_or("暂存记录已失效")?;
            journal.windows.insert(id.clone(), record);
            if journal.organizer.landing.as_ref() == Some(&id) {
                journal.organizer.landing = None;
            }
            Ok(())
        })?;
        guards::release(&id);
    }
    inner.organizer.park_committed.remove(label);
    inner.organizer.parking.remove(label);
    Ok(())
}

pub(super) fn remember_closed_window(inner: &mut Inner, id: &str) -> Result<(), String> {
    edit(inner, |journal| {
        if let Some(record) = journal.windows.remove(id) {
            journal.organizer.closed.insert(
                id.into(),
                ClosedWindow {
                    record: presentation(&record),
                    order: identifier(),
                },
            );
            let organizer = &mut journal.organizer;
            let mut ungrouped: Vec<_> = organizer
                .closed
                .iter()
                .filter(|(id, _)| group_for(organizer, id).is_none())
                .map(|(id, entry)| (entry.order.clone(), id.clone()))
                .collect();
            ungrouped.sort();
            for (_, id) in ungrouped.iter().rev().skip(24) {
                organizer.closed.remove(id);
            }
        }
        Ok(())
    })
}
