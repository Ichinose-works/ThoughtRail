use super::{id, now, opaque, Context};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, HashSet, VecDeque},
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
mod report;
pub(super) use report::ReportInput;
const DAYS: u64 = 30 * 24 * 3600 * 1000;
const MIB: u64 = 1024 * 1024;
const MAX_BYTES: u64 = 32 * MIB;
const MAX_EVENT: usize = 192 * 1024;
const MAX_EVENTS: usize = 512;
const RECENT: usize = 512;
// Independent budgets: normal slow requests cannot evict failures or measured UI gaps.
const BUDGETS: [(&str, usize, u64); 5] = [
    ("failure", 256, 15 * MIB),
    ("responsiveness", 128, 8 * MIB),
    ("slow", 112, 6 * MIB),
    ("unsampled", 16, MIB),
    ("marker", 32, 2 * MIB),
];
fn retention_kind(kind: &str) -> &str {
    match kind {
        "failure" | "crash" => "failure",
        "responsiveness" | "slow" | "marker" => kind,
        _ => "unsampled",
    }
}
/// Events of one kind, operation and window merge while less than this apart.
const GROUP_MS: u64 = 10_000;
/// A stall in a visible window counts as a problem from this length on.
pub(super) const STALL_PROBLEM_MS: u64 = 1000;
/// A request counts as a problem from this duration on.
pub(super) const REQUEST_PROBLEM_MS: u64 = 2000;
/// Neighbouring problems closer than this form one incident, across windows and kinds.
pub(super) const INCIDENT_GAP_MS: u64 = 10_000;
/// Light records kept around a marker, before and after it.
pub(super) const MARKER_WINDOW_MS: u64 = 120_000;
/// Related records exported around an incident.
pub(super) const REPORT_CONTEXT_MS: u64 = 30_000;
const LIGHT_RING: usize = 2048;
const MARKER_LIGHT_LIMIT: usize = 200;
const NOTE_LIMIT: usize = 300;
const DETAIL_MS: u64 = 24 * 3600 * 1000;
pub(super) const CRASH_FILE: &str = "crash-pending.jsonl";
/// Timed checks that are neither slow nor failed are not evidence for anything.
const ROUTINE: [&str; 4] = [
    "probe_vault_sync",
    "organization.watch",
    "ui.native_loop",
    "ui.heartbeat",
];
fn routine(r: &Record) -> bool {
    r.kind == "context" && ROUTINE.contains(&r.context.operation.as_str())
}
fn crash_id(r: &Record) -> Option<&str> {
    r.facts.as_ref()?.get("crashId")?.as_str()
}
/// Problems are failures, crashes, visible stalls from 1 s and requests from 2 s;
/// everything lighter stays in local statistics unless detailed recording is on.
pub(super) fn grade(kind: &str, peak_ms: u64) -> &'static str {
    match kind {
        "failure" | "crash" => "problem",
        "marker" => "marker",
        "context" => "context",
        "responsiveness" if peak_ms >= STALL_PROBLEM_MS => "problem",
        "slow" if peak_ms >= REQUEST_PROBLEM_MS => "problem",
        _ => "light",
    }
}
fn bucket(value: u64, bounds: &[u64]) -> usize {
    bounds.iter().take_while(|b| value >= **b).count()
}
const STALL_BOUNDS: [u64; 3] = [1000, 3000, 10_000];
const REQUEST_BOUNDS: [u64; 4] = [100, 500, 2000, 5000];
/// One hour of light-and-heavy counts, shown as a distribution instead of a list.
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Hour {
    from_ms: u64,
    stalls: [u64; 4],
    requests: [u64; 5],
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Metadata {
    schema: u8,
    app_version: String,
    #[serde(default)]
    sqlite_version: String,
    #[serde(default)]
    sqlite_patch: String,
    app_identifier: String,
    build: String,
    session_id: String,
    process_id: u32,
    executable_key: String,
    started_at_ms: u64,
}
impl Metadata {
    pub fn new(identifier: String) -> Self {
        Self {
            schema: 2,
            app_version: env!("CARGO_PKG_VERSION").into(),
            sqlite_version: rusqlite::version().into(),
            sqlite_patch: "win-verbatim-drive-unc-3.53.3-backport".into(),
            app_identifier: identifier,
            build: if cfg!(debug_assertions) {
                "development"
            } else {
                "release"
            }
            .into(),
            session_id: id(),
            process_id: std::process::id(),
            executable_key: std::env::current_exe()
                .map(|p| opaque(&p.to_string_lossy()))
                .unwrap_or_default(),
            started_at_ms: now(),
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    pub at_ms: u64,
    #[serde(flatten)]
    pub context: Context,
    pub thread_key: String,
    pub stage: String,
    pub phase: String,
    pub elapsed_ms: u64,
    pub error: Option<String>,
    pub sqlite_primary: Option<i32>,
    pub sqlite_extended: Option<i32>,
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub facts: Option<Value>,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Sample {
    request_id: String,
    signature: String,
    records: Vec<Record>,
    truncated: u64,
    #[serde(default)]
    omissions: BTreeMap<String, Omission>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Omission {
    count: u64,
    from_ms: u64,
    to_ms: u64,
}
// Closed categories bound metadata even when callers produce many distinct stages.
fn record_class(r: &Record) -> &'static str {
    if r.error.is_some() || r.sqlite_primary.is_some() {
        "error_or_sqlite"
    } else if matches!(
        r.phase.as_str(),
        "complete"
            | "ipc_total"
            | "committed"
            | "sync_applied"
            | "sync_preserved_dirty"
            | "sync_conflict"
            | "receipt_revision"
            | "read_result"
    ) {
        "result"
    } else if r.stage.starts_with("database.connection") || r.stage == "database.close" {
        "connection"
    } else if r.stage.starts_with("save.")
        || r.stage.starts_with("database.transaction")
        || r.phase == "received"
    {
        "transition"
    } else {
        "ordinary"
    }
}
fn evidence_priority(r: &Record) -> u8 {
    match record_class(r) {
        "error_or_sqlite" => 6,
        "result" => 7,
        "connection" => 4,
        "transition" => 5,
        _ => 1,
    }
}
impl Sample {
    fn loss(&mut self, r: &Record) {
        self.truncated += 1;
        let m = self.omissions.entry(record_class(r).into()).or_default();
        if m.count == 0 {
            m.from_ms = r.at_ms;
        }
        m.from_ms = m.from_ms.min(r.at_ms);
        m.to_ms = m.to_ms.max(r.at_ms);
        m.count += 1;
    }
    fn eviction(&self) -> Option<(usize, u8)> {
        self.records
            .iter()
            .enumerate()
            .map(|(i, r)| {
                let duplicate = self.records.iter().skip(i + 1).any(|later| {
                    later.stage == r.stage
                        && later.phase == r.phase
                        && later.error == r.error
                        && later.sqlite_extended == r.sqlite_extended
                        && later.context.request_id == r.context.request_id
                        && later.context.connection_id == r.context.connection_id
                });
                let priority = evidence_priority(r) * 4
                    + u8::from(!duplicate)
                    + u8::from(i == 0)
                    + if r.context.request_id == self.request_id && evidence_priority(r) >= 6 {
                        32
                    } else {
                        u8::from(r.context.request_id == self.request_id)
                    };
                (i, priority)
            })
            .min_by_key(|(_, p)| *p)
    }
    fn trim_one(&mut self) {
        if let Some((i, _)) = self.eviction() {
            let r = self.records.remove(i);
            self.loss(&r);
        }
    }
    fn push(&mut self, row: Record) {
        self.records.push(row);
        if self.records.len() > 64 {
            self.trim_one();
        }
    }
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Event {
    #[serde(skip)]
    byte_size: usize,
    id: String,
    metadata: Metadata,
    first_ms: u64,
    last_ms: u64,
    count: u64,
    key: String,
    kind: String,
    operation: String,
    library_key: String,
    window_key: String,
    #[serde(default)]
    document_key: Option<String>,
    first: Sample,
    latest: Sample,
    changes: Vec<Sample>,
    omitted_samples: u64,
    #[serde(default)]
    context_until_ms: u64,
    /// Longest triggering duration; derived from the samples for events written before M36.
    #[serde(default)]
    peak_ms: u64,
    /// Triggering requests that reached the problem threshold.
    #[serde(default)]
    problem_count: u64,
    #[serde(default)]
    open_windows: u32,
    /// The reporter's own sentence on a marker, exported verbatim.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    note: Option<String>,
    /// Light records around a marker.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    light: Vec<Record>,
    #[serde(default)]
    light_omitted: u64,
}
impl Event {
    fn grade(&self) -> &'static str {
        grade(&self.kind, self.peak_ms)
    }
    fn samples(&self) -> impl Iterator<Item = &Sample> {
        [&self.first, &self.latest]
            .into_iter()
            .chain(self.changes.iter())
    }
    /// Events from before M36 carry no peak: take it from their own triggering records.
    fn upgrade(&mut self) {
        if self.peak_ms != 0 || self.kind == "marker" {
            return;
        }
        self.peak_ms = self
            .samples()
            .flat_map(|s| s.records.iter())
            .filter(|r| r.kind == self.kind)
            .map(|r| r.elapsed_ms)
            .max()
            .unwrap_or(0);
        if self.problem_count == 0 && self.grade() == "problem" {
            self.problem_count = self.count;
        }
    }
    fn crash_ids(&self) -> impl Iterator<Item = &str> {
        self.samples()
            .flat_map(|s| s.records.iter())
            .filter_map(crash_id)
    }
    fn summary(&self) -> Value {
        json!({"id":self.id,"file":format!("event-{}.json",self.id),"sessionId":self.metadata.session_id,"appVersion":self.metadata.app_version,"build":self.metadata.build,"firstMs":self.first_ms,"lastMs":self.last_ms,"count":self.count,"kind":self.kind,"grade":self.grade(),"peakMs":self.peak_ms,"problemCount":self.problem_count,"openWindows":self.open_windows,"note":self.note,"operation":self.operation,"libraryKey":self.library_key,"windowKey":self.window_key,"documentKey":self.document_key,"omittedSamples":self.omitted_samples})
    }
    /// Keeps the most telling light records: the shortest go first once the cap is reached.
    fn push_light(&mut self, row: Record) {
        self.light.push(row);
        if self.light.len() > MARKER_LIGHT_LIMIT {
            if let Some((index, _)) = self
                .light
                .iter()
                .enumerate()
                .min_by_key(|(_, r)| (r.elapsed_ms, r.at_ms))
            {
                self.light.remove(index);
                self.light_omitted += 1;
            }
        }
    }
}
/// Neighbouring events of one session joined into one reported problem.
pub(super) struct Incident<'a> {
    events: Vec<&'a Event>,
    first_ms: u64,
    last_ms: u64,
}
impl Incident<'_> {
    fn id(&self) -> &str {
        &self.events[0].id
    }
    fn grade(&self) -> &'static str {
        if self.events.iter().any(|e| e.grade() == "problem") {
            "problem"
        } else if self.events.iter().any(|e| e.kind == "marker") {
            "marker"
        } else {
            "light"
        }
    }
    fn has_marker(&self) -> bool {
        self.events.iter().any(|e| e.kind == "marker")
    }
    fn peak(&self, kind: &str) -> Option<u64> {
        self.events
            .iter()
            .filter(|e| e.kind == kind)
            .map(|e| e.peak_ms)
            .max()
    }
    /// Counts that do not identify anything; shared by the list and the export.
    fn facts(&self) -> Value {
        let light = self.grade() == "light";
        let count = |kind: &str, problem: bool| -> u64 {
            self.events
                .iter()
                .filter(|e| e.kind == kind)
                .map(|e| if problem { e.problem_count } else { e.count })
                .sum()
        };
        let windows = self
            .events
            .iter()
            .filter(|e| !e.window_key.is_empty())
            .map(|e| e.window_key.as_str())
            .collect::<HashSet<_>>()
            .len();
        let mut operations = Vec::new();
        for e in &self.events {
            if e.kind != "marker" && !operations.contains(&e.operation) && operations.len() < 4 {
                operations.push(e.operation.clone());
            }
        }
        // Every note of a merged incident, in the order the moments were marked.
        let mut notes: Vec<(u64, &str)> = self
            .events
            .iter()
            .filter_map(|e| Some((e.first_ms, e.note.as_deref()?)))
            .collect();
        notes.sort_by_key(|(at, _)| *at);
        let notes: Vec<&str> = notes.into_iter().map(|(_, note)| note).collect();
        json!({"grade":self.grade(),"stallMs":self.peak("responsiveness"),"slowestMs":self.peak("slow"),"slowRequests":count("slow", !light),"failures":count("failure", false),"crashes":count("crash", false),"markers":count("marker", false),"windows":windows,"openWindows":self.events.iter().map(|e| e.open_windows).max(),"notes":notes,"operations":operations})
    }
    fn summary(&self) -> Value {
        let first = self.events[0];
        let mut value = self.facts();
        let extra = json!({"id":self.id(),"sessionId":first.metadata.session_id,"appVersion":first.metadata.app_version,"build":first.metadata.build,"firstMs":self.first_ms,"lastMs":self.last_ms,"eventIds":self.events.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(),"libraries":self.events.iter().filter(|e| !e.library_key.is_empty()).map(|e| e.library_key.as_str()).collect::<HashSet<_>>().len()});
        if let (Some(target), Some(source)) = (value.as_object_mut(), extra.as_object()) {
            target.extend(source.clone());
        }
        value
    }
}
#[derive(Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Health {
    dropped: u64,
    write_failures: u64,
    evicted_events: u64,
    evicted_bytes: u64,
    evicted_by_kind: BTreeMap<String, u64>,
    context_overwritten: u64,
    truncated_records: u64,
    incomplete_files: u64,
    memory_evictions: u64,
    statistics_dropped: u64,
}
pub(super) struct Journal {
    pub root: PathBuf,
    metadata: Metadata,
    recent: VecDeque<Record>,
    events: VecDeque<Event>,
    stats: BTreeMap<String, (u64, u64, u64)>,
    periods: VecDeque<Value>,
    health: Health,
    last_stats: u64,
    last_flush: u64,
    dirty: HashSet<String>,
    limit: u64,
    retention: u64,
    request_events: VecDeque<(String, String)>,
    active: VecDeque<(String, VecDeque<Record>)>,
    pending_removals: VecDeque<String>,
    /// Non-context records of the last two minutes, for markers.
    light: VecDeque<Record>,
    distribution: VecDeque<Hour>,
    /// End of one stall period already counted, so windows reporting the same stall count once.
    stall_until: u64,
    detailed_until: u64,
    crash_pending: bool,
    /// Crashes already turned into events: a repeat merged into an event may leave its sample.
    crashes_seen: HashSet<String>,
}
fn read_json(path: &Path, limit: usize) -> io::Result<Value> {
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take((limit + 1) as u64)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("diagnostic file exceeds limit"));
    }
    serde_json::from_slice(&bytes).map_err(io::Error::other)
}
fn atomic_json(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(
        path.parent()
            .ok_or_else(|| io::Error::other("missing directory"))?,
    )?;
    serde_json::to_writer(&mut temp, value).map_err(io::Error::other)?;
    temp.flush()?;
    temp.persist(path).map_err(|e| e.error)?;
    Ok(())
}
fn group_key(metadata: &Metadata, row: &Record) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}",
        metadata.session_id,
        row.context.library_key,
        row.context.window_key,
        row.context.operation,
        row.context.document_key.as_deref().unwrap_or(""),
        row.kind,
        row.error.as_deref().unwrap_or("")
    )
}
fn sample_of(row: &Record, records: Vec<Record>) -> Sample {
    let mut sample = Sample {
        request_id: row.context.request_id.clone(),
        signature: format!(
            "{}|{}|{:?}|{:?}|{}",
            row.stage, row.phase, row.sqlite_primary, row.sqlite_extended, row.context.role
        ),
        records: Vec::new(),
        truncated: 0,
        omissions: BTreeMap::new(),
    };
    for record in records {
        sample.push(record);
    }
    sample
}
fn new_event(
    metadata: Metadata,
    key: String,
    row: &Record,
    sample: Sample,
    open_windows: u32,
) -> Event {
    Event {
        byte_size: 0,
        id: id(),
        metadata,
        first_ms: row.at_ms,
        last_ms: row.at_ms,
        count: 1,
        key,
        kind: row.kind.clone(),
        operation: row.context.operation.clone(),
        library_key: row.context.library_key.clone(),
        window_key: row.context.window_key.clone(),
        document_key: row.context.document_key.clone(),
        first: sample.clone(),
        latest: sample,
        changes: Vec::new(),
        omitted_samples: 0,
        context_until_ms: row.at_ms.saturating_add(60000),
        peak_ms: row.elapsed_ms,
        problem_count: u64::from(grade(&row.kind, row.elapsed_ms) == "problem"),
        open_windows,
        note: None,
        light: Vec::new(),
        light_omitted: 0,
    }
}
/// What a panicking process leaves behind for the next start.
#[derive(Serialize, Deserialize)]
pub(super) struct CrashEntry {
    pub metadata: Metadata,
    pub record: Record,
}
/// Light records worth keeping around a marker: lighter than a problem, or a finished request.
fn light_worthy(r: &Record) -> bool {
    if r.kind == "context" {
        !routine(r)
            && (r.phase == "ipc_total" || r.phase == "complete" && r.stage == r.context.operation)
    } else {
        grade(&r.kind, r.elapsed_ms) == "light"
    }
}
impl Journal {
    #[cfg(test)]
    pub fn new(root: PathBuf, metadata: Metadata) -> Self {
        let mut this = Self::empty(root, metadata);
        this.load();
        this
    }
    pub fn empty(root: PathBuf, metadata: Metadata) -> Self {
        Self {
            root,
            metadata,
            recent: VecDeque::new(),
            events: VecDeque::new(),
            stats: BTreeMap::new(),
            periods: VecDeque::new(),
            health: Health::default(),
            last_stats: now(),
            last_flush: 0,
            dirty: HashSet::new(),
            limit: MAX_BYTES,
            retention: DAYS,
            request_events: VecDeque::new(),
            active: VecDeque::new(),
            pending_removals: VecDeque::new(),
            light: VecDeque::new(),
            distribution: VecDeque::new(),
            stall_until: 0,
            detailed_until: 0,
            crash_pending: false,
            crashes_seen: HashSet::new(),
        }
    }
    pub fn load(&mut self) {
        let this = self;
        if let Ok(index) = read_json(&this.root.join("index.json"), 2 * 1024 * 1024) {
            if let Some(health) = index.get("health") {
                this.health = serde_json::from_value(health.clone()).unwrap_or_default();
            }
        }
        if let Ok(stats) = read_json(&this.root.join("statistics.json"), 1_048_576) {
            if let Some(periods) = stats["periods"].as_array() {
                this.periods
                    .extend(periods.iter().rev().take(24).rev().cloned());
            }
            if let Some(current) = stats.get("current") {
                let mut period = current.clone();
                period["sessionId"] = stats["metadata"]["sessionId"].clone();
                this.periods.push_back(period);
            }
            if let Ok(hours) = serde_json::from_value::<Vec<Hour>>(stats["distribution"].clone()) {
                this.distribution
                    .extend(hours.into_iter().rev().take(25).rev());
            }
        }
        if let Ok(mode) = read_json(&this.root.join("mode.json"), 4096) {
            this.detailed_until = mode["detailedUntilMs"].as_u64().unwrap_or(0);
        }
        // Recover complete event files even if the previous process died before index publication.
        if let Ok(files) = fs::read_dir(&this.root) {
            for file in files.take(MAX_EVENTS * 2).flatten() {
                let name = file.file_name().to_string_lossy().into_owned();
                if let Some(event_id) = name
                    .strip_prefix("event-")
                    .and_then(|n| n.strip_suffix(".json"))
                    .filter(|s| uuid::Uuid::parse_str(s).is_ok())
                {
                    match read_json(&file.path(), MAX_EVENT)
                        .and_then(|v| serde_json::from_value::<Event>(v).map_err(io::Error::other))
                    {
                        Ok(mut event) if event.id == event_id => {
                            event.upgrade();
                            this.events.push_back(event);
                        }
                        _ => {
                            this.health.incomplete_files += 1;
                            this.pending_removals.push_back(event_id.into());
                        }
                    }
                }
            }
        }
        this.recover_crashes();
        this.prune(now());
    }
    /// A panicking process appends one line before it may abort; turn each into an event once.
    fn recover_crashes(&mut self) {
        let path = self.root.join(CRASH_FILE);
        let mut bytes = Vec::new();
        if fs::File::open(&path)
            .and_then(|f| f.take(256 * 1024).read_to_end(&mut bytes))
            .is_err()
        {
            return;
        }
        self.crash_pending = true;
        let known: Vec<String> = self
            .events
            .iter()
            .flat_map(|e| e.crash_ids().map(str::to_owned))
            .collect();
        self.crashes_seen.extend(known);
        for line in bytes.split(|b| *b == b'\n') {
            let Ok(entry) = serde_json::from_slice::<CrashEntry>(line) else {
                continue;
            };
            let Some(crash) = crash_id(&entry.record).map(str::to_owned) else {
                continue;
            };
            if !self.crashes_seen.insert(crash) {
                continue;
            }
            let row = entry.record;
            let key = group_key(&entry.metadata, &row);
            let event = new_event(
                entry.metadata,
                key,
                &row,
                sample_of(&row, vec![row.clone()]),
                0,
            );
            self.dirty.insert(event.id.clone());
            self.events.push_back(event);
        }
    }
    /// Drop recovered lines once their events are on disk.
    fn settle_crashes(&mut self) -> io::Result<()> {
        let path = self.root.join(CRASH_FILE);
        let text = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == io::ErrorKind::NotFound => {
                self.crash_pending = false;
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        let known = &self.crashes_seen;
        let kept: Vec<&[u8]> = text
            .split(|b| *b == b'\n')
            .filter(|line| {
                serde_json::from_slice::<CrashEntry>(line).is_ok_and(|entry| {
                    crash_id(&entry.record).is_some_and(|crash| !known.contains(crash))
                })
            })
            .collect();
        if kept.is_empty() {
            fs::remove_file(&path)?;
            self.crash_pending = false;
        } else {
            let mut temp = tempfile::NamedTempFile::new_in(&self.root)?;
            for line in kept {
                temp.write_all(line)?;
                temp.write_all(b"\n")?;
            }
            temp.persist(&path).map_err(|e| e.error)?;
        }
        Ok(())
    }
    fn detailed(&self, at: u64) -> bool {
        at < self.detailed_until
    }
    pub fn detailed_until(&self) -> Option<u64> {
        (self.detailed_until > now()).then_some(self.detailed_until)
    }
    /// Detailed recording keeps light records as events for one day, then turns itself off.
    pub fn set_detailed(&mut self, enabled: bool) -> io::Result<Option<u64>> {
        self.detailed_until = if enabled { now() + DETAIL_MS } else { 0 };
        self.save_mode()?;
        Ok(self.detailed_until())
    }
    fn save_mode(&self) -> io::Result<()> {
        fs::create_dir_all(&self.root)?;
        atomic_json(
            &self.root.join("mode.json"),
            &json!({"detailedUntilMs":self.detailed_until}),
        )
    }
    /// The reporter's "something just went wrong": keeps the light records of two minutes
    /// before and after, even when nothing reached a problem threshold.
    pub fn mark(
        &mut self,
        at: u64,
        window_key: String,
        library_key: String,
        open_windows: u32,
    ) -> String {
        let request_id = id();
        let row = Record {
            at_ms: at,
            context: Context {
                span_id: request_id.clone(),
                request_id,
                library_key: library_key.clone(),
                window_key: window_key.clone(),
                operation: "diagnostics.marker".into(),
                role: "user_marker".into(),
                ..Default::default()
            },
            thread_key: String::new(),
            stage: "diagnostics.marker".into(),
            phase: "marked".into(),
            elapsed_ms: 0,
            error: None,
            sqlite_primary: None,
            sqlite_extended: None,
            kind: "marker".into(),
            facts: None,
        };
        let key = format!(
            "{}|marker|{}",
            self.metadata.session_id, row.context.request_id
        );
        let mut event = new_event(
            self.metadata.clone(),
            key,
            &row,
            sample_of(&row, vec![row.clone()]),
            open_windows,
        );
        event.context_until_ms = at.saturating_add(MARKER_WINDOW_MS);
        for record in self
            .light
            .iter()
            .filter(|r| r.at_ms <= at && at.saturating_sub(r.at_ms) <= MARKER_WINDOW_MS)
        {
            event.push_light(record.clone());
        }
        let event_id = event.id.clone();
        self.dirty.insert(event_id.clone());
        self.events.push_back(event);
        let current = now();
        self.prune(current);
        if self.flush(current).is_err() {
            self.health.write_failures += 1;
        }
        event_id
    }
    /// One sentence from the reporter, kept verbatim apart from line breaks and length.
    pub fn annotate(&mut self, event_id: &str, note: &str) -> io::Result<()> {
        let note: String = note
            .chars()
            .map(|c| if c.is_control() { ' ' } else { c })
            .take(NOTE_LIMIT)
            .collect();
        let event = self
            .events
            .iter_mut()
            .find(|e| e.id == event_id && e.kind == "marker")
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "marker expired"))?;
        event.note = Some(note.trim().to_string()).filter(|n| !n.is_empty());
        event.byte_size = 0;
        self.dirty.insert(event_id.into());
        let current = now();
        self.prune(current);
        self.flush(current)
    }
    /// Problems (and markers) grouped into incidents, or light events grouped separately.
    pub(super) fn incidents(&self, light: bool) -> Vec<Incident<'_>> {
        let mut events: Vec<&Event> = self
            .events
            .iter()
            .filter(|e| (e.grade() == "light") == light)
            .collect();
        events.sort_by(|a, b| {
            (&a.metadata.session_id, a.first_ms).cmp(&(&b.metadata.session_id, b.first_ms))
        });
        let mut incidents: Vec<Incident> = Vec::new();
        for event in events {
            if let Some(current) = incidents.last_mut() {
                if current.events[0].metadata.session_id == event.metadata.session_id
                    && event.first_ms <= current.last_ms.saturating_add(INCIDENT_GAP_MS)
                {
                    current.last_ms = current.last_ms.max(event.last_ms);
                    current.events.push(event);
                    continue;
                }
            }
            incidents.push(Incident {
                events: vec![event],
                first_ms: event.first_ms,
                last_ms: event.last_ms,
            });
        }
        incidents.sort_by_key(|i| Reverse(i.last_ms));
        incidents
    }
    fn distribute(&mut self, row: &Record) {
        let stall = (row.kind == "responsiveness" && row.phase != "dispatch_pending_lower_bound")
            .then(|| {
                let start = row.at_ms.saturating_sub(row.elapsed_ms);
                let counted = start <= self.stall_until;
                self.stall_until = self.stall_until.max(row.at_ms);
                (!counted).then(|| bucket(row.elapsed_ms, &STALL_BOUNDS))
            })
            .flatten();
        // Timed background checks would crowd out what the author actually waited for.
        let request = (row.phase == "complete"
            && row.stage == row.context.operation
            && !ROUTINE.contains(&row.context.operation.as_str()))
        .then(|| bucket(row.elapsed_ms, &REQUEST_BOUNDS));
        if stall.is_none() && request.is_none() {
            return;
        }
        let from_ms = row.at_ms / 3_600_000 * 3_600_000;
        let index = match self.distribution.iter().position(|h| h.from_ms == from_ms) {
            Some(index) => index,
            None => {
                self.distribution.push_back(Hour {
                    from_ms,
                    ..Default::default()
                });
                self.distribution
                    .make_contiguous()
                    .sort_by_key(|h| h.from_ms);
                while self.distribution.len() > 25 {
                    self.distribution.pop_front();
                }
                match self.distribution.iter().position(|h| h.from_ms == from_ms) {
                    Some(index) => index,
                    None => return,
                }
            }
        };
        let hour = &mut self.distribution[index];
        if let Some(i) = stall {
            hour.stalls[i] += 1;
        }
        if let Some(i) = request {
            hour.requests[i] += 1;
        }
    }
    fn distribution_summary(&self, current: u64) -> Value {
        let from = current.saturating_sub(24 * 3_600_000);
        let hours: Vec<&Hour> = self
            .distribution
            .iter()
            .filter(|h| h.from_ms + 3_600_000 > from)
            .collect();
        let mut stalls = [0u64; 4];
        let mut requests = [0u64; 5];
        for hour in &hours {
            for (total, value) in stalls.iter_mut().zip(hour.stalls) {
                *total += value;
            }
            for (total, value) in requests.iter_mut().zip(hour.requests) {
                *total += value;
            }
        }
        json!({"fromMs":hours.first().map(|h| h.from_ms),"stallBoundsMs":[250,1000,3000,10000],"requestBoundsMs":[0,100,500,2000,5000],"stalls":stalls,"requests":requests,"hours":hours})
    }
    pub fn index(&self) -> Value {
        let incidents = |light: bool| {
            self.incidents(light)
                .iter()
                .take(200)
                .map(Incident::summary)
                .collect::<Vec<_>>()
        };
        json!({"schema":2,"currentSession":self.metadata,"updatedAtMs":self.last_flush,"incidents":incidents(false),"lightIncidents":incidents(true),"distribution":self.distribution_summary(now()),"detailedUntilMs":self.detailed_until(),"thresholds":{"stallMs":STALL_PROBLEM_MS,"requestMs":REQUEST_PROBLEM_MS,"incidentGapMs":INCIDENT_GAP_MS,"reportContextMs":REPORT_CONTEXT_MS,"markerWindowMs":MARKER_WINDOW_MS},"directory":self.root,"retention":{"faultDays":self.retention/86400000,"faultMaxBytes":self.limit,"maxEvents":MAX_EVENTS,"kindBudgets":BUDGETS.iter().map(|(kind,count,bytes)| json!({"kind":kind,"maxEvents":count,"maxBytes":bytes})).collect::<Vec<_>>(),"eventMaxBytes":MAX_EVENT,"contextMaxRecords":RECENT,"contextSeconds":30,"statisticsMaxBytes":1048576,"statisticsMaxPeriods":24,"statisticsDays":1,"queueMaxRecords":2048,"activeRequests":128,"activeRecordsEach":32,"activeSeconds":3600},"measurement":{"sampleLimit":64,"postFaultEventFanoutLimit":8,"missingCompletion":"not observed; never infer request still running","contextScope":"same library, up to 30s before / 60s after fault; bounded buffers can lose context; coexisting connections are not proven lock holders","lockOwner":"not observed; external processes and rusqlite internal backup handles not tracked","dispatchObserved":"frontend wall-clock send to command receipt; approximate, includes IPC dispatch","queue":"command receipt to blocking-worker start","execute":"operation execution","ipcTotal":"frontend monotonic invoke round trip","resultDelivery":"not_separately_sampled","incomplete":"a request without a complete/ipc_total record has no observed completion; abrupt exit may lose up to one unwritten batch","statistics":"record count / cumulative ms / maximum ms, keyed by operation|phase|library|window; not unique request counts","responsiveness":"observed event-loop/dispatch gap, not request duration","nativeProbeMs":2000,"frontendProbeMs":1000,"frontendHealthyPeriodTicks":60,"nativePending":"lower bound while main-thread callback has not acknowledged; sleep/scheduler gaps are unsampled"},"health":self.health,"events":self.events.iter().rev().map(Event::summary).collect::<Vec<_>>(),"statistics":"statistics.json","legacyFiles":(0..4).map(|i|format!("diagnostics-{i}.jsonl")).filter(|n|self.root.join(n).is_file()).collect::<Vec<_>>()})
    }
    pub fn read_event(&self, event_id: &str) -> io::Result<Value> {
        if uuid::Uuid::parse_str(event_id).is_err() {
            return Err(io::Error::other("invalid event ID"));
        }
        if let Some(e) = self.events.iter().find(|e| e.id == event_id) {
            return serde_json::to_value(e).map_err(io::Error::other);
        }
        Err(io::Error::new(io::ErrorKind::NotFound, "event expired"))
    }
    pub fn ingest(&mut self, rows: Vec<Record>, dropped: u64) {
        self.health.dropped += dropped;
        for row in rows {
            {
                let key = format!(
                    "{}|{}|{}|{}",
                    row.context.operation,
                    row.phase,
                    row.context.library_key,
                    row.context.window_key
                );
                if self.stats.contains_key(&key) || self.stats.len() < 256 {
                    let stats = self.stats.entry(key).or_default();
                    stats.0 += 1;
                    stats.1 += row.elapsed_ms;
                    stats.2 = stats.2.max(row.elapsed_ms);
                } else {
                    self.health.statistics_dropped += 1;
                }
            }
            self.distribute(&row);
            if row.kind == "crash" {
                self.crash_pending = true;
                if let Some(crash) = crash_id(&row) {
                    self.crashes_seen.insert(crash.to_owned());
                }
            }
            if light_worthy(&row) {
                self.light.push_back(row.clone());
                while self.light.len() > LIGHT_RING
                    || self
                        .light
                        .front()
                        .is_some_and(|r| row.at_ms.saturating_sub(r.at_ms) > MARKER_WINDOW_MS)
                {
                    self.light.pop_front();
                }
                // Markers also keep what follows them for two minutes.
                let session = &self.metadata.session_id;
                for event in self
                    .events
                    .iter_mut()
                    .rev()
                    .filter(|e| {
                        e.kind == "marker"
                            && &e.metadata.session_id == session
                            && row.at_ms >= e.first_ms
                            && row.at_ms <= e.context_until_ms
                    })
                    .take(4)
                {
                    event.push_light(row.clone());
                    self.dirty.insert(event.id.clone());
                }
            }
            self.recent.push_back(row.clone());
            while self.recent.len() > RECENT
                || self
                    .recent
                    .front()
                    .is_some_and(|r| row.at_ms.saturating_sub(r.at_ms) > 30000)
            {
                self.recent.pop_front();
                self.health.context_overwritten += 1;
            }
            if row.phase == "complete" && row.stage == row.context.operation {
                // Retain in recent context; active evidence will be removed after this batch.
            } else if let Some((_, records)) = self
                .active
                .iter_mut()
                .find(|(id, _)| id == &row.context.request_id)
            {
                records.push_back(row.clone());
                if records.len() > 32 {
                    records.remove(16);
                    self.health.context_overwritten += 1;
                }
            } else if row.phase == "received" || row.phase == "begin" {
                self.active.push_back((
                    row.context.request_id.clone(),
                    VecDeque::from([row.clone()]),
                ));
            }
            while self.active.len() > 128
                || self.active.front().is_some_and(|(_, r)| {
                    r.front()
                        .is_some_and(|r| row.at_ms.saturating_sub(r.at_ms) > 3_600_000)
                })
            {
                self.active.pop_front();
                self.health.context_overwritten += 1;
            }
            // Related evidence is context, not proof of causation or another occurrence.
            // The post-fault horizon cannot extend itself on successful operations.
            for event in self
                .events
                .iter_mut()
                .rev()
                .filter(|e| {
                    e.kind != "marker"
                        && e.library_key == row.context.library_key
                        && row.at_ms <= e.context_until_ms
                })
                .take(8)
            {
                if event.metadata.session_id == self.metadata.session_id
                    && !routine(&row)
                    && !row.context.library_key.is_empty()
                    && event.library_key == row.context.library_key
                    && row.at_ms <= event.context_until_ms
                    && evidence_priority(&row) >= 4
                {
                    for sample in [&mut event.first, &mut event.latest]
                        .into_iter()
                        .chain(event.changes.iter_mut())
                    {
                        if sample.request_id != row.context.request_id {
                            sample.push(row.clone());
                        }
                    }
                    self.dirty.insert(event.id.clone());
                }
            }
            // Continue an existing request's evidence through completion/IPC acknowledgement.
            let previous = self
                .request_events
                .iter()
                .rev()
                .find(|(request, _)| request == &row.context.request_id)
                .map(|(_, event)| event.clone());
            if let Some(index) =
                previous.and_then(|event| self.events.iter().position(|e| e.id == event))
            {
                let e = &mut self.events[index];
                for sample in [&mut e.first, &mut e.latest]
                    .into_iter()
                    .chain(e.changes.iter_mut())
                {
                    if sample.request_id == row.context.request_id {
                        sample.push(row.clone());
                    }
                }
                if row.kind == "failure" && e.kind != "failure" {
                    e.kind = "failure".into();
                    e.key = group_key(&self.metadata, &row);
                }
                if row.kind == e.kind {
                    e.peak_ms = e.peak_ms.max(row.elapsed_ms);
                }
                if grade(&row.kind, row.elapsed_ms) == "problem" {
                    e.problem_count = e.problem_count.max(1);
                }
                e.last_ms = e.last_ms.max(row.at_ms);
                self.dirty.insert(e.id.clone());
                continue;
            }
            if row.kind == "context" {
                continue;
            }
            // Lighter records only feed the distribution and markers, unless detailed recording is on.
            let problem = grade(&row.kind, row.elapsed_ms) == "problem";
            if !problem && !self.detailed(row.at_ms) {
                continue;
            }
            let key = group_key(&self.metadata, &row);
            let mut matching: Vec<_> = self
                .recent
                .iter()
                .filter(|r| {
                    r.context.request_id != row.context.request_id
                        && !routine(r)
                        && evidence_priority(r) >= 4
                        && (row.kind == "responsiveness"
                            || (!row.context.library_key.is_empty()
                                && r.context.library_key == row.context.library_key))
                        && row.at_ms.saturating_sub(r.at_ms) <= 30000
                })
                .rev()
                .take(16)
                .cloned()
                .collect();
            if let Some((_, records)) = self
                .active
                .iter()
                .find(|(id, _)| id == &row.context.request_id)
            {
                matching.extend(records.iter().cloned());
            }
            matching.extend(
                self.recent
                    .iter()
                    .filter(|r| r.context.request_id == row.context.request_id)
                    .rev()
                    .take(32)
                    .cloned(),
            );
            matching.sort_by_key(|r| r.at_ms);
            // The active-request and recent-context buffers overlap. Equal-ms
            // stages need not be adjacent after a stable timestamp sort.
            let mut seen = HashSet::new();
            matching.retain(|r| {
                seen.insert((
                    r.at_ms,
                    r.context.request_id.clone(),
                    r.context.span_id.clone(),
                    r.stage.clone(),
                    r.phase.clone(),
                    r.thread_key.clone(),
                ))
            });
            let sample = sample_of(&row, matching);
            let open_windows = super::open_windows();
            if let Some(e) = self
                .events
                .iter_mut()
                .rev()
                .find(|e| e.key == key && row.at_ms.saturating_sub(e.last_ms) <= GROUP_MS)
            {
                self.request_events
                    .push_back((row.context.request_id.clone(), e.id.clone()));
                e.count += 1;
                e.last_ms = row.at_ms;
                e.peak_ms = e.peak_ms.max(row.elapsed_ms);
                e.problem_count += u64::from(problem);
                e.open_windows = e.open_windows.max(open_windows);
                if e.latest.signature != sample.signature && e.changes.len() < 8 {
                    e.changes.push(e.latest.clone());
                } else if e.latest.request_id != e.first.request_id {
                    e.omitted_samples += 1;
                }
                e.latest = sample;
                e.context_until_ms = row.at_ms.saturating_add(60000);
                self.dirty.insert(e.id.clone());
            } else {
                let event = new_event(self.metadata.clone(), key, &row, sample, open_windows);
                self.request_events
                    .push_back((row.context.request_id.clone(), event.id.clone()));
                self.dirty.insert(event.id.clone());
                self.events.push_back(event);
            }
        }
        self.active.retain(|(request, _)| {
            !self.recent.iter().any(|r| {
                r.context.request_id == *request
                    && r.phase == "complete"
                    && r.stage == r.context.operation
            })
        });
        while self.request_events.len() > RECENT {
            self.request_events.pop_front();
        }
        let current = now();
        self.prune(current);
        if current.saturating_sub(self.last_stats) >= 60000 {
            self.periods.push_back(json!({"sessionId":self.metadata.session_id,"fromMs":self.last_stats,"toMs":current,"operations":std::mem::take(&mut self.stats)}));
            self.last_stats = current;
            while self.periods.len() > 24 {
                self.periods.pop_front();
            }
        }
        if (!self.dirty.is_empty()
            || current.saturating_sub(self.last_flush) >= 30000
            || dropped > 0)
            && self.flush(current).is_err()
        {
            self.health.write_failures += 1;
        }
    }
    fn prune(&mut self, current: u64) {
        // Bounds also apply when disk writes fail. Never allow logging failure to grow memory indefinitely.
        for event in &mut self.events {
            if !self.dirty.contains(&event.id) && event.byte_size != 0 {
                continue;
            }
            while serde_json::to_vec(event)
                .map(|v| v.len())
                .unwrap_or(MAX_EVENT + 1)
                > MAX_EVENT
            {
                let samples = [&mut event.first, &mut event.latest]
                    .into_iter()
                    .chain(event.changes.iter_mut());
                let candidate = samples
                    .filter(|s| s.records.len() > 1)
                    .min_by_key(|s| s.eviction().map(|(_, p)| p).unwrap_or(u8::MAX));
                if let Some(sample) = candidate {
                    sample.trim_one();
                } else if event.changes.pop().is_some() {
                    event.omitted_samples += 1;
                } else {
                    break;
                }
                self.health.truncated_records += 1;
            }
            event.byte_size = serde_json::to_vec(event)
                .map(|v| v.len())
                .unwrap_or(MAX_EVENT);
        }
        self.events.make_contiguous().sort_by_key(|e| e.last_ms);
        while self
            .events
            .front()
            .is_some_and(|e| current.saturating_sub(e.last_ms) > self.retention)
        {
            self.evict(0);
        }
        for (kind, count_limit, byte_limit) in BUDGETS {
            let byte_limit = byte_limit.saturating_mul(self.limit) / MAX_BYTES;
            loop {
                let mut count = 0;
                let mut bytes = 0;
                let mut oldest = None;
                let mut oldest_light = None;
                for (i, event) in self.events.iter().enumerate() {
                    if retention_kind(&event.kind) == kind {
                        oldest.get_or_insert(i);
                        if event.grade() == "light" {
                            oldest_light.get_or_insert(i);
                        }
                        count += 1;
                        bytes += event.byte_size as u64;
                    }
                }
                if count <= count_limit && bytes <= byte_limit {
                    break;
                }
                // Light records (old ones regraded, or kept in detailed mode) give way first.
                let Some(index) = oldest_light.or(oldest) else {
                    break;
                };
                self.evict(index);
            }
        }
        while self
            .periods
            .front()
            .is_some_and(|p| current.saturating_sub(p["toMs"].as_u64().unwrap_or(0)) > 86400000)
            || self.periods.len() > 24
        {
            self.periods.pop_front();
        }
    }
    fn evict(&mut self, index: usize) {
        let Some(event) = self.events.remove(index) else {
            return;
        };
        self.dirty.remove(&event.id);
        self.health.evicted_events += 1;
        self.health.evicted_bytes += event.byte_size as u64;
        *self
            .health
            .evicted_by_kind
            .entry(retention_kind(&event.kind).into())
            .or_default() += 1;
        if self.pending_removals.len() < MAX_EVENTS * 2 {
            self.pending_removals.push_back(event.id);
        } else {
            self.health.memory_evictions += 1;
        }
    }
    fn flush(&mut self, current: u64) -> io::Result<()> {
        fs::create_dir_all(&self.root)?;
        // Delete bounded, exact internal event names before publishing new evidence.
        // If deletion fails, stop writing new files instead of exceeding the disk budget.
        while let Some(event) = self.pending_removals.front() {
            match fs::remove_file(self.root.join(format!("event-{event}.json"))) {
                Ok(()) => {}
                Err(e) if e.kind() == io::ErrorKind::NotFound => {}
                Err(e) => return Err(e),
            }
            self.pending_removals.pop_front();
        }
        for event in &self.events {
            if self.dirty.contains(&event.id) {
                atomic_json(&self.root.join(format!("event-{}.json", event.id)), event)?;
            }
        }
        self.dirty.clear();
        if self.crash_pending {
            self.settle_crashes()?;
        }
        // Legacy v1 files are never expanded or rewritten; normal retention applies only to these exact internal names.
        for i in 0..4 {
            let path = self.root.join(format!("diagnostics-{i}.jsonl"));
            if fs::metadata(&path)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age.as_millis() as u64 > self.retention)
            {
                let size = fs::metadata(&path)?.len();
                fs::remove_file(path)?;
                self.health.evicted_bytes += size;
            }
        }
        while serde_json::to_vec(&self.periods)
            .map_err(io::Error::other)?
            .len()
            > 900_000
        {
            self.periods.pop_front();
        }
        atomic_json(
            &self.root.join("statistics.json"),
            &json!({"metadata":self.metadata,"periods":self.periods,"current":{"fromMs":self.last_stats,"toMs":current,"operations":self.stats},"distribution":self.distribution}),
        )?;
        self.last_flush = current;
        atomic_json(&self.root.join("index.json"), &self.index())
    }
}

#[cfg(test)]
mod tests;
