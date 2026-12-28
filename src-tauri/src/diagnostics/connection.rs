//! Bounded connection lifetimes and metadata, never SQL text or database content.
use super::*;
use rusqlite::Connection;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    ops::{Deref, DerefMut},
    panic::Location,
};

static ACTIVE: OnceLock<Mutex<BTreeMap<String, Context>>> = OnceLock::new();
pub(crate) struct DatabaseConnection {
    inner: Option<Connection>,
    context: Context,
    opened: Instant,
}
// Existing rusqlite transaction semantics are unchanged. These records identify
// observed application phases, not a system-level lock owner.
pub(crate) struct ObservedTransaction<'a>(Option<rusqlite::Transaction<'a>>, Context);
impl<'a> Deref for ObservedTransaction<'a> {
    type Target = rusqlite::Transaction<'a>;
    fn deref(&self) -> &Self::Target {
        self.0.as_ref().expect("live transaction")
    }
}
impl<'a> DerefMut for ObservedTransaction<'a> {
    fn deref_mut(&mut self) -> &mut Self::Target {
        self.0.as_mut().expect("live transaction")
    }
}
impl ObservedTransaction<'_> {
    pub fn commit(mut self) -> rusqlite::Result<()> {
        let _scope = Scope::enter(self.1.clone());
        sql("database.transaction_commit", || {
            self.0.take().expect("live transaction").commit()
        })
    }
}
impl Drop for ObservedTransaction<'_> {
    fn drop(&mut self) {
        if let Some(tx) = self.0.take() {
            let _scope = Scope::enter(self.1.clone());
            drop(tx);
            record(
                "database.transaction_drop",
                "drop_outcome_unobserved",
                Duration::ZERO,
                None,
                None,
                "context",
            );
        }
    }
}
impl DatabaseConnection {
    pub fn transaction(&mut self) -> rusqlite::Result<ObservedTransaction<'_>> {
        let _scope = Scope::enter(self.context.clone());
        sql("database.transaction_begin_deferred", || {
            self.inner.as_mut().expect("live connection").transaction()
        })
        .map(|tx| ObservedTransaction(Some(tx), self.context.clone()))
    }
    pub fn transaction_with_behavior(
        &mut self,
        behavior: rusqlite::TransactionBehavior,
    ) -> rusqlite::Result<ObservedTransaction<'_>> {
        let _scope = Scope::enter(self.context.clone());
        let stage = match behavior {
            rusqlite::TransactionBehavior::Immediate => "database.transaction_begin_immediate",
            rusqlite::TransactionBehavior::Exclusive => "database.transaction_begin_exclusive",
            _ => "database.transaction_begin_deferred",
        };
        sql(stage, || {
            self.inner
                .as_mut()
                .expect("live connection")
                .transaction_with_behavior(behavior)
        })
        .map(|tx| ObservedTransaction(Some(tx), self.context.clone()))
    }
}
impl Deref for DatabaseConnection {
    type Target = Connection;
    fn deref(&self) -> &Connection {
        self.inner.as_ref().expect("live database connection")
    }
}
impl DerefMut for DatabaseConnection {
    fn deref_mut(&mut self) -> &mut Connection {
        self.inner.as_mut().expect("live database connection")
    }
}
impl Drop for DatabaseConnection {
    fn drop(&mut self) {
        let _scope = Scope::enter(self.context.clone());
        let start = Instant::now();
        // Drop retains rusqlite's normal close semantics; no checkpoint or WAL mutation added.
        drop(self.inner.take());
        record_with_facts(
            "database.close",
            "execute",
            start.elapsed(),
            None,
            None,
            if start.elapsed().as_millis() >= SLOW_MS {
                "slow"
            } else {
                "context"
            },
            Some(json!({"connectionLifetimeMs":self.opened.elapsed().as_millis() as u64})),
        );
        if let Ok(mut active) = ACTIVE.get_or_init(Default::default).lock() {
            if let Some(id) = &self.context.connection_id {
                active.remove(id);
            }
        }
    }
}
fn peers(ctx: &Context) -> Value {
    let peers = ACTIVE
        .get_or_init(Default::default)
        .try_lock()
        .ok()
        .map(|a| {
            a.values()
                .filter(|c| c.database_key == ctx.database_key)
                .take(32)
                .cloned()
                .collect::<Vec<_>>()
        });
    json!({"managedActiveSample":peers,"sampleLimit":32,"lockOwner":"not observed","scope":"same database identity, managed open attempts/connections only; external processes and internal backup handles unobserved"})
}
fn observation(path: &Path, library: &str) -> Value {
    let peers = ACTIVE
        .get_or_init(Default::default)
        .try_lock()
        .ok()
        .map(|active| {
            active
                .values()
                .filter(|c| c.library_key == library)
                .take(32)
                .cloned()
                .collect::<Vec<_>>()
        });
    let files = ["vault.sqlite3", "vault.sqlite3-wal", "vault.sqlite3-shm"].map(|name| {
        match std::fs::metadata(path.join(name)) {
            Ok(meta) => json!({"file":name,"bytes":meta.len(),"modifiedMs":meta.modified().ok().and_then(|t|t.duration_since(UNIX_EPOCH).ok()).map(|t|t.as_millis() as u64)}),
            Err(e) => json!({"file":name,"ioKind":format!("{:?}",e.kind()),"osCode":e.raw_os_error()})
        }
    });
    json!({"managedActiveSample":peers,"sampleLimit":32,"files":files,"scope":"same owning library; compare databaseKey before inferring competitors; non-atomic metadata; no lock ownership proven"})
}
pub(crate) fn open_tracked(
    path: &Path,
    caller: &'static Location<'static>,
    action: impl FnOnce() -> Result<Connection, String>,
) -> Result<DatabaseConnection, String> {
    open_file(
        &path.join("vault.sqlite3"),
        Some(path),
        "working",
        caller,
        action,
    )
}
/// Database identity is separate from owning-library identity. Backup snapshots never
/// participate in the working file's peer sample, even within the same operation.
pub(crate) fn open_file(
    file: &Path,
    library: Option<&Path>,
    role: &'static str,
    caller: &'static Location<'static>,
    action: impl FnOnce() -> Result<Connection, String>,
) -> Result<DatabaseConnection, String> {
    let mut ctx = CONTEXT.with(|v| v.borrow().clone());
    if ctx.request_id.is_empty() {
        ctx.request_id = id();
        ctx.span_id = ctx.request_id.clone();
        ctx.operation = "database.unscoped".into();
        ctx.role = "unscoped".into();
    }
    if let Some(path) = library {
        ctx.library_key = opaque(&path.to_string_lossy());
    }
    ctx.database_key = Some(opaque(
        &std::fs::canonicalize(file)
            .unwrap_or_else(|_| file.to_path_buf())
            .to_string_lossy(),
    ));
    ctx.database_role = Some(role.into());
    ctx.connection_id = Some(id());
    // Rust's callsite is a source-relative filename, never a user's library path.
    ctx.caller = Some(format!(
        "{}:{}",
        caller
            .file()
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or("unknown"),
        caller.line()
    ));
    let scope = Scope::enter(ctx.clone());
    let opened = Instant::now();
    if let Ok(mut active) = ACTIVE.get_or_init(Default::default).lock() {
        if active.len() < 1024 {
            active.insert(ctx.connection_id.clone().unwrap(), ctx.clone());
        }
    }
    record_with_facts(
        "database.connection",
        "opening",
        Duration::ZERO,
        None,
        None,
        "context",
        Some(peers(&ctx)),
    );
    let result = action();
    record_with_facts(
        "database.connection",
        if result.is_ok() {
            "opened"
        } else {
            "open_failed"
        },
        opened.elapsed(),
        result.as_ref().err().map(String::as_str),
        None,
        if result.is_err() {
            "failure"
        } else {
            "context"
        },
        Some(peers(&ctx)),
    );
    if result.is_err() || opened.elapsed() >= Duration::from_secs(1) {
        record_with_facts(
            "database.connection_observation",
            "after_open",
            opened.elapsed(),
            result.as_ref().err().map(String::as_str),
            None,
            if result.is_err() { "failure" } else { "slow" },
            Some(observation(file.parent().unwrap_or(file), &ctx.library_key)),
        );
    }
    drop(scope);
    // Attribute subsequent SQL within the same request to its latest connection.
    // Never leak an unscoped request onto a reused blocking-worker thread.
    CONTEXT.with(|value| {
        let mut current = value.borrow_mut();
        if current.request_id == ctx.request_id {
            current.connection_id = ctx.connection_id.clone();
            current.caller = ctx.caller.clone();
            current.database_key = ctx.database_key.clone();
            current.database_role = ctx.database_role.clone();
        }
    });
    match result {
        Ok(inner) => Ok(DatabaseConnection {
            inner: Some(inner),
            context: ctx,
            opened,
        }),
        Err(error) => {
            if let Ok(mut active) = ACTIVE.get_or_init(Default::default).lock() {
                active.remove(ctx.connection_id.as_ref().unwrap());
            }
            Err(error)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn connection_lifetime_and_caller_follow_request_without_leaking_to_next_worker() {
        let root = tempfile::tempdir().unwrap();
        let request = id();
        let outer = Scope::enter(Context {
            request_id: request.clone(),
            span_id: request.clone(),
            operation: "test_open".into(),
            ..Default::default()
        });
        let connection = open_tracked(root.path(), Location::caller(), || {
            Connection::open_in_memory().map_err(|e| e.to_string())
        })
        .unwrap();
        let ctx = CONTEXT.with(|value| value.borrow().clone());
        assert_eq!(ctx.request_id, request);
        assert!(ctx.caller.as_ref().unwrap().starts_with("connection.rs:"));
        let connection_id = ctx.connection_id.unwrap();
        assert!(ACTIVE
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&connection_id));
        connection
            .execute_batch("CREATE TABLE data(value TEXT); INSERT INTO data VALUES ('kept');")
            .unwrap();
        drop(connection);
        assert!(!ACTIVE
            .get()
            .unwrap()
            .lock()
            .unwrap()
            .contains_key(&connection_id));
        drop(outer);
        assert!(CONTEXT.with(|value| value.borrow().request_id.is_empty()));
        assert!(open_tracked(root.path(), Location::caller(), || Err("protocol".into())).is_err());
        assert!(CONTEXT.with(|value| value.borrow().request_id.is_empty()));
        let sample = observation(root.path(), "none").to_string();
        assert!(!sample.contains(&root.path().display().to_string()));
    }
}
