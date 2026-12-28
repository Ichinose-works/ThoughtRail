//! Rust panics: category and code location only, never the panic message.
use super::{id, journal::CrashEntry, now, Context, Metadata, Record, CONTEXT, LOGGER};
use serde_json::json;
use std::{
    io::Write,
    path::{Component, Path, PathBuf},
    sync::{atomic::Ordering, OnceLock},
};

static TARGET: OnceLock<(PathBuf, Metadata)> = OnceLock::new();

/// The last components of a source path: enough to find the code, without the build machine's folders.
pub(super) fn location(file: &str, line: u32) -> String {
    let parts: Vec<String> = Path::new(&file.replace('\\', "/"))
        .components()
        .filter_map(|c| match c {
            Component::Normal(part) => Some(part.to_string_lossy().into_owned()),
            _ => None,
        })
        .collect();
    let start = parts.len().saturating_sub(3);
    format!("{}:{line}", parts[start..].join("/"))
}

pub(super) fn entry(metadata: Metadata, context: Context, location: String) -> CrashEntry {
    let mut context = context;
    if context.request_id.is_empty() {
        context.request_id = id();
        context.operation = "app.panic".into();
        context.role = "unscoped".into();
    }
    CrashEntry {
        metadata,
        record: Record {
            at_ms: now(),
            context,
            thread_key: format!("{:?}", std::thread::current().id()),
            stage: "app.panic".into(),
            phase: "panicked".into(),
            elapsed_ms: 0,
            error: Some("panic".into()),
            sqlite_primary: None,
            sqlite_extended: None,
            kind: "crash".into(),
            facts: Some(json!({"crashId":id(),"category":"rust_panic","location":location})),
        },
    }
}

/// Writes one line before the default hook runs, so it survives an abort; the next start turns it into an event.
pub(super) fn install(root: PathBuf, metadata: Metadata) {
    if TARGET.set((root, metadata)).is_err() {
        return;
    }
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if let Some((root, metadata)) = TARGET.get() {
            let location = info
                .location()
                .map(|l| location(l.file(), l.line()))
                .unwrap_or_else(|| "unknown".into());
            let context = CONTEXT
                .try_with(|c| c.try_borrow().map(|c| c.clone()).unwrap_or_default())
                .unwrap_or_default();
            let entry = entry(metadata.clone(), context, location);
            if let Ok(line) = serde_json::to_vec(&entry) {
                let _ = std::fs::create_dir_all(root);
                if let Ok(mut file) = std::fs::OpenOptions::new()
                    .create(true)
                    .append(true)
                    .open(root.join(super::journal::CRASH_FILE))
                {
                    let _ = file.write_all(&[line.as_slice(), b"\n"].concat());
                    let _ = file.flush();
                }
            }
            // A caught panic leaves the process running: record it now as well. The crash ID avoids a duplicate.
            if let Some(logger) = LOGGER.get() {
                if logger.sender.try_send(entry.record).is_err() {
                    logger.dropped.fetch_add(1, Ordering::Relaxed);
                }
            }
        }
        previous(info);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn keeps_only_the_last_path_components() {
        assert_eq!(
            location(
                r"C:\Users\someone\.cargo\registry\src\index\tauri-2.11.5\src\app.rs",
                12
            ),
            "tauri-2.11.5/src/app.rs:12"
        );
        assert_eq!(
            location("src/storage/organization/watch.rs", 40),
            "storage/organization/watch.rs:40"
        );
        assert_eq!(location("lib.rs", 1), "lib.rs:1");
    }
    #[test]
    fn crash_records_carry_category_and_location_only() {
        let entry = entry(
            Metadata::new("test".into()),
            Context::default(),
            "x.rs:1".into(),
        );
        assert_eq!(entry.record.kind, "crash");
        assert_eq!(entry.record.error.as_deref(), Some("panic"));
        let facts = entry.record.facts.unwrap();
        assert_eq!(facts["category"], "rust_panic");
        assert_eq!(facts["location"], "x.rs:1");
        assert!(facts["crashId"].as_str().is_some());
    }
}
