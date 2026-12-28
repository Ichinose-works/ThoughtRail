//! One bounded recovery probe per bound library; never a failed full-snapshot fan-out.
use crate::{diagnostics, storage};
use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};
const RETRY_MS: u64 = 60_000;
const MANUAL_MIN_MS: u64 = 5_000;
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ProbeReceipt {
    pub ready: bool,
    pub checked_at_ms: u64,
    pub next_check_ms: u64,
    pub reason: Option<String>,
}
#[derive(Default)]
struct Gate {
    last: Option<ProbeReceipt>,
}
#[derive(Default)]
pub(crate) struct SyncRecoveryState {
    gates: Mutex<HashMap<PathBuf, Arc<Mutex<Gate>>>>,
}
impl SyncRecoveryState {
    fn gate(&self, root: &Path) -> Result<Arc<Mutex<Gate>>, String> {
        let mut gates = self.gates.lock().map_err(|_| "同步恢复协调不可用")?;
        if !gates.contains_key(root) && gates.len() >= 128 {
            gates.retain(|_, value| Arc::strong_count(value) > 1);
            if gates.len() >= 128 {
                return Err("同步恢复协调繁忙，请稍后重试".into());
            }
        }
        Ok(gates.entry(root.to_owned()).or_default().clone())
    }
}
fn probe(
    gate: &Mutex<Gate>,
    observed_failure_ms: u64,
    manual: bool,
    clock: impl Fn() -> u64,
    action: impl FnOnce() -> Result<(), String>,
) -> ProbeReceipt {
    let current = clock();
    let Ok(mut gate) = gate.try_lock() else {
        return ProbeReceipt {
            next_check_ms: current + RETRY_MS,
            ..Default::default()
        };
    };
    if let Some(last) = &gate.last {
        if last.ready && last.checked_at_ms >= observed_failure_ms && current < last.next_check_ms {
            return last.clone();
        }
        let due = if manual {
            last.checked_at_ms + MANUAL_MIN_MS
        } else {
            last.next_check_ms
        };
        if current < due {
            return ProbeReceipt {
                ready: false,
                next_check_ms: due,
                ..last.clone()
            };
        }
    }
    let result = action();
    let checked = clock();
    let receipt = ProbeReceipt {
        ready: result.is_ok(),
        checked_at_ms: checked,
        next_check_ms: checked + RETRY_MS,
        reason: result.err(),
    };
    gate.last = Some(receipt.clone());
    receipt
}
fn check_database(root: &Path) -> Result<(), String> {
    diagnostics::measure("sync.recovery_probe", || {
        if !root.join("vault.sqlite3").is_file() {
            return Err("想法库数据库不可访问，请检查原路径后手动重试".into());
        }
        let connection = storage::open_database(root)?;
        let version: i64 = diagnostics::sql("sync.schema_read", || {
            connection.query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |row| row.get(0),
            )
        })
        .map_err(|error| format!("同步恢复检查失败：{error}"))?;
        if version != storage::SCHEMA_VERSION {
            return Err("数据库版本已变化，请重新打开想法库完成校验".into());
        }
        Ok(())
    })
}
#[tauri::command]
pub(crate) async fn probe_vault_sync(
    window: WebviewWindow,
    observed_failure_ms: u64,
    manual: bool,
    diagnostic: Option<diagnostics::RequestTrace>,
) -> Result<ProbeReceipt, String> {
    let worker_window = window.clone();
    diagnostics::blocking_request(window, "probe_vault_sync", diagnostic, move |root| {
        let state = worker_window.state::<SyncRecoveryState>();
        let gate = state.gate(&root)?;
        Ok(probe(
            &gate,
            observed_failure_ms.min(now()),
            manual,
            now,
            || check_database(&root),
        ))
    })
    .await
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_failures_are_bounded_and_newer_failures_do_not_reuse_success() {
        let gate = Mutex::new(Gate::default());
        let failed = probe(&gate, 1, false, || 100, || Err("locking protocol".into()));
        assert!(!failed.ready);
        for _ in 0..20 {
            assert!(!probe(&gate, 1, false, || 1000, || panic!("must not fan out")).ready);
        }
        assert!(!probe(&gate, 1, true, || 1000, || panic!("manual dedup")).ready);
        assert!(probe(&gate, 1, false, || 60_100, || Ok(())).ready);
        assert!(
            probe(
                &gate,
                1,
                false,
                || 60_101,
                || panic!("share successful probe")
            )
            .ready
        );
        assert!(
            !probe(
                &gate,
                60_102,
                false,
                || 60_103,
                || panic!("new failure respects cooldown")
            )
            .ready
        );
        let busy = gate.lock().unwrap();
        assert!(!probe(&gate, 1, true, || 60_200, || panic!("in-flight duplicate")).ready);
        drop(busy);
    }
    #[test]
    fn gates_are_isolated_and_real_probe_preserves_body_and_durability() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        storage::initialize_vault_at(a.path()).unwrap();
        storage::initialize_vault_at(b.path()).unwrap();
        let state = SyncRecoveryState::default();
        assert!(!Arc::ptr_eq(
            &state.gate(a.path()).unwrap(),
            &state.gate(b.path()).unwrap()
        ));
        let connection = storage::open_database(a.path()).unwrap();
        let before: i64 = connection
            .query_row("SELECT COUNT(*) FROM documents", [], |row| row.get(0))
            .unwrap();
        check_database(a.path()).unwrap();
        assert_eq!(
            connection
                .query_row("SELECT COUNT(*) FROM documents", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            before
        );
        assert_eq!(
            connection
                .query_row("PRAGMA synchronous", [], |row| row.get::<_, i64>(0))
                .unwrap(),
            2
        );
        assert_eq!(
            connection
                .query_row("PRAGMA journal_mode", [], |row| row.get::<_, String>(0))
                .unwrap(),
            "wal"
        );
    }
}
