use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use tauri::{AppHandle, Manager, WebviewWindow};
use uuid::Uuid;

const WORKSPACE_WINDOW_PREFIX: &str = "workspace-";

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowLibraryContext {
    pub(crate) window_id: String,
    pub(crate) library_id: String,
    pub(crate) library_name: String,
    pub(crate) library_path: String,
    pub(crate) binding_generation: u64,
}

impl WindowLibraryContext {
    pub(crate) fn window_title(&self) -> String {
        format!("{} - ThoughtRail", self.library_name)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LibraryEventTarget {
    pub(crate) window_label: String,
    pub(crate) binding_generation: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct LibraryEventRoute {
    pub(crate) library_id: String,
    pub(crate) source_window_id: String,
    pub(crate) sequence: u64,
    pub(crate) targets: Vec<LibraryEventTarget>,
}

#[derive(Debug)]
struct LibraryEntry {
    library_id: String,
    canonical_root: PathBuf,
    path_key: String,
    display_name: String,
    bound_windows: HashSet<String>,
    event_sequence: u64,
}

#[derive(Clone, Debug, Eq, PartialEq)]
struct WindowBinding {
    window_id: String,
    library_id: String,
    binding_generation: u64,
}

#[derive(Clone, Debug)]
pub(crate) struct LibraryBindingReservation {
    window_label: String,
    token: String,
    library_id: String,
    canonical_root: PathBuf,
    path_key: String,
    display_name: String,
    source_binding: Option<WindowBinding>,
}

#[derive(Clone, Debug)]
pub(crate) struct LibraryRenameReservation {
    pub(crate) token: String,
    pub(crate) source_window_label: String,
    pub(crate) library_id: String,
    pub(crate) canonical_root: PathBuf,
    pub(crate) old_name: String,
    pub(crate) new_name: String,
}

#[derive(Debug, Default)]
pub(crate) struct DocumentWindowState {
    pub(crate) sequence: u64,
    pub(crate) ids: HashSet<String>,
    pub(crate) temporary_preview_ids: HashSet<String>,
    pub(crate) staged_close: Option<bool>,
}

#[derive(Debug, Default)]
struct RegistryInner {
    contexts_by_id: HashMap<String, LibraryEntry>,
    id_by_canonical_path: HashMap<String, String>,
    window_bindings: HashMap<String, WindowBinding>,
    pending_window_bindings: HashMap<String, LibraryBindingReservation>,
    pending_library_renames: HashMap<String, LibraryRenameReservation>,
    next_binding_generation: u64,
    open_documents: HashMap<String, DocumentWindowState>,
    retained_drafts: HashMap<String, HashSet<String>>,
}

#[derive(Debug, Default)]
pub struct LibraryRegistry {
    inner: Mutex<RegistryInner>,
}

impl LibraryRegistry {
    pub(crate) fn reserve_window_binding(
        &self,
        window_label: &str,
        library_root: &Path,
        library_id: &str,
        display_name: &str,
    ) -> Result<LibraryBindingReservation, String> {
        validate_window_label(window_label)?;
        validate_library_identity(library_id, display_name)?;
        let canonical_root = canonical_library_root(library_root)?;
        let path_key = canonical_path_key(&canonical_root);
        let mut inner = self.lock()?;

        ensure_library_not_renaming(&inner, library_id)?;

        if inner.window_bindings.contains_key(window_label) {
            return Err(format!(
                "窗口 {window_label} 已绑定想法库；显式打开只能用于未绑定窗口"
            ));
        }
        if inner.pending_window_bindings.contains_key(window_label) {
            return Err(format!("窗口 {window_label} 已有想法库打开操作正在进行"));
        }
        validate_context_conflicts(&inner, &path_key, library_id, display_name.trim())?;
        validate_pending_conflicts(&inner, &path_key, library_id, display_name.trim())?;

        let reservation = LibraryBindingReservation {
            window_label: window_label.to_string(),
            token: Uuid::now_v7().to_string(),
            library_id: library_id.to_string(),
            canonical_root,
            path_key,
            display_name: display_name.trim().to_string(),
            source_binding: None,
        };
        inner
            .pending_window_bindings
            .insert(window_label.to_string(), reservation.clone());
        Ok(reservation)
    }

    pub(crate) fn commit_window_binding(
        &self,
        reservation: &LibraryBindingReservation,
        library_root: &Path,
        library_id: &str,
        display_name: &str,
    ) -> Result<WindowLibraryContext, String> {
        if reservation.source_binding.is_some() {
            return Err("切库预留不能作为首次窗口绑定提交".to_string());
        }
        validate_library_identity(library_id, display_name)?;
        let canonical_root = canonical_library_root(library_root)?;
        let path_key = canonical_path_key(&canonical_root);
        if reservation.library_id != library_id
            || reservation.path_key != path_key
            || reservation.display_name != display_name.trim()
            || reservation.canonical_root != canonical_root
        {
            return Err("初始化后的想法库身份与绑定预留不一致".to_string());
        }
        let window_id = window_id_for_label(&reservation.window_label)?;

        let mut inner = self.lock()?;
        let pending = inner
            .pending_window_bindings
            .get(&reservation.window_label)
            .ok_or_else(|| "想法库绑定预留已失效".to_string())?;
        if pending.token != reservation.token {
            return Err("想法库绑定预留令牌不一致".to_string());
        }
        if inner
            .window_bindings
            .contains_key(&reservation.window_label)
        {
            inner
                .pending_window_bindings
                .remove(&reservation.window_label);
            return Err("窗口在打开过程中已被绑定到其他想法库".to_string());
        }
        if let Err(error) =
            validate_context_conflicts(&inner, &path_key, library_id, display_name.trim())
        {
            inner
                .pending_window_bindings
                .remove(&reservation.window_label);
            return Err(error);
        }
        inner
            .pending_window_bindings
            .remove(&reservation.window_label);
        let binding_generation = next_binding_generation(&mut inner)?;

        inner
            .contexts_by_id
            .entry(library_id.to_string())
            .or_insert_with(|| LibraryEntry {
                library_id: library_id.to_string(),
                canonical_root: canonical_root.clone(),
                path_key: path_key.clone(),
                display_name: display_name.trim().to_string(),
                bound_windows: HashSet::new(),
                event_sequence: 0,
            });
        inner
            .id_by_canonical_path
            .insert(path_key, library_id.to_string());

        let binding = WindowBinding {
            window_id,
            library_id: library_id.to_string(),
            binding_generation,
        };
        inner
            .contexts_by_id
            .get_mut(library_id)
            .expect("library entry inserted above")
            .bound_windows
            .insert(reservation.window_label.clone());
        inner
            .window_bindings
            .insert(reservation.window_label.clone(), binding.clone());
        let entry = inner
            .contexts_by_id
            .get(library_id)
            .expect("library entry inserted above");
        snapshot(entry, &binding)
    }

    pub(crate) fn reserve_window_switch(
        &self,
        window_label: &str,
        library_root: &Path,
        library_id: &str,
        display_name: &str,
    ) -> Result<LibraryBindingReservation, String> {
        validate_window_label(window_label)?;
        validate_library_identity(library_id, display_name)?;
        let canonical_root = canonical_library_root(library_root)?;
        let path_key = canonical_path_key(&canonical_root);
        let mut inner = self.lock()?;
        let source_binding = inner
            .window_bindings
            .get(window_label)
            .cloned()
            .ok_or_else(|| "当前窗口尚未绑定想法库，不能执行运行中切换".to_string())?;
        let source_entry = inner
            .contexts_by_id
            .get(&source_binding.library_id)
            .ok_or_else(|| "当前窗口的想法库上下文不完整".to_string())?;
        ensure_library_not_renaming(&inner, &source_binding.library_id)?;
        ensure_library_not_renaming(&inner, library_id)?;
        if source_binding.library_id == library_id && source_entry.path_key == path_key {
            return Err("目标想法库已经是当前窗口使用的库".to_string());
        }
        if inner.pending_window_bindings.contains_key(window_label) {
            return Err(format!("窗口 {window_label} 已有想法库操作正在进行"));
        }
        validate_context_conflicts(&inner, &path_key, library_id, display_name.trim())?;
        validate_pending_conflicts(&inner, &path_key, library_id, display_name.trim())?;

        let reservation = LibraryBindingReservation {
            window_label: window_label.to_string(),
            token: Uuid::now_v7().to_string(),
            library_id: library_id.to_string(),
            canonical_root,
            path_key,
            display_name: display_name.trim().to_string(),
            source_binding: Some(source_binding),
        };
        inner
            .pending_window_bindings
            .insert(window_label.to_string(), reservation.clone());
        Ok(reservation)
    }

    pub(crate) fn commit_window_switch(
        &self,
        reservation: &LibraryBindingReservation,
        library_root: &Path,
        library_id: &str,
        display_name: &str,
    ) -> Result<WindowLibraryContext, String> {
        validate_library_identity(library_id, display_name)?;
        let canonical_root = canonical_library_root(library_root)?;
        let path_key = canonical_path_key(&canonical_root);
        if reservation.library_id != library_id
            || reservation.path_key != path_key
            || reservation.display_name != display_name.trim()
            || reservation.canonical_root != canonical_root
        {
            return Err("初始化后的目标想法库身份与切换预留不一致".to_string());
        }
        let source_binding = reservation
            .source_binding
            .as_ref()
            .ok_or_else(|| "首次窗口绑定预留不能作为切库提交".to_string())?
            .clone();

        let mut inner = self.lock()?;
        let pending = inner
            .pending_window_bindings
            .get(&reservation.window_label)
            .ok_or_else(|| "想法库切换预留已失效".to_string())?;
        if pending.token != reservation.token {
            return Err("想法库切换预留令牌不一致".to_string());
        }
        let current_binding = inner
            .window_bindings
            .get(&reservation.window_label)
            .ok_or_else(|| "切换提交前当前窗口的旧库绑定已经释放".to_string())?;
        if current_binding != &source_binding {
            return Err("切换提交前当前窗口的旧库绑定已经变化".to_string());
        }
        let source_entry = inner
            .contexts_by_id
            .get(&source_binding.library_id)
            .ok_or_else(|| "切换提交前旧想法库上下文已经释放".to_string())?;
        if !source_entry
            .bound_windows
            .contains(&reservation.window_label)
        {
            return Err("切换提交前旧想法库窗口成员关系已经变化".to_string());
        }
        validate_context_conflicts(&inner, &path_key, library_id, display_name.trim())?;
        let binding_generation = next_binding_generation(&mut inner)?;

        inner
            .contexts_by_id
            .entry(library_id.to_string())
            .or_insert_with(|| LibraryEntry {
                library_id: library_id.to_string(),
                canonical_root: canonical_root.clone(),
                path_key: path_key.clone(),
                display_name: display_name.trim().to_string(),
                bound_windows: HashSet::new(),
                event_sequence: 0,
            });
        inner
            .id_by_canonical_path
            .insert(path_key, library_id.to_string());

        let remove_source = {
            let source_entry = inner
                .contexts_by_id
                .get_mut(&source_binding.library_id)
                .expect("source context checked before mutation");
            source_entry.bound_windows.remove(&reservation.window_label);
            source_entry.bound_windows.is_empty()
        };
        if remove_source {
            let source_entry = inner
                .contexts_by_id
                .remove(&source_binding.library_id)
                .expect("source context checked above");
            inner.id_by_canonical_path.remove(&source_entry.path_key);
        }

        let binding = WindowBinding {
            window_id: source_binding.window_id,
            library_id: library_id.to_string(),
            binding_generation,
        };
        inner
            .contexts_by_id
            .get_mut(library_id)
            .expect("target context inserted above")
            .bound_windows
            .insert(reservation.window_label.clone());
        inner
            .window_bindings
            .insert(reservation.window_label.clone(), binding.clone());
        inner
            .pending_window_bindings
            .remove(&reservation.window_label);
        let target_entry = inner
            .contexts_by_id
            .get(library_id)
            .expect("target context inserted above");
        let result = snapshot(target_entry, &binding);
        inner.open_documents.remove(&reservation.window_label);
        result
    }

    pub(crate) fn reserve_library_rename(
        &self,
        source_window_label: &str,
        new_name: &str,
    ) -> Result<LibraryRenameReservation, String> {
        validate_window_label(source_window_label)?;
        let new_name = new_name.trim();
        if new_name.is_empty() {
            return Err("想法库名称不能为空".to_string());
        }
        let mut inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(source_window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库，不能修改库名".to_string())?;
        let library_id = binding.library_id.clone();
        let entry = inner
            .contexts_by_id
            .get(&library_id)
            .ok_or_else(|| "当前窗口的想法库上下文不完整".to_string())?;
        if entry.display_name == new_name {
            return Err("想法库名称没有变化".to_string());
        }
        ensure_library_not_renaming(&inner, &library_id)?;
        if inner.pending_window_bindings.values().any(|pending| {
            pending.library_id == library_id
                || pending
                    .source_binding
                    .as_ref()
                    .is_some_and(|source| source.library_id == library_id)
        }) {
            return Err("想法库正在打开新窗口或切换窗口，请稍后再修改名称".to_string());
        }
        let reservation = LibraryRenameReservation {
            token: Uuid::now_v7().to_string(),
            source_window_label: source_window_label.to_string(),
            library_id: library_id.clone(),
            canonical_root: entry.canonical_root.clone(),
            old_name: entry.display_name.clone(),
            new_name: new_name.to_string(),
        };
        inner
            .pending_library_renames
            .insert(library_id, reservation.clone());
        Ok(reservation)
    }

    pub(crate) fn window_labels_for_library_rename(
        &self,
        reservation: &LibraryRenameReservation,
    ) -> Result<Vec<String>, String> {
        let inner = self.lock()?;
        validate_library_rename_reservation(&inner, reservation)?;
        let entry = inner
            .contexts_by_id
            .get(&reservation.library_id)
            .ok_or_else(|| "改名前想法库上下文已经释放".to_string())?;
        let mut labels = entry.bound_windows.iter().cloned().collect::<Vec<_>>();
        labels.sort();
        Ok(labels)
    }

    pub(crate) fn commit_library_rename(
        &self,
        reservation: &LibraryRenameReservation,
    ) -> Result<Vec<(String, WindowLibraryContext)>, String> {
        let mut inner = self.lock()?;
        validate_library_rename_reservation(&inner, reservation)?;
        let contexts = {
            let entry = inner
                .contexts_by_id
                .get(&reservation.library_id)
                .ok_or_else(|| "改名提交前想法库上下文已经释放".to_string())?;
            if entry.canonical_root != reservation.canonical_root
                || entry.display_name != reservation.old_name
            {
                return Err("改名提交前想法库身份已经变化".to_string());
            }
            let mut labels = entry.bound_windows.iter().cloned().collect::<Vec<_>>();
            labels.sort();
            labels
                .into_iter()
                .map(|label| {
                    let binding = inner
                        .window_bindings
                        .get(&label)
                        .ok_or_else(|| "改名前窗口绑定缺失".to_string())?;
                    let mut context = snapshot(entry, binding)?;
                    context.library_name = reservation.new_name.clone();
                    Ok((label, context))
                })
                .collect::<Result<Vec<_>, String>>()?
        };
        inner
            .contexts_by_id
            .get_mut(&reservation.library_id)
            .expect("rename context validated above")
            .display_name = reservation.new_name.clone();
        inner
            .pending_library_renames
            .remove(&reservation.library_id);
        Ok(contexts)
    }

    pub(crate) fn cancel_library_rename(
        &self,
        reservation: &LibraryRenameReservation,
    ) -> Result<bool, String> {
        let mut inner = self.lock()?;
        let matches = inner
            .pending_library_renames
            .get(&reservation.library_id)
            .is_some_and(|pending| pending.token == reservation.token);
        if matches {
            inner
                .pending_library_renames
                .remove(&reservation.library_id);
        }
        Ok(matches)
    }

    pub(crate) fn cancel_window_binding(
        &self,
        reservation: &LibraryBindingReservation,
    ) -> Result<bool, String> {
        let mut inner = self.lock()?;
        let matches = inner
            .pending_window_bindings
            .get(&reservation.window_label)
            .is_some_and(|pending| pending.token == reservation.token);
        if matches {
            inner
                .pending_window_bindings
                .remove(&reservation.window_label);
        }
        Ok(matches)
    }

    pub fn bind_window(
        &self,
        window_label: &str,
        library_root: &Path,
        library_id: &str,
        display_name: &str,
    ) -> Result<WindowLibraryContext, String> {
        validate_window_label(window_label)?;
        validate_library_identity(library_id, display_name)?;
        let canonical_root = canonical_library_root(library_root)?;
        let path_key = canonical_path_key(&canonical_root);
        let mut inner = self.lock()?;

        ensure_library_not_renaming(&inner, library_id)?;

        if let Some(binding) = inner.window_bindings.get(window_label) {
            if binding.library_id != library_id {
                return Err(format!(
                    "窗口 {window_label} 已绑定其他想法库，M9.2 不允许直接切换"
                ));
            }
            let entry = inner
                .contexts_by_id
                .get(library_id)
                .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
            if entry.path_key != path_key {
                return Err(format!(
                    "想法库 UUID {library_id} 已绑定其他规范路径，已拒绝建立第二个权威上下文"
                ));
            }
            return snapshot(entry, binding);
        }

        if let Some(existing_id) = inner.id_by_canonical_path.get(&path_key) {
            if existing_id != library_id {
                return Err(format!(
                    "想法库路径已由 UUID {existing_id} 注册，不能再绑定 UUID {library_id}"
                ));
            }
        }
        if let Some(existing) = inner.contexts_by_id.get(library_id) {
            if existing.path_key != path_key {
                return Err(format!(
                    "想法库 UUID {library_id} 已绑定其他规范路径，已拒绝建立第二个权威上下文"
                ));
            }
        }

        inner
            .contexts_by_id
            .entry(library_id.to_string())
            .or_insert_with(|| LibraryEntry {
                library_id: library_id.to_string(),
                canonical_root: canonical_root.clone(),
                path_key: path_key.clone(),
                display_name: display_name.trim().to_string(),
                bound_windows: HashSet::new(),
                event_sequence: 0,
            });
        inner
            .id_by_canonical_path
            .insert(path_key, library_id.to_string());

        let window_id = window_id_for_label(window_label)?;
        let binding_generation = next_binding_generation(&mut inner)?;
        let binding = WindowBinding {
            window_id,
            library_id: library_id.to_string(),
            binding_generation,
        };
        inner
            .contexts_by_id
            .get_mut(library_id)
            .expect("library entry inserted above")
            .bound_windows
            .insert(window_label.to_string());
        inner
            .window_bindings
            .insert(window_label.to_string(), binding.clone());
        let entry = inner
            .contexts_by_id
            .get(library_id)
            .expect("library entry inserted above");
        snapshot(entry, &binding)
    }

    pub fn inherit_window(
        &self,
        parent_window_label: &str,
        child_window_label: &str,
        child_window_id: &str,
    ) -> Result<WindowLibraryContext, String> {
        validate_window_label(parent_window_label)?;
        validate_window_label(child_window_label)?;
        Uuid::parse_str(child_window_id).map_err(|_| "新窗口 UUID 无效".to_string())?;
        let expected_child_label = format!("{WORKSPACE_WINDOW_PREFIX}{child_window_id}");
        if child_window_label != expected_child_label {
            return Err("完整窗口标签与窗口 UUID 不一致".to_string());
        }
        let mut inner = self.lock()?;
        let parent_binding = inner
            .window_bindings
            .get(parent_window_label)
            .cloned()
            .ok_or_else(|| "当前窗口尚未绑定想法库，不能创建继承窗口".to_string())?;
        ensure_library_not_renaming(&inner, &parent_binding.library_id)?;

        if let Some(existing) = inner.window_bindings.get(child_window_label) {
            if existing.library_id == parent_binding.library_id
                && existing.window_id == child_window_id
            {
                let entry = inner
                    .contexts_by_id
                    .get(&existing.library_id)
                    .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
                return snapshot(entry, existing);
            }
            return Err(format!(
                "窗口标签 {child_window_label} 已被其他窗口身份占用"
            ));
        }

        let binding_generation = next_binding_generation(&mut inner)?;
        let binding = WindowBinding {
            window_id: child_window_id.to_string(),
            library_id: parent_binding.library_id.clone(),
            binding_generation,
        };
        let entry = inner
            .contexts_by_id
            .get_mut(&binding.library_id)
            .ok_or_else(|| "父窗口的想法库上下文已经释放".to_string())?;
        entry.bound_windows.insert(child_window_label.to_string());
        inner
            .window_bindings
            .insert(child_window_label.to_string(), binding.clone());
        let entry = inner
            .contexts_by_id
            .get(&binding.library_id)
            .expect("parent library entry checked above");
        snapshot(entry, &binding)
    }

    pub fn context_for_window(&self, window_label: &str) -> Result<WindowLibraryContext, String> {
        let inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库".to_string())?;
        let entry = inner
            .contexts_by_id
            .get(&binding.library_id)
            .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
        snapshot(entry, binding)
    }

    /// Root and window labels of a library while any window is still bound to it.
    pub(crate) fn bound_library_windows(
        &self,
        library_id: &str,
    ) -> Result<Option<(PathBuf, Vec<String>)>, String> {
        let inner = self.lock()?;
        Ok(inner
            .contexts_by_id
            .get(library_id)
            .filter(|entry| !entry.bound_windows.is_empty())
            .map(|entry| {
                let mut labels = entry.bound_windows.iter().cloned().collect::<Vec<_>>();
                labels.sort();
                (entry.canonical_root.clone(), labels)
            }))
    }

    pub(crate) fn has_window_binding(&self, window_label: &str) -> Result<bool, String> {
        validate_window_label(window_label)?;
        Ok(self.lock()?.window_bindings.contains_key(window_label))
    }

    pub fn library_root_for_window(&self, window_label: &str) -> Result<PathBuf, String> {
        let inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库".to_string())?;
        let entry = inner
            .contexts_by_id
            .get(&binding.library_id)
            .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
        Ok(entry.canonical_root.clone())
    }

    /// Serialize the last-window check with new bindings and inherited windows.
    /// A pending/active peer defers cleanup for the entire library, including
    /// documents that peer may have edited locally without saving yet.
    #[cfg(any(test, feature = "manual-acceptance"))]
    pub(crate) fn with_only_window_in_library<T>(
        &self,
        window_label: &str,
        expected_root: &Path,
        operation: impl FnOnce() -> Result<T, String>,
    ) -> Result<Option<T>, String> {
        let inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库".to_string())?;
        let entry = inner
            .contexts_by_id
            .get(&binding.library_id)
            .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
        if entry.canonical_root != expected_root {
            return Err("草稿回收期间窗口绑定已经变化".to_string());
        }
        if entry.bound_windows.len() != 1
            || inner.pending_window_bindings.values().any(|pending| {
                pending.library_id == binding.library_id || pending.window_label == window_label
            })
        {
            return Ok(None);
        }
        let result = operation();
        drop(inner);
        result.map(Some)
    }

    /// Registration, peer checks and draft transactions share the binding lock.
    /// A peer that has not mounted yet is conservatively treated as opening any document.
    pub(crate) fn with_document_window<T>(
        &self,
        window_label: &str,
        operation: impl FnOnce(
            &Path,
            &mut DocumentWindowState,
            &HashSet<String>,
            bool,
        ) -> Result<T, String>,
    ) -> Result<T, String> {
        let mut inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库".to_string())?;
        let entry = inner
            .contexts_by_id
            .get(&binding.library_id)
            .ok_or_else(|| "想法库上下文缺失".to_string())?;
        let root = entry.canonical_root.clone();
        let mut others = inner
            .retained_drafts
            .get(&binding.library_id)
            .cloned()
            .unwrap_or_default();
        let mut unknown_peer = false;
        others.extend(crate::window_sessions::workspaces::parked_documents(&root));
        for label in &entry.bound_windows {
            if label == window_label {
                continue;
            }
            if let Some(state) = inner.open_documents.get(label) {
                others.extend(state.ids.difference(&state.temporary_preview_ids).cloned());
            } else {
                unknown_peer = true;
            }
        }
        unknown_peer |= inner
            .pending_window_bindings
            .values()
            .any(|pending| pending.library_id == binding.library_id);
        let state = inner
            .open_documents
            .entry(window_label.to_string())
            .or_default();
        operation(&root, state, &others, unknown_peer)
    }

    /// The final visibility write may proceed only while every participating
    /// window still has the same binding it acknowledged before the write.
    pub(crate) fn with_privacy_participants<T>(
        &self,
        library: &str,
        participants: &HashMap<String, u64>,
        action: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let inner = self.lock()?;
        let entry = inner.contexts_by_id.get(library).ok_or("想法库已关闭")?;
        let has_pending = inner.pending_window_bindings.values()
            .any(|binding| binding.library_id == library);
        let same_windows = entry.bound_windows.len() == participants.len()
            && entry.bound_windows.iter().all(|label| {
                let binding = inner.window_bindings.get(label);
                binding.is_some_and(|binding| participants.get(label) == Some(&binding.binding_generation))
            });
        if has_pending || !same_windows {
            return Err("有窗口刚刚打开、关闭或切换了想法库，请重试".into());
        }
        let result = action();
        drop(inner);
        result
    }

    pub(crate) fn retain_failed_document_close(&self, window_label: &str) -> Result<(), String> {
        let mut inner = self.lock()?;
        let Some(binding) = inner.window_bindings.get(window_label) else {
            return Ok(());
        };
        let library_id = binding.library_id.clone();
        let ids: HashSet<String> = inner
            .open_documents
            .get(window_label)
            .map(|state| {
                state
                    .ids
                    .difference(&state.temporary_preview_ids)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default();
        inner
            .retained_drafts
            .entry(library_id)
            .or_default()
            .extend(ids);
        Ok(())
    }

    pub(crate) fn interrupt_document_window(&self, window_label: &str) -> Result<(), String> {
        // Clearing authorization and retaining leases must precede native destroy.
        // No business database writes and no successful-close decision here.
        {
            let mut inner = self.lock()?;
            if let Some(state) = inner.open_documents.get_mut(window_label) {
                state.staged_close = None;
            }
        }
        self.retain_failed_document_close(window_label)
    }

    pub fn library_id_for_window(&self, window_label: &str) -> Result<String, String> {
        let inner = self.lock()?;
        let binding = inner
            .window_bindings
            .get(window_label)
            .ok_or_else(|| "当前窗口尚未绑定想法库".to_string())?;
        if !inner.contexts_by_id.contains_key(&binding.library_id) {
            return Err("想法库注册表内部状态不完整".to_string());
        }
        Ok(binding.library_id.clone())
    }

    pub(crate) fn next_event_route(
        &self,
        source_window_label: &str,
    ) -> Result<LibraryEventRoute, String> {
        let mut inner = self.lock()?;
        let source_binding = inner
            .window_bindings
            .get(source_window_label)
            .cloned()
            .ok_or_else(|| "当前窗口尚未绑定想法库，不能广播变更".to_string())?;
        let (sequence, target_labels) = {
            let entry = inner
                .contexts_by_id
                .get_mut(&source_binding.library_id)
                .ok_or_else(|| "想法库注册表内部状态不完整".to_string())?;
            entry.event_sequence = entry
                .event_sequence
                .checked_add(1)
                .ok_or_else(|| "想法库事件序号已耗尽".to_string())?;
            let mut labels = entry
                .bound_windows
                .iter()
                .filter(|label| label.as_str() != source_window_label)
                .cloned()
                .collect::<Vec<_>>();
            labels.sort();
            (entry.event_sequence, labels)
        };
        let targets = target_labels
            .into_iter()
            .map(|window_label| {
                let binding = inner
                    .window_bindings
                    .get(&window_label)
                    .ok_or_else(|| "想法库事件目标窗口绑定缺失".to_string())?;
                if binding.library_id != source_binding.library_id {
                    return Err("想法库事件目标越过库边界".to_string());
                }
                Ok(LibraryEventTarget {
                    window_label,
                    binding_generation: binding.binding_generation,
                })
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(LibraryEventRoute {
            library_id: source_binding.library_id,
            source_window_id: source_binding.window_id,
            sequence,
            targets,
        })
    }

    pub fn release_window(&self, window_label: &str) -> Result<bool, String> {
        let mut inner = self.lock()?;
        inner.open_documents.remove(window_label);
        let released_pending = inner.pending_window_bindings.remove(window_label).is_some();
        let pending_rename_library = inner
            .pending_library_renames
            .values()
            .find(|pending| pending.source_window_label == window_label)
            .map(|pending| pending.library_id.clone());
        let released_pending_rename = pending_rename_library
            .as_ref()
            .is_some_and(|library_id| inner.pending_library_renames.remove(library_id).is_some());
        let Some(binding) = inner.window_bindings.remove(window_label) else {
            return Ok(released_pending || released_pending_rename);
        };
        let mut released_library = None;
        if let Some(entry) = inner.contexts_by_id.get_mut(&binding.library_id) {
            entry.bound_windows.remove(window_label);
            if entry.bound_windows.is_empty() {
                released_library = Some((entry.library_id.clone(), entry.path_key.clone()));
            }
        }
        if let Some((library_id, path_key)) = released_library {
            inner.contexts_by_id.remove(&library_id);
            inner.id_by_canonical_path.remove(&path_key);
        }
        Ok(true)
    }

    fn lock(&self) -> Result<MutexGuard<'_, RegistryInner>, String> {
        self.inner
            .lock()
            .map_err(|_| "想法库注册表锁已损坏".to_string())
    }

    #[cfg(test)]
    pub(crate) fn counts(&self) -> Result<(usize, usize), String> {
        let inner = self.lock()?;
        Ok((inner.contexts_by_id.len(), inner.window_bindings.len()))
    }

    #[cfg(test)]
    pub(crate) fn pending_count(&self) -> Result<usize, String> {
        Ok(self.lock()?.pending_window_bindings.len())
    }

    #[cfg(test)]
    pub(crate) fn pending_rename_count(&self) -> Result<usize, String> {
        Ok(self.lock()?.pending_library_renames.len())
    }
}

fn validate_library_rename_reservation(
    inner: &RegistryInner,
    reservation: &LibraryRenameReservation,
) -> Result<(), String> {
    let pending = inner
        .pending_library_renames
        .get(&reservation.library_id)
        .ok_or_else(|| "想法库改名预留已失效".to_string())?;
    if pending.token != reservation.token {
        return Err("想法库改名预留令牌不一致".to_string());
    }
    Ok(())
}

fn ensure_library_not_renaming(inner: &RegistryInner, library_id: &str) -> Result<(), String> {
    if inner.pending_library_renames.contains_key(library_id) {
        return Err("想法库正在修改名称，请稍后再打开或切换窗口".to_string());
    }
    Ok(())
}

fn validate_context_conflicts(
    inner: &RegistryInner,
    path_key: &str,
    library_id: &str,
    display_name: &str,
) -> Result<(), String> {
    if let Some(existing_id) = inner.id_by_canonical_path.get(path_key) {
        if existing_id != library_id {
            return Err(format!(
                "想法库路径已由 UUID {existing_id} 注册，不能再绑定 UUID {library_id}"
            ));
        }
    }
    if let Some(existing) = inner.contexts_by_id.get(library_id) {
        if existing.path_key != path_key {
            return Err(format!(
                "想法库 UUID {library_id} 已绑定其他规范路径，已拒绝建立第二个权威上下文"
            ));
        }
        if existing.display_name != display_name {
            return Err("想法库名称与已打开的权威上下文不一致".to_string());
        }
    }
    Ok(())
}

fn validate_pending_conflicts(
    inner: &RegistryInner,
    path_key: &str,
    library_id: &str,
    display_name: &str,
) -> Result<(), String> {
    for pending in inner.pending_window_bindings.values() {
        if pending.path_key == path_key && pending.library_id != library_id {
            return Err(format!(
                "想法库路径正由 UUID {} 预留，不能再打开 UUID {library_id}",
                pending.library_id
            ));
        }
        if pending.library_id == library_id && pending.path_key != path_key {
            return Err(format!(
                "想法库 UUID {library_id} 正在从其他规范路径打开，已拒绝建立第二个权威上下文"
            ));
        }
        if pending.library_id == library_id
            && pending.path_key == path_key
            && pending.display_name != display_name
        {
            return Err("同一想法库的并发打开请求使用了不同库名".to_string());
        }
    }
    Ok(())
}

fn validate_window_label(window_label: &str) -> Result<(), String> {
    if window_label.trim().is_empty() {
        return Err("窗口标签不能为空".to_string());
    }
    Ok(())
}

fn validate_library_identity(library_id: &str, display_name: &str) -> Result<(), String> {
    Uuid::parse_str(library_id).map_err(|_| "想法库 UUID 无效".to_string())?;
    if display_name.trim().is_empty() {
        return Err("想法库名称不能为空".to_string());
    }
    Ok(())
}

fn canonical_library_root(library_root: &Path) -> Result<PathBuf, String> {
    fs::canonicalize(library_root)
        .map_err(|error| format!("无法解析想法库规范路径 {}：{error}", library_root.display()))
}

fn canonical_path_key(path: &Path) -> String {
    let value = path.to_string_lossy().into_owned();
    if cfg!(windows) {
        value.to_lowercase()
    } else {
        value
    }
}

fn window_id_for_label(window_label: &str) -> Result<String, String> {
    if let Some(window_id) = window_label.strip_prefix(WORKSPACE_WINDOW_PREFIX) {
        Uuid::parse_str(window_id).map_err(|_| "完整窗口标签中的 UUID 无效".to_string())?;
        return Ok(window_id.to_string());
    }
    Ok(Uuid::now_v7().to_string())
}

fn next_binding_generation(inner: &mut RegistryInner) -> Result<u64, String> {
    inner.next_binding_generation = inner
        .next_binding_generation
        .checked_add(1)
        .ok_or_else(|| "窗口绑定世代已耗尽".to_string())?;
    Ok(inner.next_binding_generation)
}

fn snapshot(entry: &LibraryEntry, binding: &WindowBinding) -> Result<WindowLibraryContext, String> {
    if entry.library_id != binding.library_id {
        return Err("想法库注册表绑定与上下文不一致".to_string());
    }
    Ok(WindowLibraryContext {
        window_id: binding.window_id.clone(),
        library_id: binding.library_id.clone(),
        library_name: entry.display_name.clone(),
        library_path: entry.canonical_root.to_string_lossy().into_owned(),
        binding_generation: binding.binding_generation,
    })
}

#[tauri::command]
pub async fn get_window_library_context(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<WindowLibraryContext, String> {
    app.state::<LibraryRegistry>()
        .context_for_window(window.label())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    const LIBRARY_A: &str = "018f0000-0000-7000-8000-000000000101";
    const LIBRARY_B: &str = "018f0000-0000-7000-8000-000000000102";
    const WINDOW_A: &str = "018f0000-0000-7000-8000-000000000201";
    const WINDOW_B: &str = "018f0000-0000-7000-8000-000000000202";

    fn library_root(name: &str) -> (tempfile::TempDir, PathBuf) {
        let directory = tempdir().unwrap();
        let root = directory.path().join(name);
        fs::create_dir(&root).unwrap();
        (directory, root)
    }

    #[test]
    fn draft_cleanup_defers_for_live_library_peers_but_not_other_libraries() {
        let (_directory, root) = library_root("drafts.idea-vault");
        let (_other_directory, other) = library_root("other.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "草稿库")
            .unwrap();
        let canonical = fs::canonicalize(&root).unwrap();
        let peer = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        registry.inherit_window("main", &peer, WINDOW_A).unwrap();
        assert_eq!(
            registry
                .with_only_window_in_library("main", &canonical, || -> Result<(), String> {
                    panic!("a peer may hold unsaved body text");
                })
                .unwrap(),
            None
        );
        registry.release_window(&peer).unwrap();
        registry
            .bind_window("other", &other, LIBRARY_B, "其他库")
            .unwrap();
        assert_eq!(
            registry
                .with_only_window_in_library("main", &canonical, || Ok(42))
                .unwrap(),
            Some(42)
        );
    }

    #[test]
    fn draft_cleanup_defers_for_pending_open_or_switch_and_rejects_stale_paths() {
        let (_directory, root) = library_root("drafts.idea-vault");
        let (_other_directory, other) = library_root("other.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "草稿库")
            .unwrap();
        let canonical = fs::canonicalize(&root).unwrap();
        let reservation = registry
            .reserve_window_binding("opening", &root, LIBRARY_A, "草稿库")
            .unwrap();
        assert_eq!(
            registry
                .with_only_window_in_library("main", &canonical, || Ok(true))
                .unwrap(),
            None
        );
        registry.cancel_window_binding(&reservation).unwrap();
        let switching = registry
            .reserve_window_switch("main", &other, LIBRARY_B, "其他库")
            .unwrap();
        assert_eq!(
            registry
                .with_only_window_in_library("main", &canonical, || Ok(true))
                .unwrap(),
            None
        );
        registry.cancel_window_binding(&switching).unwrap();
        assert!(registry
            .with_only_window_in_library("main", &other, || Ok(true))
            .is_err());
        assert!(registry
            .with_only_window_in_library("missing", &canonical, || Ok(true))
            .is_err());
        assert_eq!(
            registry
                .with_only_window_in_library("main", &canonical, || Ok(true))
                .unwrap(),
            Some(true)
        );
    }

    #[test]
    fn draft_cleanup_serializes_the_database_operation_with_inherited_window_creation() {
        use std::sync::{mpsc, Arc};
        use std::time::Duration;
        let (_directory, root) = library_root("drafts.idea-vault");
        let registry = Arc::new(LibraryRegistry::default());
        registry
            .bind_window("main", &root, LIBRARY_A, "草稿库")
            .unwrap();
        let (started_tx, started_rx) = mpsc::channel();
        let (bound_tx, bound_rx) = mpsc::channel();
        let canonical = fs::canonicalize(&root).unwrap();
        let mut worker = None;
        registry
            .with_only_window_in_library("main", &canonical, || {
                let registry = registry.clone();
                worker = Some(std::thread::spawn(move || {
                    started_tx.send(()).unwrap();
                    registry
                        .inherit_window(
                            "main",
                            &format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}"),
                            WINDOW_A,
                        )
                        .unwrap();
                    bound_tx.send(()).unwrap();
                }));
                started_rx.recv().unwrap();
                assert!(bound_rx.recv_timeout(Duration::from_millis(50)).is_err());
                Ok(())
            })
            .unwrap();
        worker.unwrap().join().unwrap();
        bound_rx.recv().unwrap();
    }

    #[test]
    fn two_windows_share_one_library_context_with_independent_window_ids() {
        let (_directory, root) = library_root("shared.idea-vault");
        let registry = LibraryRegistry::default();
        let main = registry
            .bind_window("main", &root, LIBRARY_A, "共享库")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        let child = registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();

        assert_eq!(main.library_id, child.library_id);
        assert_ne!(main.window_id, child.window_id);
        assert_eq!(child.window_id, WINDOW_A);
        assert_eq!(
            registry.library_root_for_window("main").unwrap(),
            fs::canonicalize(&root).unwrap()
        );
        assert_eq!(
            registry.library_root_for_window(&child_label).unwrap(),
            fs::canonicalize(&root).unwrap()
        );
        assert_eq!(registry.library_id_for_window("main").unwrap(), LIBRARY_A);
        assert_eq!(
            registry.library_id_for_window(&child_label).unwrap(),
            LIBRARY_A
        );
        assert_eq!(registry.counts().unwrap(), (1, 2));
    }

    #[test]
    fn repeated_binding_is_idempotent_and_keeps_main_window_identity() {
        let (_directory, root) = library_root("stable.idea-vault");
        let registry = LibraryRegistry::default();
        let first = registry
            .bind_window("main", &root, LIBRARY_A, "稳定库")
            .unwrap();
        let second = registry
            .bind_window("main", &root, LIBRARY_A, "稳定库")
            .unwrap();

        assert_eq!(first, second);
        assert_eq!(registry.counts().unwrap(), (1, 1));
    }

    #[test]
    fn workspace_label_preserves_its_existing_window_uuid() {
        let (_directory, root) = library_root("workspace.idea-vault");
        let registry = LibraryRegistry::default();
        let label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        let context = registry
            .bind_window(&label, &root, LIBRARY_A, "窗口库")
            .unwrap();
        assert_eq!(context.window_id, WINDOW_A);
        let serialized = serde_json::to_value(context).unwrap();
        assert_eq!(serialized["windowId"], WINDOW_A);
        assert_eq!(serialized["libraryId"], LIBRARY_A);
        assert_eq!(serialized["libraryName"], "窗口库");
    }

    #[test]
    fn one_library_uuid_cannot_point_to_two_paths() {
        let (_first_directory, first_root) = library_root("first.idea-vault");
        let (_second_directory, second_root) = library_root("second.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &first_root, LIBRARY_A, "第一库")
            .unwrap();

        let error = registry
            .bind_window("secondary", &second_root, LIBRARY_A, "第二路径")
            .unwrap_err();
        assert!(error.contains("其他规范路径"));
        assert_eq!(registry.counts().unwrap(), (1, 1));
    }

    #[test]
    fn one_path_cannot_point_to_two_library_uuids() {
        let (_directory, root) = library_root("collision.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "第一身份")
            .unwrap();

        let error = registry
            .bind_window("secondary", &root, LIBRARY_B, "第二身份")
            .unwrap_err();
        assert!(error.contains("不能再绑定"));
        assert_eq!(registry.counts().unwrap(), (1, 1));
    }

    #[test]
    fn canonical_path_aliases_deduplicate_to_one_context() {
        let (_directory, root) = library_root("alias.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "路径别名")
            .unwrap();
        let alias = root.join(".");
        registry
            .bind_window("secondary", &alias, LIBRARY_A, "路径别名")
            .unwrap();
        assert_eq!(registry.counts().unwrap(), (1, 2));
    }

    #[test]
    fn a_reserved_library_is_not_visible_until_commit_and_can_be_cancelled() {
        let (_directory, root) = library_root("reserved.idea-vault");
        let registry = LibraryRegistry::default();
        let reservation = registry
            .reserve_window_binding("main", &root, LIBRARY_A, "预留库")
            .unwrap();

        assert!(registry.context_for_window("main").is_err());
        assert_eq!(registry.counts().unwrap(), (0, 0));
        assert_eq!(registry.pending_count().unwrap(), 1);
        assert!(registry.cancel_window_binding(&reservation).unwrap());
        assert_eq!(registry.pending_count().unwrap(), 0);
        assert!(!registry.cancel_window_binding(&reservation).unwrap());
    }

    #[test]
    fn two_reservations_for_the_same_library_reuse_one_context_after_commit() {
        let (_directory, root) = library_root("reserved-shared.idea-vault");
        let registry = LibraryRegistry::default();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        let main_reservation = registry
            .reserve_window_binding("main", &root, LIBRARY_A, "共享预留库")
            .unwrap();
        let child_reservation = registry
            .reserve_window_binding(&child_label, &root, LIBRARY_A, "共享预留库")
            .unwrap();

        let main = registry
            .commit_window_binding(&main_reservation, &root, LIBRARY_A, "共享预留库")
            .unwrap();
        let child = registry
            .commit_window_binding(&child_reservation, &root, LIBRARY_A, "共享预留库")
            .unwrap();

        assert_eq!(main.library_id, child.library_id);
        assert_ne!(main.window_id, child.window_id);
        assert_eq!(registry.counts().unwrap(), (1, 2));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn pending_bindings_reject_identity_conflicts_and_are_released_with_the_window() {
        let (_first_directory, first_root) = library_root("pending-first.idea-vault");
        let (_second_directory, second_root) = library_root("pending-second.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .reserve_window_binding("main", &first_root, LIBRARY_A, "预留一")
            .unwrap();

        assert!(registry
            .reserve_window_binding("secondary", &first_root, LIBRARY_B, "路径冲突")
            .unwrap_err()
            .contains("预留"));
        assert!(registry
            .reserve_window_binding("secondary", &second_root, LIBRARY_A, "身份冲突")
            .unwrap_err()
            .contains("其他规范路径"));
        assert!(registry.release_window("main").unwrap());
        assert_eq!(registry.pending_count().unwrap(), 0);
        assert_eq!(registry.counts().unwrap(), (0, 0));
    }

    #[test]
    fn switch_reservation_keeps_the_old_binding_authoritative_until_commit_or_cancel() {
        let (_first_directory, first_root) = library_root("switch-source.idea-vault");
        let (_second_directory, second_root) = library_root("switch-target.idea-vault");
        let registry = LibraryRegistry::default();
        let source = registry
            .bind_window("main", &first_root, LIBRARY_A, "原库")
            .unwrap();

        let reservation = registry
            .reserve_window_switch("main", &second_root, LIBRARY_B, "目标库")
            .unwrap();

        assert_eq!(registry.context_for_window("main").unwrap(), source);
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 1);
        assert!(registry.cancel_window_binding(&reservation).unwrap());
        assert_eq!(registry.context_for_window("main").unwrap(), source);
        assert_eq!(registry.counts().unwrap(), (1, 1));
    }

    #[test]
    fn switch_commit_atomically_moves_only_the_calling_window_and_preserves_its_uuid() {
        let (_first_directory, first_root) = library_root("switch-shared-source.idea-vault");
        let (_second_directory, second_root) = library_root("switch-shared-target.idea-vault");
        let registry = LibraryRegistry::default();
        let source = registry
            .bind_window("main", &first_root, LIBRARY_A, "共享原库")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();
        let reservation = registry
            .reserve_window_switch("main", &second_root, LIBRARY_B, "目标库")
            .unwrap();

        let switched = registry
            .commit_window_switch(&reservation, &second_root, LIBRARY_B, "目标库")
            .unwrap();

        assert_eq!(switched.window_id, source.window_id);
        assert_eq!(switched.library_id, LIBRARY_B);
        assert!(switched.binding_generation > source.binding_generation);
        assert_eq!(
            registry
                .context_for_window(&child_label)
                .unwrap()
                .library_id,
            LIBRARY_A
        );
        assert_eq!(registry.counts().unwrap(), (2, 2));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn switching_the_last_window_releases_only_the_old_unused_context() {
        let (_first_directory, first_root) = library_root("switch-last-source.idea-vault");
        let (_second_directory, second_root) = library_root("switch-last-target.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &first_root, LIBRARY_A, "单窗口原库")
            .unwrap();
        let reservation = registry
            .reserve_window_switch("main", &second_root, LIBRARY_B, "单窗口目标库")
            .unwrap();

        registry
            .commit_window_switch(&reservation, &second_root, LIBRARY_B, "单窗口目标库")
            .unwrap();

        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.library_id_for_window("main").unwrap(), LIBRARY_B);
        assert!(registry
            .bind_window("secondary", &first_root, LIBRARY_A, "单窗口原库")
            .is_ok());
    }

    #[test]
    fn stale_switch_commit_cannot_replace_a_reopened_window_binding() {
        let (_first_directory, first_root) = library_root("stale-switch-source.idea-vault");
        let (_second_directory, second_root) = library_root("stale-switch-target.idea-vault");
        let registry = LibraryRegistry::default();
        let first_binding = registry
            .bind_window("main", &first_root, LIBRARY_A, "原库")
            .unwrap();
        let stale = registry
            .reserve_window_switch("main", &second_root, LIBRARY_B, "迟到目标库")
            .unwrap();

        assert!(registry.release_window("main").unwrap());
        assert_eq!(registry.pending_count().unwrap(), 0);
        let reopened = registry
            .bind_window("main", &first_root, LIBRARY_A, "原库")
            .unwrap();
        assert!(reopened.binding_generation > first_binding.binding_generation);
        assert!(registry
            .commit_window_switch(&stale, &second_root, LIBRARY_B, "迟到目标库")
            .is_err());
        assert_eq!(
            registry.context_for_window("main").unwrap().library_id,
            LIBRARY_A
        );
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn same_identity_with_a_different_name_is_not_joined_silently() {
        let (_directory, root) = library_root("name-conflict.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "已打开名称")
            .unwrap();

        let error = registry
            .reserve_window_binding("secondary", &root, LIBRARY_A, "外部修改名称")
            .unwrap_err();

        assert!(error.contains("名称"));
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert_eq!(registry.pending_count().unwrap(), 0);
    }

    #[test]
    fn releasing_the_last_window_removes_the_unused_context() {
        let (_directory, root) = library_root("release.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "释放库")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_B}");
        registry
            .inherit_window("main", &child_label, WINDOW_B)
            .unwrap();

        let canonical = fs::canonicalize(&root).unwrap();
        assert_eq!(
            registry.bound_library_windows(LIBRARY_A).unwrap(),
            Some((
                canonical.clone(),
                vec!["main".to_string(), child_label.clone()]
            ))
        );
        assert!(registry.release_window("main").unwrap());
        assert_eq!(registry.counts().unwrap(), (1, 1));
        assert!(registry.context_for_window(&child_label).is_ok());
        assert_eq!(
            registry.bound_library_windows(LIBRARY_A).unwrap(),
            Some((canonical, vec![child_label.clone()]))
        );
        assert!(registry.release_window(&child_label).unwrap());
        assert_eq!(registry.counts().unwrap(), (0, 0));
        assert_eq!(registry.bound_library_windows(LIBRARY_A).unwrap(), None);
        assert!(!registry.release_window(&child_label).unwrap());
    }

    #[test]
    fn inheritance_requires_a_bound_parent_and_rejects_identity_reuse() {
        let (_directory, root) = library_root("inherit.idea-vault");
        let registry = LibraryRegistry::default();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        assert!(registry
            .inherit_window("missing", &child_label, WINDOW_A)
            .is_err());
        assert!(registry.library_root_for_window("missing").is_err());
        assert!(registry.library_id_for_window("missing").is_err());

        registry
            .bind_window("main", &root, LIBRARY_A, "继承库")
            .unwrap();
        registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();
        assert!(registry
            .inherit_window("main", &child_label, WINDOW_B)
            .is_err());
        assert!(registry
            .inherit_window(
                "main",
                &format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_B}"),
                WINDOW_A,
            )
            .is_err());
    }

    #[test]
    fn event_routes_only_to_other_windows_in_the_same_library() {
        let (_first_directory, first_root) = library_root("events-a.idea-vault");
        let (_second_directory, second_root) = library_root("events-b.idea-vault");
        let registry = LibraryRegistry::default();
        let main = registry
            .bind_window("main", &first_root, LIBRARY_A, "事件库 A")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        let child = registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();
        registry
            .bind_window("other-library", &second_root, LIBRARY_B, "事件库 B")
            .unwrap();

        let route = registry.next_event_route("main").unwrap();
        assert_eq!(route.library_id, LIBRARY_A);
        assert_eq!(route.source_window_id, main.window_id);
        assert_eq!(route.sequence, 1);
        assert_eq!(
            route.targets,
            vec![LibraryEventTarget {
                window_label: child_label,
                binding_generation: child.binding_generation,
            }]
        );
    }

    #[test]
    fn event_sequence_is_monotonic_per_library_and_binding_generation_is_snapshotted() {
        let (_first_directory, first_root) = library_root("sequence-a.idea-vault");
        let (_second_directory, second_root) = library_root("sequence-b.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &first_root, LIBRARY_A, "序号库 A")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_B}");
        let child = registry
            .inherit_window("main", &child_label, WINDOW_B)
            .unwrap();
        registry
            .bind_window("other-library", &second_root, LIBRARY_B, "序号库 B")
            .unwrap();

        assert_eq!(registry.next_event_route("main").unwrap().sequence, 1);
        let second = registry.next_event_route("main").unwrap();
        assert_eq!(second.sequence, 2);
        assert_eq!(
            second.targets[0].binding_generation,
            child.binding_generation
        );
        assert_eq!(
            registry.next_event_route("other-library").unwrap().sequence,
            1
        );
        assert!(registry.next_event_route("unbound").is_err());
    }

    #[test]
    fn library_rename_updates_every_bound_context_and_blocks_membership_changes() {
        let (_directory, root) = library_root("rename.idea-vault");
        let (_target_directory, target_root) = library_root("rename-target.idea-vault");
        let registry = LibraryRegistry::default();
        let main = registry
            .bind_window("main", &root, LIBRARY_A, "改名前")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        let child = registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();

        let reservation = registry.reserve_library_rename("main", "改名后").unwrap();
        assert_eq!(registry.pending_rename_count().unwrap(), 1);
        assert_eq!(
            registry
                .window_labels_for_library_rename(&reservation)
                .unwrap(),
            vec!["main".to_string(), child_label.clone()]
        );
        assert!(registry
            .inherit_window(
                "main",
                &format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_B}"),
                WINDOW_B
            )
            .unwrap_err()
            .contains("修改名称"));
        assert!(registry
            .reserve_window_switch("main", &target_root, LIBRARY_B, "目标库")
            .unwrap_err()
            .contains("修改名称"));

        let contexts = registry.commit_library_rename(&reservation).unwrap();
        assert_eq!(contexts.len(), 2);
        assert!(contexts
            .iter()
            .all(|(_, context)| context.library_name == "改名后"));
        let renamed_main = registry.context_for_window("main").unwrap();
        let renamed_child = registry.context_for_window(&child_label).unwrap();
        assert_eq!(renamed_main.binding_generation, main.binding_generation);
        assert_eq!(renamed_child.binding_generation, child.binding_generation);
        assert_eq!(renamed_main.window_title(), "改名后 - ThoughtRail");
        assert_eq!(registry.pending_rename_count().unwrap(), 0);
    }

    #[test]
    fn cancelling_library_rename_keeps_the_old_authoritative_name() {
        let (_directory, root) = library_root("rename-cancel.idea-vault");
        let registry = LibraryRegistry::default();
        let original = registry
            .bind_window("main", &root, LIBRARY_A, "保留名称")
            .unwrap();
        let reservation = registry.reserve_library_rename("main", "不应提交").unwrap();

        assert!(registry.cancel_library_rename(&reservation).unwrap());
        assert_eq!(registry.context_for_window("main").unwrap(), original);
        assert_eq!(registry.pending_rename_count().unwrap(), 0);
        assert!(!registry.cancel_library_rename(&reservation).unwrap());
    }

    #[test]
    fn releasing_the_rename_source_cancels_the_reservation_without_harming_sibling_windows() {
        let (_directory, root) = library_root("rename-source-release.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &root, LIBRARY_A, "可继续使用")
            .unwrap();
        let child_label = format!("{WORKSPACE_WINDOW_PREFIX}{WINDOW_A}");
        registry
            .inherit_window("main", &child_label, WINDOW_A)
            .unwrap();
        let stale_reservation = registry.reserve_library_rename("main", "不应残留").unwrap();

        assert!(registry.release_window("main").unwrap());
        assert_eq!(registry.pending_rename_count().unwrap(), 0);
        assert!(registry
            .commit_library_rename(&stale_reservation)
            .unwrap_err()
            .contains("失效"));
        assert_eq!(
            registry
                .context_for_window(&child_label)
                .unwrap()
                .library_name,
            "可继续使用"
        );

        let replacement = registry
            .reserve_library_rename(&child_label, "后来成功改名")
            .unwrap();
        registry.commit_library_rename(&replacement).unwrap();
        assert_eq!(
            registry
                .context_for_window(&child_label)
                .unwrap()
                .library_name,
            "后来成功改名"
        );
        assert!(registry.release_window(&child_label).unwrap());
        assert_eq!(registry.counts().unwrap(), (0, 0));
    }

    #[test]
    fn repeated_multilibrary_window_lifecycle_keeps_routes_and_contexts_isolated() {
        let (_first_directory, first_root) = library_root("lifecycle-a.idea-vault");
        let (_second_directory, second_root) = library_root("lifecycle-b.idea-vault");
        let registry = LibraryRegistry::default();
        registry
            .bind_window("main", &first_root, LIBRARY_A, "压力库 A")
            .unwrap();
        registry
            .bind_window("other-library", &second_root, LIBRARY_B, "压力库 B")
            .unwrap();

        for index in 0..128 {
            let parent = if index % 2 == 0 {
                "main"
            } else {
                "other-library"
            };
            let expected_library = if index % 2 == 0 { LIBRARY_A } else { LIBRARY_B };
            let window_id = Uuid::now_v7().to_string();
            let label = format!("{WORKSPACE_WINDOW_PREFIX}{window_id}");
            let child = registry.inherit_window(parent, &label, &window_id).unwrap();
            assert_eq!(child.library_id, expected_library);

            let route = registry.next_event_route(parent).unwrap();
            assert_eq!(route.library_id, expected_library);
            assert_eq!(route.targets.len(), 1);
            assert_eq!(route.targets[0].window_label, label);
            assert!(registry.release_window(&label).unwrap());
            assert_eq!(registry.counts().unwrap(), (2, 2));
        }

        assert_eq!(registry.pending_count().unwrap(), 0);
        assert_eq!(registry.pending_rename_count().unwrap(), 0);
        assert!(registry.release_window("main").unwrap());
        assert!(registry.release_window("other-library").unwrap());
        assert_eq!(registry.counts().unwrap(), (0, 0));
    }

    #[test]
    fn window_title_uses_the_bound_library_name() {
        let (_directory, root) = library_root("title.idea-vault");
        let context = LibraryRegistry::default()
            .bind_window("main", &root, LIBRARY_A, "作者想法库")
            .unwrap();
        assert_eq!(context.window_title(), "作者想法库 - ThoughtRail");
    }
}
