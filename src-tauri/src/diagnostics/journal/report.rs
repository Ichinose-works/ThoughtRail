//! Reports for public issues: selected incidents with their related records, every
//! identifier replaced by a number that is only valid inside this one report.
use super::{
    evidence_priority, now, routine, Incident, Journal, Record, MARKER_WINDOW_MS, REPORT_CONTEXT_MS,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

/// Incidents in one report; a time range with more keeps the latest.
const MAX_INCIDENTS: usize = 20;
/// Records per incident, the most telling first.
const MAX_RECORDS: usize = 150;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportInput {
    #[serde(default)]
    pub incident_ids: Vec<String>,
    pub from_ms: Option<u64>,
    pub to_ms: Option<u64>,
    /// A time range also takes lighter records, as shown when the list includes them.
    #[serde(default)]
    pub include_light: bool,
}

/// Numbers instead of keys: "library-1" means the same library throughout one report only.
#[derive(Default)]
struct Names {
    known: HashMap<(&'static str, String), String>,
    counts: HashMap<&'static str, usize>,
}
impl Names {
    fn name(&mut self, kind: &'static str, key: &str) -> Value {
        if key.is_empty() {
            return Value::Null;
        }
        if let Some(name) = self.known.get(&(kind, key.to_string())) {
            return json!(name);
        }
        let count = self.counts.entry(kind).or_default();
        *count += 1;
        let name = format!("{kind}-{count}");
        self.known.insert((kind, key.to_string()), name.clone());
        json!(name)
    }
    fn optional(&mut self, kind: &'static str, key: Option<&str>) -> Value {
        key.map_or(Value::Null, |key| self.name(kind, key))
    }
}

/// Facts that describe what happened without identifying anything; the rest is left out.
fn facts(value: &Value, names: &mut Names) -> Value {
    let Some(source) = value.as_object() else {
        return Value::Null;
    };
    let mut kept = Map::new();
    for (key, value) in source {
        match key.as_str() {
            "connectionLifetimeMs"
            | "processFailedKind"
            | "reason"
            | "exitCode"
            | "runtimeVersion"
            | "observerInstallationFailed"
            | "hresult"
            | "observerDispatchFailed"
            | "category"
            | "location"
            | "unsavedInput"
            | "rootCause"
            | "sampleLimit"
            | "lockOwner" => {
                if !value.is_object() && !value.is_array() {
                    kept.insert(key.clone(), value.clone());
                }
            }
            "files" => {
                let files: Vec<Value> = value
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|file| {
                        let kept: Map<String, Value> = ["file", "bytes", "ioKind", "osCode"]
                            .into_iter()
                            .filter(|k| {
                                !file[*k].is_null() && !file[*k].is_object() && !file[*k].is_array()
                            })
                            .map(|k| (k.to_string(), file[k].clone()))
                            .collect();
                        Value::Object(kept)
                    })
                    .collect();
                kept.insert(key.clone(), json!(files));
            }
            "managedActiveSample" => {
                let peers: Vec<Value> = value
                    .as_array()
                    .into_iter()
                    .flatten()
                    .map(|peer| {
                        json!({
                            "operation": peer["operation"],
                            "role": peer["role"],
                            "databaseRole": peer["databaseRole"],
                            "connection": names.optional("connection", peer["connectionId"].as_str()),
                            "request": names.optional("request", peer["requestId"].as_str()),
                        })
                    })
                    .collect();
                kept.insert(key.clone(), json!(peers));
            }
            _ => {}
        }
    }
    if kept.is_empty() {
        Value::Null
    } else {
        Value::Object(kept)
    }
}

fn record(r: &Record, origin: u64, names: &mut Names) -> Value {
    let c = &r.context;
    let mut value = json!({
        "atMs": r.at_ms,
        "offsetMs": r.at_ms as i64 - origin as i64,
        "kind": r.kind,
        "operation": c.operation,
        "stage": r.stage,
        "phase": r.phase,
        "elapsedMs": r.elapsed_ms,
        "error": r.error,
        "sqlitePrimary": r.sqlite_primary,
        "sqliteExtended": r.sqlite_extended,
        "role": c.role,
        "caller": c.caller,
        "databaseRole": c.database_role,
        "library": names.name("library", &c.library_key),
        "window": names.name("window", &c.window_key),
        "document": names.optional("document", c.document_key.as_deref()),
        "request": names.name("request", &c.request_id),
        "parent": names.optional("request", c.parent_id.as_deref()),
        "connection": names.optional("connection", c.connection_id.as_deref()),
        "thread": names.name("thread", &r.thread_key),
        "facts": r.facts.as_ref().map_or(Value::Null, |f| facts(f, names)),
    });
    if let Some(object) = value.as_object_mut() {
        object.retain(|_, v| !v.is_null());
    }
    value
}

impl Incident<'_> {
    /// Records around the incident that belong to its events, without routine checks.
    fn records(&self) -> (Vec<&Record>, usize) {
        let reach = if self.has_marker() {
            MARKER_WINDOW_MS
        } else {
            REPORT_CONTEXT_MS
        };
        let from = self.first_ms.saturating_sub(reach);
        let to = self.last_ms.saturating_add(reach);
        let mut seen = HashSet::new();
        let mut records: Vec<&Record> = self
            .events
            .iter()
            .flat_map(|e| {
                e.samples()
                    .flat_map(|s| s.records.iter())
                    .chain(e.light.iter())
            })
            .filter(|r| r.at_ms >= from && r.at_ms <= to && !routine(r))
            .filter(|r| {
                seen.insert((
                    r.at_ms,
                    r.context.request_id.as_str(),
                    r.context.span_id.as_str(),
                    r.stage.as_str(),
                    r.phase.as_str(),
                    r.thread_key.as_str(),
                ))
            })
            .collect();
        let total = records.len();
        if total > MAX_RECORDS {
            // Keep the strongest evidence, then what lies closest to the incident.
            let distance = |r: &Record| {
                if r.at_ms < self.first_ms {
                    self.first_ms - r.at_ms
                } else {
                    r.at_ms.saturating_sub(self.last_ms)
                }
            };
            records.sort_by_key(|r| (std::cmp::Reverse(evidence_priority(r)), distance(r)));
            records.truncate(MAX_RECORDS);
        }
        records.sort_by_key(|r| r.at_ms);
        let omitted = total - records.len();
        (records, omitted)
    }
}

impl Journal {
    pub fn report(&self, input: &ReportInput, environment: Value) -> Result<Value, String> {
        // Chosen incidents may be light ones kept in detailed mode; a range takes them only on request.
        let mut all = self.incidents(false);
        if input.include_light || !input.incident_ids.is_empty() {
            all.extend(self.incidents(true));
            all.sort_by_key(|i| std::cmp::Reverse(i.last_ms));
        }
        let (mode, mut selected): (&str, Vec<&Incident>) = if !input.incident_ids.is_empty() {
            let wanted: HashSet<&str> = input.incident_ids.iter().map(String::as_str).collect();
            let found: Vec<_> = all.iter().filter(|i| wanted.contains(i.id())).collect();
            if found.is_empty() {
                return Err("所选问题已不在记录中，请刷新列表".into());
            }
            ("incidents", found)
        } else {
            let from = input.from_ms.unwrap_or(0);
            let to = input.to_ms.unwrap_or(u64::MAX);
            if from > to {
                return Err("起始时间晚于结束时间".into());
            }
            let found: Vec<_> = all
                .iter()
                .filter(|i| i.last_ms >= from && i.first_ms <= to)
                .collect();
            if found.is_empty() {
                return Err("这段时间没有记录到问题".into());
            }
            ("range", found)
        };
        // Incidents come newest first; keep the latest and present them in time order.
        let omitted = selected.len().saturating_sub(MAX_INCIDENTS);
        selected.truncate(MAX_INCIDENTS);
        selected.reverse();
        let mut names = Names::default();
        let incidents: Vec<Value> = selected
            .iter()
            .enumerate()
            .map(|(number, incident)| {
                let first = incident.events[0];
                let (records, omitted_records) = incident.records();
                let events: Vec<Value> = incident
                    .events
                    .iter()
                    .map(|e| {
                        let mut value = json!({
                            "kind": e.kind,
                            "grade": e.grade(),
                            "operation": e.operation,
                            "count": e.count,
                            "peakMs": e.peak_ms,
                            "problemCount": e.problem_count,
                            "firstMs": e.first_ms,
                            "lastMs": e.last_ms,
                            "library": names.name("library", &e.library_key),
                            "window": names.name("window", &e.window_key),
                            "document": names.optional("document", e.document_key.as_deref()),
                        });
                        if let Some(object) = value.as_object_mut() {
                            object.retain(|_, v| !v.is_null());
                        }
                        value
                    })
                    .collect();
                let mut value = incident.facts();
                let extra = json!({
                    "number": number + 1,
                    "firstMs": incident.first_ms,
                    "lastMs": incident.last_ms,
                    "durationMs": incident.last_ms - incident.first_ms,
                    "appVersion": first.metadata.app_version,
                    "build": first.metadata.build,
                    "session": names.name("session", &first.metadata.session_id),
                    "contextMs": if incident.has_marker() { MARKER_WINDOW_MS } else { REPORT_CONTEXT_MS },
                    "events": events,
                    "records": records.iter().map(|r| record(r, incident.first_ms, &mut names)).collect::<Vec<_>>(),
                    "omittedRecords": omitted_records,
                });
                if let (Some(target), Some(source)) = (value.as_object_mut(), extra.as_object()) {
                    target.extend(source.clone());
                    target.retain(|_, v| !v.is_null());
                }
                value
            })
            .collect();
        Ok(json!({
            "format": "thoughtrail-diagnostic-report",
            "schema": 1,
            "generatedAtMs": now(),
            "environment": environment,
            "selection": {
                "mode": mode,
                "fromMs": (mode == "range").then_some(input.from_ms).flatten(),
                "toMs": (mode == "range").then_some(input.to_ms).flatten(),
                "incidents": incidents.len(),
                "omittedIncidents": omitted,
            },
            "incidents": incidents,
        }))
    }
}
