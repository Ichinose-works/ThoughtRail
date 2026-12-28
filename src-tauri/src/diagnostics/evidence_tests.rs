use super::*;
use serde_json::json;
use std::panic::Location;

#[test]
#[ignore = "M21 bounded real SQLite / synthetic window-context evidence; run alone explicitly"]
fn m21_evidence_chain() {
    let root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("target/m21-evidence")
        .join(id());
    std::fs::create_dir_all(&root).unwrap();
    let vault = root.join("独立验收.idea-vault");
    let journal = Arc::new(Mutex::new(Journal::new(
        root.join("diagnostics"),
        Metadata::new("com.thoughtrail.diagnostics.validation".into()),
    )));
    let (sender, receiver) = mpsc::sync_channel(2048);
    assert!(LOGGER
        .set(Logger {
            sender,
            journal: journal.clone(),
            dropped: Arc::new(AtomicU64::new(0))
        })
        .is_ok());
    let drain = || {
        journal
            .lock()
            .unwrap()
            .ingest(receiver.try_iter().collect(), 0);
    };
    crate::storage::ensure_vault_ready_at(&vault).unwrap();
    let doc = crate::storage::create_document_at(&vault, "M21-private-original-body").unwrap();
    let doc = serde_json::to_value(doc).unwrap();
    let document_id = doc["id"].as_str().unwrap();
    drain();
    let ctx = |window: &str, operation: &str| {
        let request = id();
        Context {
            span_id: request.clone(),
            request_id: request,
            library_key: opaque(&vault.to_string_lossy()),
            window_key: opaque(window),
            document_key: Some(opaque(document_id)),
            operation: operation.into(),
            role: "validation_worker".into(),
            ..Default::default()
        }
    };
    let lock_ctx = ctx("window-b", "validation.hold_transaction");
    let mut lock = {
        let _scope = Scope::enter(lock_ctx.clone());
        open_tracked(&vault, Location::caller(), || {
            rusqlite::Connection::open(vault.join("vault.sqlite3")).map_err(|e| e.to_string())
        })
        .unwrap()
    };
    let transaction = lock
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .unwrap();
    drain();
    let input = serde_json::from_value(
        json!({"id":document_id,"body":"M21-private-saved-body","expectedBody":"M21-private-original-body","force":false}),
    )
    .unwrap();
    let failed_ctx = ctx("window-a", "save_document_checked");
    {
        let _scope = Scope::enter(failed_ctx.clone());
        record(
            "save_document_checked",
            "received",
            Duration::ZERO,
            None,
            None,
            "context",
        );
        // Force a full ordinary sample before actual SQLite reports the controlled writer conflict.
        record(
            "validation.fill",
            "execute",
            Duration::from_millis(55),
            None,
            None,
            "slow",
        );
        for _ in 0..90 {
            record(
                "validation.ordinary",
                "execute",
                Duration::ZERO,
                None,
                None,
                "context",
            );
        }
        let start = Instant::now();
        let result = crate::storage::save_document_checked_at(&vault, &input);
        assert!(result.is_err());
        outcome(
            "save_document_checked",
            "complete",
            start.elapsed(),
            result.as_ref().err().map(String::as_str),
        );
    }
    drain();
    drop(transaction);
    drop(lock);
    drain();
    {
        let _scope = Scope::enter(ctx("window-a", "save_document_checked"));
        record(
            "save_document_checked",
            "received",
            Duration::ZERO,
            None,
            None,
            "context",
        );
        let receipt = crate::storage::save_document_checked_at(&vault, &input).unwrap();
        assert_eq!(serde_json::to_value(&receipt).unwrap()["id"], document_id);
        outcome("save_document_checked", "complete", Duration::ZERO, None);
    }
    drain();
    {
        let _scope = Scope::enter(ctx("window-b", "get_active_document"));
        let connection = open_tracked(&vault, Location::caller(), || {
            rusqlite::Connection::open(vault.join("vault.sqlite3")).map_err(|e| e.to_string())
        })
        .unwrap();
        let (body, at): (String, i64) = sql("document.read", || {
            connection.query_row(
                "SELECT body,updated_at FROM documents WHERE id=?1",
                [document_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
        })
        .unwrap();
        assert_eq!(body, "M21-private-saved-body");
        document_result("document.read", "read_result", at);
        outcome("get_active_document", "complete", Duration::ZERO, None);
    }
    drain();
    let detail = journal.lock().unwrap().index();
    assert!(detail["events"]
        .as_array()
        .unwrap()
        .iter()
        .any(|e| e["kind"] == "failure"));
    // Read from disk while the journal is actively publishing complete atomic files.
    let logs = root.join("diagnostics");
    let done = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let reader_done = done.clone();
    let barrier = Arc::new(std::sync::Barrier::new(2));
    let reader_barrier = barrier.clone();
    let reader = std::thread::spawn(move || {
        reader_barrier.wait();
        let mut count = 0;
        while !reader_done.load(Ordering::Relaxed) {
            let bytes = std::fs::read(logs.join("index.json")).unwrap();
            let index: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            for e in index["events"].as_array().unwrap() {
                if let Ok(bytes) = std::fs::read(logs.join(e["file"].as_str().unwrap())) {
                    serde_json::from_slice::<serde_json::Value>(&bytes).unwrap();
                }
            }
            count += 1;
            std::thread::yield_now();
        }
        count
    });
    barrier.wait();
    for _ in 0..10 {
        record(
            "validation.read_concurrency",
            "execute",
            Duration::from_millis(55),
            None,
            None,
            "slow",
        );
        drain();
    }
    done.store(true, Ordering::Relaxed);
    let safe_reads = reader.join().unwrap();
    assert!(safe_reads > 0);
    let contents = std::fs::read_dir(root.join("diagnostics"))
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|x| x == "json"))
        .map(|e| std::fs::read_to_string(e.path()).unwrap())
        .collect::<String>();
    assert!(
        !contents.contains("M21-private-saved-body")
            && !contents.contains("M21-private-original-body")
            && !contents.contains(document_id)
    );
    println!(
        "M21 evidence directory: {}; concurrent index reads: {}",
        root.display(),
        safe_reads
    );
}
