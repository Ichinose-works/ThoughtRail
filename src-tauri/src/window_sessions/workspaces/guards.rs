use super::*;

// Parked windows still own their temporary documents. Keep these claims separate
// from the permanent conservative claims used for an unclean WebView exit.
type Claims = HashMap<String, (PathBuf, HashSet<String>)>;
static PARKED: OnceLock<Mutex<Claims>> = OnceLock::new();
fn claims() -> std::sync::MutexGuard<'static, Claims> {
    PARKED
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}
fn claim(record: &WindowRecord) -> (PathBuf, HashSet<String>) {
    let root = PathBuf::from(&record.library_path);
    let ids = record.payload["temporaryIds"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();
    (root.canonicalize().unwrap_or(root), ids)
}
pub(super) fn protect(record: &WindowRecord) {
    claims().insert(record.id.clone(), claim(record));
}
pub(super) fn release(id: &str) {
    claims().remove(id);
}
pub(in crate::window_sessions) fn load_parked_guards(organizer: &Organizer) {
    *claims() = organizer
        .parked
        .iter()
        .map(|(id, record)| (id.clone(), claim(record)))
        .collect();
}
pub(crate) fn parked_documents(root: &Path) -> HashSet<String> {
    claims()
        .values()
        .filter(|(path, _)| path == root)
        .flat_map(|(_, ids)| ids.iter().cloned())
        .collect()
}
pub(crate) fn is_parked(app: &AppHandle, label: &str) -> bool {
    locked(app, |inner| {
        Ok(inner.organizer.park_committed.contains(label))
    })
    .unwrap_or(false)
}
pub(in crate::window_sessions) fn release_restored_guard(inner: &Inner, label: &str, id: &str) {
    if inner.organizer.registered.contains(label)
        && !inner.journal.organizer.parked.contains_key(id)
    {
        release(id);
    }
}
pub(crate) fn registered_workspace(app: &AppHandle, label: &str) {
    let _ = locked(app, |inner| {
        inner.organizer.registered.insert(label.to_string());
        if let Some(id) = inner.bindings.get(label) {
            release_restored_guard(inner, label, id);
        }
        Ok(())
    });
}
