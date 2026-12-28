use super::*;
fn row(request: &str, kind: &str, at: u64) -> Record {
    Record {
        at_ms: at,
        context: Context {
            request_id: request.into(),
            span_id: request.into(),
            library_key: "library".into(),
            window_key: "window".into(),
            operation: "save_document_checked".into(),
            role: "blocking_worker".into(),
            ..Default::default()
        },
        thread_key: "ThreadId(2)".into(),
        stage: "library.schema_probe".into(),
        phase: "execute".into(),
        elapsed_ms: if kind == "context" { 10 } else { 10060 },
        error: (kind == "failure").then(|| "sqlite_protocol".into()),
        sqlite_primary: Some(15),
        sqlite_extended: Some(15),
        kind: kind.into(),
        facts: None,
    }
}
fn journal(root: &Path) -> Journal {
    Journal::new(root.into(), Metadata::new("test.thoughtrail".into()))
}
/// A finished request of `operation` that took `elapsed` milliseconds.
fn finished(request: &str, kind: &str, at: u64, elapsed: u64) -> Record {
    let mut r = row(request, kind, at);
    r.stage = r.context.operation.clone();
    r.phase = "complete".into();
    r.elapsed_ms = elapsed;
    r.error = None;
    r.sqlite_primary = None;
    r.sqlite_extended = None;
    r
}
fn report(j: &Journal, input: ReportInput) -> Value {
    j.report(&input, json!({"appVersion":"test"})).unwrap()
}
#[test]
fn problems_are_graded_by_kind_and_duration() {
    assert_eq!(grade("failure", 0), "problem");
    assert_eq!(grade("crash", 0), "problem");
    assert_eq!(grade("responsiveness", STALL_PROBLEM_MS - 1), "light");
    assert_eq!(grade("responsiveness", STALL_PROBLEM_MS), "problem");
    assert_eq!(grade("slow", REQUEST_PROBLEM_MS - 1), "light");
    assert_eq!(grade("slow", REQUEST_PROBLEM_MS), "problem");
    assert_eq!(grade("marker", 0), "marker");
}
#[test]
fn light_records_only_count_unless_detailed_recording_is_on() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.ingest(vec![finished("light", "slow", t, 600)], 0);
    assert!(j.events.is_empty());
    assert_eq!(j.distribution_summary(t)["requests"][2], 1);
    assert_eq!(j.set_detailed(true).unwrap().is_some(), true);
    j.ingest(vec![finished("kept", "slow", t + 1, 700)], 0);
    assert_eq!(j.events.len(), 1);
    assert_eq!(j.events[0].grade(), "light");
    assert!(j.incidents(false).is_empty());
    assert_eq!(j.incidents(true).len(), 1);
    // The mode survives a restart and turns off on request.
    assert!(journal(root.path()).detailed_until().is_some());
    assert_eq!(j.set_detailed(false).unwrap(), None);
    assert!(journal(root.path()).detailed_until().is_none());
}
#[test]
fn light_events_give_way_before_problems_when_a_budget_fills() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let slow = (0..112)
        .map(|i| {
            let mut value = row(&format!("slow-{i}"), "slow", t + i);
            value.context.window_key = format!("window-{i}");
            value
        })
        .collect();
    j.ingest(slow, 0);
    j.set_detailed(true).unwrap();
    let mut light = finished("light", "slow", t + 200, 600);
    light.context.window_key = "light-window".into();
    j.ingest(vec![light], 0);
    assert_eq!(j.events.len(), 112);
    assert!(j.events.iter().all(|e| e.grade() == "problem"));
    assert_eq!(j.events[0].latest.request_id, "slow-0");
}
#[test]
fn distribution_counts_one_stall_once_and_leaves_out_routine_checks() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut first = row("stall-a", "responsiveness", t);
    first.elapsed_ms = 1500;
    first.context.window_key = "one".into();
    let mut second = row("stall-b", "responsiveness", t + 100);
    second.elapsed_ms = 1600;
    second.context.window_key = "two".into();
    let mut routine_check = finished("probe", "context", t + 200, 5);
    routine_check.context.operation = "probe_vault_sync".into();
    routine_check.stage = "probe_vault_sync".into();
    j.ingest(vec![first, second, routine_check], 0);
    let summary = j.distribution_summary(t + 300);
    assert_eq!(summary["stalls"], json!([0, 1, 0, 0]));
    assert_eq!(summary["requests"], json!([0, 0, 0, 0, 0]));
    // Both windows' reports of it are still problems of their own.
    assert_eq!(j.events.len(), 2);
    assert_eq!(j.incidents(false).len(), 1);
}
#[test]
fn neighbouring_problems_form_one_incident_across_windows_and_kinds() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut slow = row("slow", "slow", t + 5000);
    slow.context.window_key = "another-window".into();
    slow.context.operation = "list_documents".into();
    j.ingest(
        vec![
            row("fail", "failure", t),
            slow,
            row("later", "failure", t + 60_000),
        ],
        0,
    );
    let incidents = j.incidents(false);
    assert_eq!(incidents.len(), 2);
    let earlier = incidents.iter().find(|i| i.first_ms == t).unwrap();
    assert_eq!(earlier.events.len(), 2);
    let summary = earlier.summary();
    assert_eq!(summary["failures"], 1);
    assert_eq!(summary["slowRequests"], 1);
    assert_eq!(summary["windows"], 2);
    // Repeats less than ten seconds apart merge; further apart they stay separate.
    assert_eq!(j.events.iter().filter(|e| e.kind == "failure").count(), 2);
}
#[test]
fn report_names_every_identifier_by_number_and_leaves_out_paths_and_text() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut before = row("first", "context", t - 1000);
    before.context.library_key = "LIBRARYKEY000001".into();
    before.context.window_key = "WINDOWKEY0000001".into();
    let mut failure = row("first", "failure", t);
    failure.context.library_key = "LIBRARYKEY000001".into();
    failure.context.window_key = "WINDOWKEY0000001".into();
    failure.context.document_key = Some("DOCUMENTKEY00001".into());
    failure.facts = Some(json!({
        "files": [{"file":"index.db","bytes":12,"ioKind":"write","path":"C:/Users/someone/library"}],
        "body": "must-not-export",
        "reason": "lock_timeout",
        "managedActiveSample": [{"operation":"save","role":"writer","connectionId":"CONNECTIONKEY001","path":"C:/secret"}]
    }));
    j.ingest(vec![before, failure], 0);
    let data = report(&j, ReportInput::default());
    let text = data.to_string();
    for hidden in [
        "LIBRARYKEY000001",
        "WINDOWKEY0000001",
        "DOCUMENTKEY00001",
        "CONNECTIONKEY001",
        "C:/Users",
        "C:/secret",
        "must-not-export",
        "processId",
        "executableKey",
        "ThreadId",
        &j.metadata.session_id,
        &root.path().to_string_lossy().replace('\\', "/"),
    ] {
        assert!(!text.contains(hidden), "{hidden} leaked");
    }
    assert!(!text.contains(&root.path().to_string_lossy().to_string()));
    assert_eq!(data["format"], "thoughtrail-diagnostic-report");
    assert_eq!(data["environment"]["appVersion"], "test");
    let incident = &data["incidents"][0];
    assert_eq!(incident["number"], 1);
    assert_eq!(incident["session"], "session-1");
    let records = incident["records"].as_array().unwrap();
    assert!(records
        .iter()
        .all(|r| r["library"] == "library-1" && r["window"] == "window-1"));
    let facts = records.iter().find(|r| r["kind"] == "failure").unwrap()["facts"].clone();
    assert_eq!(facts["reason"], "lock_timeout");
    assert_eq!(
        facts["files"][0],
        json!({"file":"index.db","bytes":12,"ioKind":"write"})
    );
    assert_eq!(
        facts["managedActiveSample"][0]["connection"],
        "connection-1"
    );
    assert_eq!(incident["events"][0]["document"], "document-1");
}
#[test]
fn report_keeps_thirty_seconds_around_an_incident_and_no_routine_checks() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut routine_check = row("check", "context", t - 500);
    routine_check.context.operation = "organization.watch".into();
    j.ingest(
        vec![
            row("far", "context", t - 29_000),
            routine_check,
            row("near", "context", t - 1000),
            row("fail", "failure", t),
        ],
        0,
    );
    j.ingest(
        vec![
            row("after", "context", t + 20_000),
            row("beyond", "context", t + 61_000),
        ],
        0,
    );
    let data = report(&j, ReportInput::default());
    let records = data["incidents"][0]["records"].as_array().unwrap();
    assert!(records.iter().all(|r| {
        let offset = r["offsetMs"].as_i64().unwrap();
        (-30_000..=30_000).contains(&offset)
    }));
    assert!(records.iter().any(|r| r["offsetMs"] == -1000));
    assert!(records.iter().any(|r| r["offsetMs"] == 20_000));
    assert!(!records
        .iter()
        .any(|r| r["operation"] == "organization.watch"));
    assert_eq!(data["incidents"][0]["contextMs"], REPORT_CONTEXT_MS);
}
#[test]
fn report_selects_by_incident_or_time_range_in_time_order() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.ingest(
        vec![row("one", "failure", t), row("two", "failure", t + 60_000)],
        0,
    );
    let latest = j.incidents(false)[0].id().to_string();
    let chosen = report(
        &j,
        ReportInput {
            incident_ids: vec![latest],
            ..Default::default()
        },
    );
    assert_eq!(chosen["selection"]["mode"], "incidents");
    assert_eq!(chosen["incidents"].as_array().unwrap().len(), 1);
    assert_eq!(chosen["incidents"][0]["firstMs"], t + 60_000);
    let all = report(
        &j,
        ReportInput {
            from_ms: Some(t - 1),
            to_ms: Some(t + 60_001),
            ..Default::default()
        },
    );
    assert_eq!(all["selection"]["mode"], "range");
    assert_eq!(all["incidents"][0]["firstMs"], t);
    assert_eq!(all["incidents"][1]["number"], 2);
    let input = ReportInput {
        incident_ids: vec![id()],
        ..Default::default()
    };
    assert!(j.report(&input, Value::Null).is_err());
    let input = ReportInput {
        from_ms: Some(t + 100_000),
        ..Default::default()
    };
    assert!(j.report(&input, Value::Null).is_err());
}
#[test]
fn marker_keeps_light_records_around_it_and_a_one_line_note() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut check = finished("check", "context", t - 3000, 4);
    check.context.operation = "probe_vault_sync".into();
    check.stage = "probe_vault_sync".into();
    j.ingest(
        vec![
            finished("old", "slow", t - MARKER_WINDOW_MS - 1, 900),
            check,
            finished("before", "slow", t - 2000, 900),
            finished("quick", "context", t - 1000, 30),
        ],
        0,
    );
    assert!(j.events.is_empty());
    let marker = j.mark(t, "window".into(), "library".into(), 3);
    j.ingest(vec![finished("after", "slow", t + 1000, 800)], 0);
    j.ingest(
        vec![finished("late", "slow", t + MARKER_WINDOW_MS + 1, 800)],
        0,
    );
    let event = j.events.iter().find(|e| e.id == marker).unwrap();
    let requests: Vec<&str> = event
        .light
        .iter()
        .map(|r| r.context.request_id.as_str())
        .collect();
    assert_eq!(requests, ["before", "quick", "after"]);
    assert_eq!(event.open_windows, 3);
    j.annotate(&marker, "  打开大库时\n卡住了  ").unwrap();
    assert!(j.annotate(&id(), "x").is_err());
    let summary = &j.index()["incidents"][0];
    assert_eq!(summary["grade"], "marker");
    assert_eq!(summary["notes"], json!(["打开大库时 卡住了"]));
    let data = report(&j, ReportInput::default());
    let incident = &data["incidents"][0];
    assert_eq!(incident["notes"], json!(["打开大库时 卡住了"]));
    assert_eq!(incident["contextMs"], MARKER_WINDOW_MS);
    assert_eq!(incident["records"].as_array().unwrap().len(), 4);
    // The note and the light records are on disk.
    let restarted = journal(root.path());
    let saved = restarted.events.iter().find(|e| e.id == marker).unwrap();
    assert_eq!(saved.note.as_deref(), Some("打开大库时 卡住了"));
    assert_eq!(saved.light.len(), 3);
}
#[test]
fn merged_markers_keep_every_note_in_time_order() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let first = j.mark(t, "window-a".into(), "library".into(), 2);
    let second = j.mark(t + 4000, "window-b".into(), "library".into(), 2);
    j.annotate(&second, "另一扇窗口也卡了").unwrap();
    j.annotate(&first, "切换库时卡住").unwrap();
    let summary = &j.index()["incidents"][0];
    assert_eq!(summary["markers"], 2);
    assert_eq!(summary["windows"], 2);
    let notes = json!(["切换库时卡住", "另一扇窗口也卡了"]);
    assert_eq!(summary["notes"], notes);
    let data = report(&j, ReportInput::default());
    assert_eq!(data["incidents"].as_array().unwrap().len(), 1);
    assert_eq!(data["incidents"][0]["notes"], notes);
}
#[test]
fn marker_light_records_stay_bounded() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let marker = j.mark(t, String::new(), String::new(), 1);
    let rows = (0..300)
        .map(|i| finished(&format!("r{i}"), "slow", t + 1 + i, 100 + i))
        .collect();
    j.ingest(rows, 0);
    let event = j.events.iter().find(|e| e.id == marker).unwrap();
    assert_eq!(event.light.len(), MARKER_LIGHT_LIMIT);
    assert_eq!(event.light_omitted, 100);
    // The shortest go first.
    assert!(event.light.iter().all(|r| r.elapsed_ms >= 200));
}
#[test]
fn crash_lines_become_events_once_and_are_cleared_after_saving() {
    let root = tempfile::tempdir().unwrap();
    let earlier = Metadata::new("test.thoughtrail".into());
    let crash = |location: &str| {
        crate::diagnostics::crash::entry(earlier.clone(), Context::default(), location.into())
    };
    let (first, second) = (crash("storage/a.rs:1"), crash("storage/b.rs:2"));
    let lines = format!(
        "{}\n{}\n{{\"partial\":",
        serde_json::to_string(&first).unwrap(),
        serde_json::to_string(&second).unwrap()
    );
    fs::write(root.path().join(CRASH_FILE), lines).unwrap();
    let mut j = journal(root.path());
    assert_eq!(j.events.iter().filter(|e| e.kind == "crash").count(), 2);
    assert!(j
        .events
        .iter()
        .all(|e| e.metadata.session_id == earlier.session_id));
    j.flush(now()).unwrap();
    assert!(!root.path().join(CRASH_FILE).exists());
    let next = journal(root.path());
    assert_eq!(next.events.iter().filter(|e| e.kind == "crash").count(), 2);
    assert_eq!(next.incidents(false)[0].summary()["crashes"], 2);
}
#[test]
fn a_crash_recorded_live_is_not_recovered_again() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let current = j.metadata.clone();
    let entries: Vec<_> = (0..3)
        .map(|i| {
            crate::diagnostics::crash::entry(
                current.clone(),
                Context::default(),
                format!("x.rs:{i}"),
            )
        })
        .collect();
    let lines: String = entries
        .iter()
        .map(|e| serde_json::to_string(e).unwrap() + "\n")
        .collect();
    fs::write(root.path().join(CRASH_FILE), lines).unwrap();
    // Three quick panics in one place merge into one event; none of them comes back.
    j.ingest(entries.into_iter().map(|e| e.record).collect(), 0);
    assert_eq!(j.events.len(), 1);
    assert_eq!(j.events[0].count, 3);
    assert!(!root.path().join(CRASH_FILE).exists());
    assert_eq!(journal(root.path()).events.len(), 1);
}
#[test]
fn fast_operations_are_stats_and_context_not_event_files() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    j.ingest(
        (0..2000)
            .map(|i| row(&i.to_string(), "context", now()))
            .collect(),
        0,
    );
    assert!(j.events.is_empty());
    assert_eq!(j.recent.len(), RECENT);
    assert_eq!(j.stats.values().map(|v| v.0).sum::<u64>(), 2000);
    assert!(j.health.context_overwritten > 0);
}
#[test]
fn request_correlation_context_and_repeated_samples_are_retained() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.ingest(
        vec![
            row("a", "context", t),
            row("a", "failure", t + 1),
            row("a", "context", t + 2),
        ],
        0,
    );
    assert_eq!(j.events.len(), 1);
    assert_eq!(j.events[0].count, 1);
    assert!(j.events[0].first.records.len() >= 3);
    for i in 0..12 {
        j.ingest(vec![row(&format!("repeat{i}"), "failure", t + 10 + i)], 0);
    }
    assert_eq!(j.events.len(), 1);
    assert_eq!(j.events[0].count, 13);
    assert_eq!(j.events[0].first.request_id, "a");
    assert_eq!(j.events[0].latest.request_id, "repeat11");
    assert!(j.events[0].omitted_samples > 0);
    let mut other = row("other", "failure", t + 30);
    other.context.library_key = "another".into();
    j.ingest(vec![other], 0);
    assert_eq!(j.events.len(), 2);
}
#[test]
fn overlapping_context_buffers_do_not_duplicate_equal_timestamp_stages() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut begin = row("a", "context", t);
    begin.phase = "begin".into();
    let execute = row("a", "context", t);
    j.ingest(vec![begin, execute, row("a", "failure", t + 1)], 0);
    assert_eq!(j.events[0].first.records.len(), 3);
}
#[test]
fn restart_recovers_events_but_does_not_merge_sessions() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    j.ingest(vec![row("a", "failure", now())], 0);
    let mut next = journal(root.path());
    assert_eq!(next.events.len(), 1);
    next.ingest(vec![row("b", "failure", now())], 0);
    assert_eq!(next.events.len(), 2);
    assert_ne!(
        next.events[0].metadata.session_id,
        next.events[1].metadata.session_id
    );
}
#[test]
fn retention_capacity_and_loss_are_observable() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    j.ingest(vec![row("a", "failure", now() - DAYS - 1)], 4);
    assert!(j.events.is_empty());
    assert_eq!(j.health.evicted_events, 1);
    assert_eq!(j.health.dropped, 4);
    j.limit = 10;
    j.ingest(vec![row("b", "failure", now())], 0);
    assert!(j.events.is_empty());
    assert!(j.health.evicted_bytes > 0);
}
#[test]
fn write_failure_does_not_panic_or_hide_health() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut j = journal(file.path());
    j.ingest(vec![row("a", "failure", now())], 0);
    assert_eq!(j.health.write_failures, 1);
    assert_eq!(j.events.len(), 1);
}
#[test]
fn partial_file_is_marked_and_valid_events_still_read() {
    let root = tempfile::tempdir().unwrap();
    fs::write(
        root.path().join(format!("event-{}.json", id())),
        "{\"partial\"",
    )
    .unwrap();
    let mut j = journal(root.path());
    assert_eq!(j.health.incomplete_files, 1);
    j.ingest(vec![row("a", "failure", now())], 0);
    assert!(j.read_event("../../secret").is_err());
    assert!(j.read_event(&j.events[0].id).is_ok());
}
#[test]
fn error_text_and_paths_are_classified_not_persisted() {
    assert_eq!(
        super::super::error_code("F:\\private\\note locking protocol secret"),
        "sqlite_protocol"
    );
    assert_eq!(
        super::super::error_code("正文 token=secret"),
        "operation_failed"
    );
    let text = super::super::opaque("F:\\private");
    assert!(!text.contains("private"));
}

#[test]
fn changes_time_boundaries_and_failed_completion_keep_distinct_evidence() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut slow = row("a", "slow", t);
    slow.stage = "save.begin_immediate".into();
    j.ingest(vec![slow], 0);
    j.ingest(vec![row("a", "failure", t + 1)], 0);
    assert_eq!(j.events.len(), 1);
    assert_eq!(j.events[0].kind, "failure");
    let mut changed = row("b", "failure", t + 10);
    changed.sqlite_extended = Some(5);
    j.ingest(vec![changed], 0);
    assert_eq!(j.events[0].count, 2);
    assert_eq!(j.events[0].changes.len(), 1);
    j.ingest(vec![row("c", "failure", t + 70000)], 0);
    assert_eq!(j.events.len(), 2);
}
#[test]
fn failing_disk_does_not_remove_memory_limits_and_write_failure_is_visible() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut j = journal(file.path());
    j.limit = 20000;
    let rows = (0..80)
        .map(|n| {
            let mut r = row(&n.to_string(), "failure", now());
            r.context.window_key = n.to_string();
            r
        })
        .collect();
    j.ingest(rows, 3);
    assert!(j.events.iter().map(|e| e.byte_size as u64).sum::<u64>() <= j.limit);
    assert!(j.health.evicted_events > 0);
    assert!(j.health.write_failures > 0);
}
#[test]
fn active_request_start_survives_fast_sibling_context_churn() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut begin = row("long", "context", t);
    begin.phase = "received".into();
    j.ingest(vec![begin], 0);
    j.ingest(
        (0..800)
            .map(|n| row(&n.to_string(), "context", t + 1))
            .collect(),
        0,
    );
    j.ingest(vec![row("long", "failure", t + 10000)], 0);
    assert!(j.events[0]
        .first
        .records
        .iter()
        .any(|r| r.context.request_id == "long" && r.phase == "received"));
}

#[test]
fn slow_storm_cannot_evict_failure_or_measured_response_evidence() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.ingest(
        vec![
            row("failure", "failure", t),
            row("response", "responsiveness", t + 1),
        ],
        0,
    );
    let failure_id = j
        .events
        .iter()
        .find(|e| e.kind == "failure")
        .unwrap()
        .id
        .clone();
    let response_id = j
        .events
        .iter()
        .find(|e| e.kind == "responsiveness")
        .unwrap()
        .id
        .clone();
    let slow = (0..600)
        .map(|i| {
            let mut value = row(&format!("slow-{i}"), "slow", t + 2 + i);
            value.context.window_key = format!("window-{i}");
            value
        })
        .collect();
    j.ingest(slow, 0);
    assert_eq!(j.events.iter().filter(|e| e.kind == "slow").count(), 112);
    assert!(j.read_event(&failure_id).is_ok());
    assert!(j.read_event(&response_id).is_ok());
    assert_eq!(j.health.evicted_by_kind["slow"], 488);
    let next = journal(root.path());
    assert!(next.read_event(&failure_id).is_ok());
    assert!(next.read_event(&response_id).is_ok());
    assert_eq!(next.events.len(), 114);
    assert!(next.events.iter().map(|e| e.byte_size as u64).sum::<u64>() <= MAX_BYTES);
}

#[test]
fn quota_eviction_keeps_recent_failure_samples_and_records_the_kind() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let rows = (0..300)
        .map(|i| {
            let mut value = row(&format!("failure-{i}"), "failure", t + i);
            value.context.window_key = format!("window-{i}");
            value
        })
        .collect();
    j.ingest(rows, 0);
    assert_eq!(j.events.len(), 256);
    assert_eq!(j.events.back().unwrap().latest.request_id, "failure-299");
    assert_eq!(j.health.evicted_by_kind["failure"], 44);
    assert_eq!(
        j.index()["retention"]["kindBudgets"]
            .as_array()
            .unwrap()
            .len(),
        5
    );
}

#[test]
fn full_sample_keeps_late_sqlite_error_commit_and_receipt_with_loss_ranges() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut start = row("full", "slow", t);
    start.sqlite_primary = None;
    start.sqlite_extended = None;
    j.ingest(vec![start], 0);
    let rows = (1..180)
        .map(|i| {
            let mut r = row("full", "context", t + i);
            r.sqlite_primary = None;
            r.sqlite_extended = None;
            r.stage = format!("ordinary.{i}");
            r
        })
        .collect();
    j.ingest(rows, 0);
    let mut error = row("full", "failure", t + 181);
    error.sqlite_primary = Some(5);
    error.sqlite_extended = Some(517);
    j.ingest(vec![error], 0);
    let mut complete = row("full", "context", t + 182);
    complete.stage = "save_document_checked".into();
    complete.phase = "complete".into();
    complete.sqlite_primary = None;
    complete.sqlite_extended = None;
    let mut receipt = complete.clone();
    receipt.phase = "ipc_total".into();
    receipt.at_ms += 1;
    j.ingest(vec![complete, receipt], 0);
    let detail = j.read_event(&j.events[0].id).unwrap();
    for name in ["first", "latest"] {
        let records = detail[name]["records"].as_array().unwrap();
        assert!(records.len() <= 64);
        assert!(records.iter().any(|r| r["sqliteExtended"] == 517));
        assert!(records.iter().any(|r| r["phase"] == "complete"));
        assert!(records.iter().any(|r| r["phase"] == "ipc_total"));
        assert!(
            detail[name]["omissions"]["ordinary"]["count"]
                .as_u64()
                .unwrap()
                > 0
        );
        assert!(
            detail[name]["omissions"]["ordinary"]["toMs"]
                .as_u64()
                .unwrap()
                > t
        );
    }
}
#[test]
fn cross_window_before_and_recovery_context_is_bounded_and_document_failures_do_not_merge() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut peer = row("peer", "context", t);
    peer.context.window_key = "second-window".into();
    peer.stage = "database.connection".into();
    peer.phase = "opened".into();
    peer.sqlite_primary = None;
    peer.sqlite_extended = None;
    let mut fail = row("failure", "failure", t + 1);
    fail.context.document_key = Some("doc-a".into());
    j.ingest(vec![peer, fail], 0);
    let first = j.events[0].id.clone();
    let mut recovered = row("recovered", "context", t + 2);
    recovered.context.window_key = "second-window".into();
    recovered.context.document_key = Some("doc-a".into());
    recovered.stage = "save.result".into();
    recovered.phase = "committed".into();
    recovered.sqlite_primary = None;
    recovered.sqlite_extended = None;
    recovered.facts = Some(json!({"updatedAt":1234}));
    let mut other = recovered.clone();
    other.context.library_key = "another-library".into();
    other.context.request_id = "other-library".into();
    let mut expired = recovered.clone();
    expired.at_ms = t + 61002;
    expired.context.request_id = "after-horizon".into();
    j.ingest(vec![recovered, other, expired], 0);
    let event = j.read_event(&first).unwrap();
    let records = event["first"]["records"].as_array().unwrap();
    assert!(records.iter().any(|r| r["requestId"] == "peer"));
    assert!(records
        .iter()
        .any(|r| r["requestId"] == "recovered" && r["facts"]["updatedAt"] == 1234));
    assert!(!records
        .iter()
        .any(|r| r["requestId"] == "other-library" || r["requestId"] == "after-horizon"));
    let mut second = row("another-doc", "failure", t + 3);
    second.context.document_key = Some("doc-b".into());
    j.ingest(vec![second], 0);
    assert_eq!(j.events.len(), 2);
    assert_eq!(j.events[0].count, 1);
}
#[test]
fn byte_trimming_prefers_ordinary_context_to_decisive_results() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.ingest(vec![row("large", "failure", t)], 0);
    let rows = (0..60)
        .map(|i| {
            let mut r = row("large", "context", t + i + 1);
            r.sqlite_primary = None;
            r.sqlite_extended = None;
            r.facts = Some(json!({"testPadding":"x".repeat(5000)}));
            r
        })
        .collect();
    j.ingest(rows, 0);
    let mut end = row("large", "context", t + 62);
    end.sqlite_primary = None;
    end.sqlite_extended = None;
    end.phase = "complete".into();
    end.stage = "save_document_checked".into();
    j.ingest(vec![end], 0);
    let detail = j.read_event(&j.events[0].id).unwrap();
    assert!(serde_json::to_vec(&detail).unwrap().len() <= MAX_EVENT);
    for name in ["first", "latest"] {
        let records = detail[name]["records"].as_array().unwrap();
        assert!(records.iter().any(|r| r["sqlitePrimary"] == 15));
        assert!(records.iter().any(|r| r["phase"] == "complete"));
    }
}

#[test]
fn recovery_context_storm_cannot_displace_original_failure_and_completion() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    let mut failed = row("original", "failure", t);
    failed.phase = "complete".into();
    failed.stage = "save_document_checked".into();
    j.ingest(vec![failed], 0);
    j.ingest(
        (0..150)
            .map(|n| {
                let mut r = row(&format!("peer{n}"), "context", t + n + 1);
                r.sqlite_primary = None;
                r.sqlite_extended = None;
                r.phase = "committed".into();
                r.stage = "save.result".into();
                r
            })
            .collect(),
        0,
    );
    let detail = j.read_event(&j.events[0].id).unwrap();
    for name in ["first", "latest"] {
        let records = detail[name]["records"].as_array().unwrap();
        assert!(records
            .iter()
            .any(|r| r["requestId"] == "original" && r["sqlitePrimary"] == 15));
        assert!(records.iter().any(|r| r["requestId"] == "peer149"));
    }
}
#[test]
fn reports_take_light_incidents_when_chosen_or_listed() {
    let root = tempfile::tempdir().unwrap();
    let mut j = journal(root.path());
    let t = now();
    j.set_detailed(true).unwrap();
    j.ingest(vec![finished("light", "slow", t, 700)], 0);
    let light = j.incidents(true)[0].id().to_string();
    let range = ReportInput {
        from_ms: Some(t - 1),
        to_ms: Some(t + 1),
        ..Default::default()
    };
    assert!(j.report(&range, Value::Null).is_err());
    let listed = report(
        &j,
        ReportInput {
            include_light: true,
            ..range
        },
    );
    assert_eq!(listed["incidents"][0]["grade"], "light");
    let chosen = report(
        &j,
        ReportInput {
            incident_ids: vec![light],
            ..Default::default()
        },
    );
    assert_eq!(chosen["incidents"].as_array().unwrap().len(), 1);
}
