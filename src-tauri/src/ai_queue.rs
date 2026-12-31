pub(crate) mod side;
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

use crate::storage::{
    get_document, insert_title_revision, now_millis, open_database,
    validate_ai_title, StoredDocument,
};

const MAX_BATCH_DOCUMENTS: usize = 10_000;
const MAX_MODEL_CHARACTERS: usize = 160;
const MAX_OPTIONS_BYTES: usize = 8 * 1024;
const MAX_RESULT_BYTES: usize = 2 * 1024 * 1024;
const MAX_ERROR_CHARACTERS: usize = 2_000;
const MAX_HISTORY_DELETE_JOBS: usize = 10_000;

#[derive(Default)]
pub struct AiQueueRecoveryState {
    library_gates: Mutex<HashMap<String, Arc<Mutex<bool>>>>,
}

impl AiQueueRecoveryState {
    fn gate_for_library(&self, library_id: &str) -> Result<Arc<Mutex<bool>>, String> {
        let mut gates = self
            .library_gates
            .lock()
            .map_err(|_| "无法锁定 AI 队列恢复状态".to_string())?;
        Ok(gates
            .entry(library_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(false)))
            .clone())
    }

    fn recover_once_at(&self, library_id: &str, vault_path: &Path) -> Result<usize, String> {
        let gate = self.gate_for_library(library_id)?;
        let mut recovered = gate
            .lock()
            .map_err(|_| "无法锁定当前想法库的 AI 队列恢复状态".to_string())?;
        if *recovered {
            return Ok(0);
        }
        let changed = recover_interrupted_ai_jobs_at(vault_path)?;
        *recovered = true;
        Ok(changed)
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiJobTaskInput {
    kind: String,
    provider: String,
    model: String,
    #[serde(default)]
    options: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueAiJobsInput {
    document_ids: Vec<String>,
    tasks: Vec<AiJobTaskInput>,
    source: String,
    execution_mode: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAiQueuePausedInput {
    paused: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiJobIdInput {
    id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiBatchIdInput {
    batch_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAiQueueHistoryInput {
    job_ids: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompleteAiJobInput {
    id: String,
    attempt_count: i64,
    result: Value,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FailAiJobInput {
    #[serde(default)]
    cancelled: bool,
    id: String,
    attempt_count: i64,
    error: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolveAiJobInput {
    id: String,
    outcome: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyAiTitleJobInput {
    job_id: String,
    title: String,
    #[serde(default)]
    force: bool,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct AiJob {
    id: String,
    batch_id: String,
    document_id: String,
    document_title: String,
    document_rank: i64,
    task_rank: i64,
    kind: String,
    status: String,
    provider: String,
    model: String,
    options: Value,
    source_content_hash: Option<String>,
    source_updated_at: Option<i64>,
    source_title: Option<String>,
    result: Option<Value>,
    error: Option<String>,
    attempt_count: i64,
    created_at: i64,
    started_at: Option<i64>,
    finished_at: Option<i64>,
    batch_execution_mode: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiQueueSnapshot {
    paused: bool,
    jobs: Vec<AiJob>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnqueueAiJobsReceipt {
    batch_id: Option<String>,
    requested_job_count: usize,
    created_job_count: usize,
    duplicate_job_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAiQueueHistoryReceipt {
    deleted_job_count: usize,
    deleted_batch_count: usize,
    discarded_polish_candidate_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimedAiJob {
    job: AiJob,
    document: StoredDocument,
    #[serde(skip_serializing_if = "Option::is_none")]
    side_body: Option<String>,
    /// Passages of the manuscript in that body, as UTF-16 offsets. A model never gets them to polish.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    side_passages: Vec<ShownRange>,
}

#[derive(Debug, Serialize)]
pub struct ShownRange {
    from: usize,
    to: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoundClaimedAiJob {
    library_id: String,
    #[serde(flatten)]
    claim: ClaimedAiJob,
}

#[derive(Debug)]
struct AiJobRow {
    id: String,
    batch_id: String,
    document_id: String,
    document_title: String,
    document_rank: i64,
    task_rank: i64,
    kind: String,
    status: String,
    provider: String,
    model: String,
    options_json: String,
    source_content_hash: Option<String>,
    source_updated_at: Option<i64>,
    source_title: Option<String>,
    result_json: Option<String>,
    error: Option<String>,
    attempt_count: i64,
    created_at: i64,
    started_at: Option<i64>,
    finished_at: Option<i64>,
    batch_execution_mode: String,
}

struct QueuedTitleApplyState {
    document_id: String,
    kind: String,
    status: String,
    source_content_hash: Option<String>,
    source_title: Option<String>,
    current_content_hash: String,
    current_title: String,
    updated_at: i64,
}

struct QueuedClaimState {
    side_body: Option<String>,
    options: String,
    job_id: String,
    content_hash: String,
    updated_at: i64,
    title: String,
    document_id: String,
}

const AI_JOB_COLUMNS: &str =
    "j.id, j.batch_id, j.document_id, d.title, j.document_rank, j.task_rank, j.kind, \
     j.status, j.provider, j.model, j.options_json, j.source_content_hash, \
     j.source_updated_at, j.source_title, j.result_json, j.error, j.attempt_count, \
     j.created_at, j.started_at, j.finished_at, b.execution_mode";

fn ai_job_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<AiJobRow> {
    Ok(AiJobRow {
        id: row.get(0)?,
        batch_id: row.get(1)?,
        document_id: row.get(2)?,
        document_title: row.get(3)?,
        document_rank: row.get(4)?,
        task_rank: row.get(5)?,
        kind: row.get(6)?,
        status: row.get(7)?,
        provider: row.get(8)?,
        model: row.get(9)?,
        options_json: row.get(10)?,
        source_content_hash: row.get(11)?,
        source_updated_at: row.get(12)?,
        source_title: row.get(13)?,
        result_json: row.get(14)?,
        error: row.get(15)?,
        attempt_count: row.get(16)?,
        created_at: row.get(17)?,
        started_at: row.get(18)?,
        finished_at: row.get(19)?,
        batch_execution_mode: row.get(20)?,
    })
}

fn parse_json(value: &str, label: &str) -> Result<Value, String> {
    serde_json::from_str(value).map_err(|error| format!("AI 队列{label}损坏：{error}"))
}

fn into_ai_job(row: AiJobRow) -> Result<AiJob, String> {
    let options = parse_json(&row.options_json, "任务参数")?;
    let result = row
        .result_json
        .as_deref()
        .map(|value| parse_json(value, "生成结果"))
        .transpose()?;
    Ok(AiJob {
        id: row.id,
        batch_id: row.batch_id,
        document_id: row.document_id,
        document_title: match side::target(&options)? {
            Some(side) => format!(
                "{} › {}{}",
                crate::language::shown_title(&row.document_title),
                side.name,
                crate::language::pick("（侧稿）", " (side draft)")
            ),
            None => row.document_title,
        },
        document_rank: row.document_rank,
        task_rank: row.task_rank,
        kind: row.kind,
        status: row.status,
        provider: row.provider,
        model: row.model,
        options,
        source_content_hash: row.source_content_hash,
        source_updated_at: row.source_updated_at,
        source_title: row.source_title,
        result,
        error: row.error,
        attempt_count: row.attempt_count,
        created_at: row.created_at,
        started_at: row.started_at,
        finished_at: row.finished_at,
        batch_execution_mode: row.batch_execution_mode,
    })
}

fn validate_uuid(value: &str, label: &str) -> Result<(), String> {
    Uuid::parse_str(value)
        .map(|_| ())
        .map_err(|_| format!("{label} UUID 无效"))
}

fn task_rank(kind: &str, execution_mode: &str) -> Result<i64, String> {
    match (execution_mode, kind) {
        ("continuous", "title") => Ok(0),
        ("continuous", "polish") => Ok(1),
        ("continuous", "organization") => Ok(2),
        ("review_gated", "polish") => Ok(0),
        ("review_gated", "title") => Ok(1),
        ("review_gated", "organization") => Ok(2),
        _ => Err("AI 队列任务类型无效".to_string()),
    }
}

fn validate_model(value: &str) -> Result<String, String> {
    let model = value.trim();
    if model.is_empty() {
        return Err("AI 队列任务尚未选择模型".to_string());
    }
    if model.chars().count() > MAX_MODEL_CHARACTERS
        || model.chars().any(char::is_control)
        || model.contains(['\n', '\r'])
    {
        return Err("AI 队列模型名称无效".to_string());
    }
    Ok(model.to_string())
}

fn serialize_bounded_json(value: &Value, max_bytes: usize, label: &str) -> Result<String, String> {
    if !value.is_object() {
        return Err(format!("AI 队列{label}必须是 JSON 对象"));
    }
    let serialized = serde_json::to_string(value)
        .map_err(|error| format!("无法保存 AI 队列{label}：{error}"))?;
    if serialized.len() > max_bytes {
        return Err(format!("AI 队列{label}过大"));
    }
    Ok(serialized)
}

fn get_ai_job(connection: &Connection, job_id: &str) -> Result<AiJob, String> {
    let sql = format!(
        "SELECT {AI_JOB_COLUMNS} FROM ai_jobs j \
         JOIN ai_job_batches b ON b.id = j.batch_id \
         JOIN public_documents d ON d.id = j.document_id WHERE j.id = ?1"
    );
    let row = connection
        .query_row(&sql, [job_id], ai_job_row)
        .optional()
        .map_err(|error| format!("无法读取 AI 队列任务：{error}"))?
        .ok_or_else(|| "AI 队列任务不存在".to_string())?;
    into_ai_job(row)
}

fn list_ai_queue_at(vault_path: &Path) -> Result<AiQueueSnapshot, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let paused = connection
        .query_row(
            "SELECT paused FROM ai_queue_state WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法读取 AI 队列状态：{error}"))?;
    let sql = format!(
        "SELECT {AI_JOB_COLUMNS} FROM ai_jobs j \
         JOIN ai_job_batches b ON b.id = j.batch_id \
         JOIN public_documents d ON d.id = j.document_id \
         ORDER BY j.created_at, j.batch_id, j.document_rank, j.task_rank"
    );
    let mut statement = connection
        .prepare(&sql)
        .map_err(|error| format!("无法准备 AI 队列列表：{error}"))?;
    let rows = statement
        .query_map([], ai_job_row)
        .map_err(|error| format!("无法读取 AI 队列：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析 AI 队列：{error}"))?;
    let jobs = rows
        .into_iter()
        .map(into_ai_job)
        .collect::<Result<Vec<_>, _>>()?;
    Ok(AiQueueSnapshot { paused, jobs })
}

pub(crate) fn on_document_hidden(tx: &rusqlite::Transaction<'_>, id: &str) -> Result<(), String> {
    tx.execute(
        "UPDATE ai_jobs SET status='skipped', finished_at=?2, error='文档已离开普通队列。'
         WHERE document_id=?1 AND status IN ('queued','running','awaiting_review')",
        params![id, now_millis()?],
    ).map_err(|e| format!("无法收束文档的 AI 任务：{e}"))?;
    tx.execute("DELETE FROM document_embedding_chunks WHERE document_id=?1", [id])
        .map_err(|e| format!("无法移除文档的语义索引：{e}"))?;
    crate::semantic_search::discard_changed_reference_chunks(tx)?;
    Ok(())
}

pub(crate) fn delete_ai_queue_history_at(
    vault_path: &Path,
    input: &DeleteAiQueueHistoryInput,
) -> Result<DeleteAiQueueHistoryReceipt, String> {
    if input.job_ids.is_empty() {
        return Err("请选择要清理的 AI 队列历史".to_string());
    }
    if input.job_ids.len() > MAX_HISTORY_DELETE_JOBS {
        return Err(format!(
            "单次最多清理 {MAX_HISTORY_DELETE_JOBS} 项 AI 队列历史"
        ));
    }
    let mut seen = std::collections::HashSet::new();
    for job_id in &input.job_ids {
        validate_uuid(job_id, "AI 队列任务")?;
        if !seen.insert(job_id) {
            return Err("待清理的 AI 队列历史包含重复任务".to_string());
        }
    }

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始 AI 队列历史清理事务：{error}"))?;
    let mut batch_ids = std::collections::HashSet::new();
    let mut discarded_polish_candidate_count = 0usize;
    for job_id in &input.job_ids {
        let state: Option<(String, String)> = transaction
            .query_row(
                "SELECT j.batch_id, j.status FROM ai_jobs j JOIN public_documents d
                 ON d.id=j.document_id WHERE j.id=?1",
                [job_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法验证 AI 队列历史：{error}"))?;
        let Some((batch_id, _status)) = state else {
            return Err("待清理的 AI 队列历史已经不存在，请刷新后重试".to_string());
        };
        batch_ids.insert(batch_id);
    }

    for job_id in &input.job_ids {
        discarded_polish_candidate_count += transaction
            .execute(
                "DELETE FROM polish_candidates WHERE ai_job_id = ?1 AND status != 'applied'",
                [job_id],
            )
            .map_err(|error| format!("无法丢弃任务的未应用候选：{error}"))?;
        transaction
            .execute("DELETE FROM ai_jobs WHERE id = ?1", [job_id])
            .map_err(|error| format!("无法清理 AI 队列历史：{error}"))?;
    }
    let mut deleted_batch_count = 0usize;
    for batch_id in batch_ids {
        deleted_batch_count += transaction
            .execute(
                "DELETE FROM ai_job_batches WHERE id = ?1 AND NOT EXISTS (\
                 SELECT 1 FROM ai_jobs WHERE batch_id = ?1)",
                [batch_id],
            )
            .map_err(|error| format!("无法清理空 AI 队列批次：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交 AI 队列历史清理：{error}"))?;
    Ok(DeleteAiQueueHistoryReceipt {
        deleted_job_count: input.job_ids.len(),
        deleted_batch_count,
        discarded_polish_candidate_count,
    })
}

fn enqueue_ai_jobs_at(
    vault_path: &Path,
    input: &EnqueueAiJobsInput,
) -> Result<EnqueueAiJobsReceipt, String> {
    if input.document_ids.is_empty() {
        return Err("至少选择一篇文档加入 AI 队列".to_string());
    }
    if input.document_ids.len() > MAX_BATCH_DOCUMENTS {
        return Err(format!("单次最多加入 {MAX_BATCH_DOCUMENTS} 篇文档"));
    }
    if input.tasks.is_empty() || input.tasks.len() > 3 {
        return Err("请选择一至三种 AI 任务".to_string());
    }
    if !matches!(input.source.as_str(), "manual" | "import") {
        return Err("AI 队列批次来源无效".to_string());
    }
    if !matches!(input.execution_mode.as_str(), "continuous" | "review_gated") {
        return Err("AI 队列执行方式无效".to_string());
    }

    let mut seen_documents = std::collections::HashSet::new();
    for document_id in &input.document_ids {
        validate_uuid(document_id, "文档")?;
        if !seen_documents.insert(document_id) {
            return Err("同一批次不能重复包含文档".to_string());
        }
    }
    let mut tasks = Vec::with_capacity(input.tasks.len());
    let mut seen_tasks = std::collections::HashSet::new();
    for task in &input.tasks {
        let rank = task_rank(&task.kind, &input.execution_mode)?;
        if !seen_tasks.insert(task.kind.as_str()) {
            return Err("同一批次不能重复包含 AI 任务".to_string());
        }
        if !matches!(
            task.provider.as_str(),
            "ollama" | "openai" | "gemini" | "claude"
        ) {
            return Err("AI 队列提供器无效".to_string());
        }
        let model = validate_model(&task.model)?;
        let options_json = serialize_bounded_json(&task.options, MAX_OPTIONS_BYTES, "任务参数")?;
        tasks.push((rank, task, model, options_json));
    }
    tasks.sort_by_key(|(rank, _, _, _)| *rank);

    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始 AI 入队事务：{error}"))?;
    let mut visible_ids = Vec::new();
    for document_id in &input.document_ids {
        if crate::privacy::is_private(&transaction, document_id)? {
            continue;
        }
        let document: Option<(String, String)> = transaction
            .query_row(
                "SELECT status, body FROM public_documents WHERE id = ?1",
                [document_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|error| format!("无法验证待入队文档：{error}"))?;
        let Some((status, body)) = document else {
            return Err("待入队文档不存在".to_string());
        };
        if status == "trashed" {
            return Err("回收站文档不能加入 AI 队列".to_string());
        }
        for task in &input.tasks {
            if let Some(target) = side::target(&task.options)? {
                if input.document_ids.len() != 1 || input.tasks.len() != 1 || task.kind == "organization" || input.source != "manual" {
                    return Err("侧稿只支持手动拟题和润色".into());
                }
                target.check(&transaction, document_id)?;
            } else if body.trim().is_empty() {
                return Err("空白文档不能加入 AI 队列".into());
            }
        }
        visible_ids.push(document_id);
    }
    if visible_ids.is_empty() {
        return Err("待入队文档不存在".to_string());
    }

    let timestamp = now_millis()?;
    let batch_id = Uuid::now_v7().to_string();
    let requested_job_count = visible_ids.len() * tasks.len();
    let mut created_job_count = 0usize;
    let mut duplicate_job_count = 0usize;
    for (document_rank, document_id) in visible_ids.into_iter().enumerate() {
        for (rank, task, model, options_json) in &tasks {
            let duplicate: bool = transaction
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM ai_jobs \
                     WHERE document_id = ?1 AND kind = ?2 \
                     AND json_extract(options_json,'$.sideDraft.id') IS json_extract(?3,'$.sideDraft.id') \
                     AND status IN ('queued', 'running', 'awaiting_review'))",
                    params![document_id, task.kind, options_json],
                    |row| row.get(0),
                )
                .map_err(|error| format!("无法检查重复 AI 任务：{error}"))?;
            if duplicate {
                duplicate_job_count += 1;
                continue;
            }
            if created_job_count == 0 {
                transaction
                    .execute(
                        "INSERT INTO ai_job_batches (id, source, created_at, execution_mode) \
                         VALUES (?1, ?2, ?3, ?4)",
                        params![batch_id, input.source, timestamp, input.execution_mode],
                    )
                    .map_err(|error| format!("无法创建 AI 队列批次：{error}"))?;
            }
            transaction
                .execute(
                    "INSERT INTO ai_jobs (id, batch_id, document_id, document_rank, task_rank, \
                     kind, status, provider, model, options_json, created_at) \
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'queued', ?7, ?8, ?9, ?10)",
                    params![
                        Uuid::now_v7().to_string(),
                        batch_id,
                        document_id,
                        i64::try_from(document_rank)
                            .map_err(|_| "AI 队列文档顺序超出范围".to_string())?,
                        rank,
                        task.kind,
                        task.provider,
                        model,
                        options_json,
                        timestamp,
                    ],
                )
                .map_err(|error| format!("无法加入 AI 队列：{error}"))?;
            created_job_count += 1;
        }
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交 AI 入队事务：{error}"))?;
    Ok(EnqueueAiJobsReceipt {
        batch_id: (created_job_count > 0).then_some(batch_id),
        requested_job_count,
        created_job_count,
        duplicate_job_count,
    })
}

fn set_ai_queue_paused_at(vault_path: &Path, paused: bool) -> Result<AiQueueSnapshot, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    connection
        .execute(
            "UPDATE ai_queue_state SET paused = ?1, updated_at = ?2 WHERE id = 1",
            params![paused, now_millis()?],
        )
        .map_err(|error| format!("无法更新 AI 队列状态：{error}"))?;
    list_ai_queue_at(vault_path)
}

fn release_ai_batch_at(vault_path: &Path, batch_id: &str) -> Result<AiQueueSnapshot, String> {
    validate_uuid(batch_id, "AI 队列批次")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_job_batches SET execution_mode = 'continuous' WHERE id = ?1
             AND EXISTS(SELECT 1 FROM ai_jobs j JOIN public_documents d ON d.id=j.document_id WHERE j.batch_id=?1)",
            [batch_id],
        )
        .map_err(|error| format!("无法立即放行 AI 队列批次：{error}"))?;
    if changed != 1 {
        return Err("AI 队列批次不存在".to_string());
    }
    list_ai_queue_at(vault_path)
}

fn recover_interrupted_ai_jobs_at(vault_path: &Path) -> Result<usize, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_jobs SET status = 'failed', \
             error = '应用关闭或任务被中断；可以安全重试。', finished_at = ?1 \
             WHERE status = 'running' AND document_id IN (SELECT id FROM public_documents)",
            [now_millis()?],
        )
        .map_err(|error| format!("无法恢复中断的 AI 队列任务：{error}"))?;
    Ok(changed)
}

fn claim_next_ai_job_at(vault_path: &Path) -> Result<Option<ClaimedAiJob>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始领取 AI 任务事务：{error}"))?;
    let paused: bool = transaction
        .query_row(
            "SELECT paused FROM ai_queue_state WHERE id = 1",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法读取 AI 队列状态：{error}"))?;
    if paused {
        transaction
            .commit()
            .map_err(|error| format!("无法结束 AI 队列读取：{error}"))?;
        return Ok(None);
    }
    let running: bool = transaction
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM ai_jobs j JOIN public_documents d
             ON d.id=j.document_id WHERE j.status='running')",
            [],
            |row| row.get(0),
        )
        .map_err(|error| format!("无法检查运行中 AI 任务：{error}"))?;
    if running {
        transaction
            .commit()
            .map_err(|error| format!("无法结束 AI 队列读取：{error}"))?;
        return Ok(None);
    }
    let timestamp = now_millis()?;
    transaction
        .execute(
            "UPDATE ai_jobs SET status = 'skipped', \
             error = '文档已进入回收站或正文为空，任务已跳过。', finished_at = ?1 \
             WHERE status = 'queued' AND (document_id IN ( \
                SELECT id FROM public_documents WHERE status = 'trashed' OR (trim(body) = '' AND json_extract(options_json,'$.sideDraft') IS NULL) \
             ) OR (json_extract(options_json,'$.sideDraft') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM side_drafts s \
                WHERE s.document_id=ai_jobs.document_id AND s.id=json_extract(options_json,'$.sideDraft.id') \
                  AND s.archived_at IS NULL AND s.revision=json_extract(options_json,'$.sideDraft.revision') AND trim(s.body)!='')))",
            [timestamp],
        )
        .map_err(|error| format!("无法跳过失效 AI 任务：{error}"))?;
    let next: Option<QueuedClaimState> = transaction
        .query_row(
            "SELECT j.id, d.content_hash, COALESCE(s.revision,d.updated_at), COALESCE(s.name,d.title), j.document_id,s.body,j.options_json \
             FROM ai_jobs j JOIN public_documents d ON d.id = j.document_id \
             JOIN ai_job_batches b ON b.id = j.batch_id \
             LEFT JOIN side_drafts s ON s.document_id=j.document_id AND s.id=json_extract(j.options_json,'$.sideDraft.id') AND s.archived_at IS NULL \
             WHERE j.status = 'queued' AND d.status != 'trashed' AND trim(COALESCE(s.body,d.body)) != '' \
               AND (b.execution_mode != 'review_gated' OR NOT EXISTS ( \
                 SELECT 1 FROM ai_jobs prior \
                 WHERE prior.batch_id = j.batch_id \
                   AND prior.document_rank = j.document_rank \
                   AND prior.task_rank < j.task_rank \
                   AND prior.status NOT IN ('applied', 'rejected', 'skipped') \
               )) \
             ORDER BY j.created_at, j.batch_id, j.document_rank, j.task_rank LIMIT 1",
            [],
            |row| {
                Ok(QueuedClaimState {
                    side_body: row.get(5)?,
                    options: row.get(6)?,
                    job_id: row.get(0)?,
                    content_hash: row.get(1)?,
                    updated_at: row.get(2)?,
                    title: row.get(3)?,
                    document_id: row.get(4)?,
                })
            },
        )
        .optional()
        .map_err(|error| format!("无法领取下一项 AI 任务：{error}"))?;
    let Some(mut next) = next else {
        transaction
            .commit()
            .map_err(|error| format!("无法结束 AI 队列读取：{error}"))?;
        return Ok(None);
    };
    let mut side_passages = Vec::new();
    if let Some((target, raw)) = side::target(&parse_json(&next.options, "任务参数")?)?.zip(next.side_body.take()) {
        let (shown, spans) = crate::storage::side_drafts::passages::expand(&transaction, &target.id, &raw)?;
        let offset = |at: usize| shown[..at].encode_utf16().count();
        side_passages = spans.iter().map(|span| ShownRange { from: offset(span.shown.start), to: offset(span.shown.end) }).collect();
        next.side_body = Some(shown);
    }
    let changed = transaction
        .execute(
            "UPDATE ai_jobs SET status = 'running', source_content_hash = ?1, \
             source_updated_at = ?2, source_title = ?3, result_json = NULL, error = NULL, \
             attempt_count = attempt_count + 1, started_at = ?4, finished_at = NULL \
             WHERE id = ?5 AND status = 'queued'",
            params![
                next.side_body.as_deref().map(crate::storage::content_hash).unwrap_or(next.content_hash),
                next.updated_at,
                next.title,
                timestamp,
                next.job_id
            ],
        )
        .map_err(|error| format!("无法标记 AI 任务为运行中：{error}"))?;
    if changed != 1 {
        return Err("AI 任务领取发生并发冲突，请重试".to_string());
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交 AI 任务领取：{error}"))?;
    let job = get_ai_job(&connection, &next.job_id)?;
    let document = get_document(&connection, &next.document_id)?;
    Ok(Some(ClaimedAiJob { job, document, side_body: next.side_body, side_passages }))
}

fn complete_ai_job_at(vault_path: &Path, input: &CompleteAiJobInput) -> Result<AiJob, String> {
    validate_uuid(&input.id, "AI 任务")?;
    if input.attempt_count <= 0 {
        return Err("AI 任务执行代次无效".to_string());
    }
    let result_json = serialize_bounded_json(&input.result, MAX_RESULT_BYTES, "生成结果")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始完成 AI 任务事务：{error}"))?;
    let no_change = input.result.get("noChange").and_then(Value::as_bool) == Some(true);
    let candidate_id = input.result.get("candidateId").and_then(Value::as_str);
    if no_change {
        let job = get_ai_job(&transaction, &input.id)?;
        let valid = if let Some(target) = side::target(&job.options)? {
            let original = input.result["originalText"].as_str();
            let body = target.check(&transaction, &job.document_id)?;
            job.kind == "polish" && original.is_some_and(|text| !text.trim().is_empty() && body.contains(text))
                && original == input.result["proposal"]["revisedText"].as_str()
        } else { transaction.query_row(
            "SELECT EXISTS(SELECT 1 FROM polish_candidates c JOIN ai_jobs j ON j.id = c.ai_job_id \
             WHERE c.id = ?1 AND j.id = ?2 AND j.kind = 'polish' AND c.document_id = j.document_id \
             AND c.status = 'pending' AND c.original_text = c.revised_text AND trim(c.original_text) != '')",
            params![candidate_id, input.id], |row| row.get(0),
        ).map_err(|error| format!("无法验证零修改润色结果：{error}"))? };
        if !valid {
            return Err("完成且无需修改的结果缺少有效原文候选".to_string());
        }
    }
    let timestamp = now_millis()?;
    let changed = transaction
        .execute(
            "UPDATE ai_jobs SET status = ?5, result_json = ?1, error = NULL, \
             finished_at = ?2 WHERE id = ?3 AND status = 'running' AND attempt_count = ?4
             AND document_id IN (SELECT id FROM public_documents)",
            params![
                result_json,
                timestamp,
                input.id,
                input.attempt_count,
                if no_change {
                    "applied"
                } else {
                    "awaiting_review"
                }
            ],
        )
        .map_err(|error| format!("无法完成 AI 队列任务：{error}"))?;
    if changed != 1 {
        return Err("AI 任务已不处于本次运行状态，结果没有覆盖现有状态".to_string());
    }
    if no_change {
        transaction.execute(
            "UPDATE polish_candidates SET status = 'applied', applied_body = original_body, resolved_at = ?1 WHERE id = ?2",
            params![timestamp, candidate_id],
        ).map_err(|error| format!("无法保存零修改润色完成状态：{error}"))?;
    }
    transaction
        .commit()
        .map_err(|error| format!("无法提交 AI 任务完成状态：{error}"))?;
    get_ai_job(&connection, &input.id)
}

fn fail_ai_job_at(vault_path: &Path, input: &FailAiJobInput) -> Result<AiJob, String> {
    validate_uuid(&input.id, "AI 任务")?;
    if input.attempt_count <= 0 {
        return Err("AI 任务执行代次无效".to_string());
    }
    let error = input.error.trim();
    if error.is_empty() {
        return Err("AI 任务失败原因不能为空".to_string());
    }
    let bounded_error: String = error.chars().take(MAX_ERROR_CHARACTERS).collect();
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_jobs SET status = ?5, error = ?1, finished_at = ?2 \
             WHERE id = ?3 AND status = 'running' AND attempt_count = ?4
             AND document_id IN (SELECT id FROM public_documents)",
            params![
                bounded_error,
                now_millis()?,
                input.id,
                input.attempt_count,
                if input.cancelled { "skipped" } else { "failed" }
            ],
        )
        .map_err(|error| format!("无法记录 AI 任务失败状态：{error}"))?;
    if changed != 1 {
        return Err("AI 任务已不处于本次运行状态".to_string());
    }
    get_ai_job(&connection, &input.id)
}

fn retry_ai_job_at(vault_path: &Path, job_id: &str) -> Result<AiJob, String> {
    validate_uuid(job_id, "AI 任务")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_jobs AS retrying SET status = 'queued', source_content_hash = NULL, \
             source_updated_at = NULL, source_title = NULL, result_json = NULL, error = NULL, \
             started_at = NULL, finished_at = NULL \
             WHERE id = ?1 AND status IN ('failed', 'skipped') \
             AND document_id IN (SELECT id FROM public_documents WHERE status != 'trashed' AND (trim(body) != '' OR json_extract(retrying.options_json,'$.sideDraft') IS NOT NULL)) \
             AND (json_extract(options_json,'$.sideDraft') IS NULL OR EXISTS (SELECT 1 FROM side_drafts s WHERE s.document_id=retrying.document_id AND s.id=json_extract(retrying.options_json,'$.sideDraft.id') AND s.archived_at IS NULL AND s.revision=json_extract(retrying.options_json,'$.sideDraft.revision'))) \
             AND NOT EXISTS ( \
               SELECT 1 FROM ai_jobs active \
               WHERE active.id != retrying.id \
                 AND active.document_id = retrying.document_id \
                 AND active.kind = retrying.kind \
                 AND json_extract(active.options_json,'$.sideDraft.id') IS json_extract(retrying.options_json,'$.sideDraft.id') \
                 AND active.status IN ('queued', 'running', 'awaiting_review') \
             )",
            [job_id],
        )
        .map_err(|error| format!("无法重试 AI 任务：{error}"))?;
    if changed != 1 {
        return Err("只有失败或已跳过、文档仍有效且没有同类活动任务时才能重试".to_string());
    }
    get_ai_job(&connection, job_id)
}

fn skip_ai_job_at(vault_path: &Path, job_id: &str) -> Result<AiJob, String> {
    validate_uuid(job_id, "AI 任务")?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_jobs SET status = 'skipped', error = '用户已跳过此任务。', finished_at = ?1 \
             WHERE id = ?2 AND status IN ('queued', 'failed') AND document_id IN (SELECT id FROM public_documents)",
            params![now_millis()?, job_id],
        )
        .map_err(|error| format!("无法跳过 AI 任务：{error}"))?;
    if changed != 1 {
        return Err("运行中或已经完成的 AI 任务不能直接跳过".to_string());
    }
    get_ai_job(&connection, job_id)
}

fn resolve_ai_job_at(vault_path: &Path, input: &ResolveAiJobInput) -> Result<AiJob, String> {
    validate_uuid(&input.id, "AI 任务")?;
    if !matches!(input.outcome.as_str(), "applied" | "rejected") {
        return Err("AI 任务处理结果无效".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = open_database(vault_path)?;
    let changed = connection
        .execute(
            "UPDATE ai_jobs SET status = ?1, finished_at = ?2 \
             WHERE id = ?3 AND status = 'awaiting_review' AND (json_extract(options_json,'$.sideDraft') IS NULL OR ?1='rejected')
             AND document_id IN (SELECT id FROM public_documents)",
            params![input.outcome, now_millis()?, input.id],
        )
        .map_err(|error| format!("无法记录 AI 任务处理结果：{error}"))?;
    if changed != 1 {
        return Err("只有待确认的 AI 结果可以标记为已应用或已拒绝".to_string());
    }
    get_ai_job(&connection, &input.id)
}

fn apply_ai_title_job_at(
    vault_path: &Path,
    input: &ApplyAiTitleJobInput,
) -> Result<StoredDocument, String> {
    validate_uuid(&input.job_id, "AI 任务")?;
    let title = validate_ai_title(&input.title)?;
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始应用队列标题事务：{error}"))?;
    let state: Option<QueuedTitleApplyState> = transaction
            .query_row(
                "SELECT j.document_id, j.kind, j.status, j.source_content_hash, j.source_title, \
                 d.content_hash, d.title, d.updated_at FROM ai_jobs j \
                 JOIN public_documents d ON d.id = j.document_id WHERE j.id = ?1 AND d.status != 'trashed' AND json_extract(j.options_json,'$.sideDraft') IS NULL",
                [&input.job_id],
                |row| Ok(QueuedTitleApplyState {
                    document_id: row.get(0)?,
                    kind: row.get(1)?,
                    status: row.get(2)?,
                    source_content_hash: row.get(3)?,
                    source_title: row.get(4)?,
                    current_content_hash: row.get(5)?,
                    current_title: row.get(6)?,
                    updated_at: row.get(7)?,
                }),
            )
            .optional()
            .map_err(|error| format!("无法验证队列标题候选：{error}"))?;
    let Some(state) = state else {
        return Err("队列标题候选或目标文档不存在".to_string());
    };
    if state.kind != "title" || state.status != "awaiting_review" {
        return Err("该任务不是可应用的标题候选".to_string());
    }
    if !input.force
        && (state.source_content_hash.as_deref() != Some(state.current_content_hash.as_str())
            || state.source_title.as_deref() != Some(state.current_title.as_str()))
    {
        return Err("正文或标题在候选生成后已经变化，旧标题建议不能覆盖新状态".to_string());
    }
    let timestamp = now_millis()?.max(state.updated_at.saturating_add(1));
    if state.current_title != title {
        insert_title_revision(
            &transaction,
            &state.document_id,
            if input.force {
                "before_forced_ai_title"
            } else {
                "before_ai_title"
            },
            timestamp,
        )?;
    }
    transaction
        .execute(
            "UPDATE documents SET title = ?1, title_origin = 'ai', title_locked = 0, \
                 updated_at = ?2 WHERE id = ?3",
            params![title, timestamp, state.document_id],
        )
        .map_err(|error| format!("无法应用队列标题：{error}"))?;
    transaction
        .execute(
            "UPDATE ai_jobs SET status = 'applied', finished_at = ?1 \
             WHERE id = ?2 AND status = 'awaiting_review'",
            params![timestamp, input.job_id],
        )
        .map_err(|error| format!("无法记录队列标题应用状态：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交队列标题：{error}"))?;
    get_document(&connection, &state.document_id)
}

#[tauri::command]
pub async fn list_ai_queue(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiQueueSnapshot, String> {
    crate::diagnostics::blocking_request(window, "list_ai_queue", diagnostic, move |root| {
        list_ai_queue_at(&root)
    })
    .await
}

#[tauri::command]
pub async fn delete_ai_queue_history(
    window: WebviewWindow,
    input: DeleteAiQueueHistoryInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DeleteAiQueueHistoryReceipt, String> {
    let library_id = crate::storage::bound_library_id(&window)?;
    let worker_window = window.clone();
    crate::diagnostics::blocking_request(
        window,
        "delete_ai_queue_history",
        diagnostic,
        move |root| {
            let tasks = worker_window.state::<crate::ai::AiTaskRegistry>();
            tasks.with_deleted_queue_tasks(&library_id, &input.job_ids, || {
                delete_ai_queue_history_at(&root, &input)
            })
        },
    )
    .await
}

#[tauri::command]
pub async fn enqueue_ai_jobs(
    window: WebviewWindow,
    input: EnqueueAiJobsInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<EnqueueAiJobsReceipt, String> {
    let binding = window.state::<crate::library_registry::LibraryRegistry>().context_for_window(window.label())?;
    for task in &input.tasks {
        if side::target(&task.options)?.is_some_and(|target| target.library_id != binding.library_id) {
            return Err("侧稿任务来自其他想法库".into());
        }
    }
    crate::diagnostics::blocking_request(window, "enqueue_ai_jobs", diagnostic, move |root| {
        if Path::new(&binding.library_path) != root {return Err("当前窗口已切换想法库".into());}
        enqueue_ai_jobs_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn set_ai_queue_paused(
    window: WebviewWindow,
    input: SetAiQueuePausedInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiQueueSnapshot, String> {
    crate::diagnostics::blocking_request(window, "set_ai_queue_paused", diagnostic, move |root| {
        set_ai_queue_paused_at(&root, input.paused)
    })
    .await
}

#[tauri::command]
pub async fn release_ai_batch(
    window: WebviewWindow,
    input: AiBatchIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiQueueSnapshot, String> {
    crate::diagnostics::blocking_request(window, "release_ai_batch", diagnostic, move |root| {
        release_ai_batch_at(&root, &input.batch_id)
    })
    .await
}

#[tauri::command]
pub async fn recover_interrupted_ai_jobs(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<usize, String> {
    let library_id = crate::storage::bound_library_id(&window)?;
    let worker_window = window.clone();
    crate::diagnostics::blocking_request(
        window,
        "recover_interrupted_ai_jobs",
        diagnostic,
        move |root| {
            let recovery = worker_window.state::<AiQueueRecoveryState>();
            recovery.recover_once_at(&library_id, &root)
        },
    )
    .await
}

#[tauri::command]
pub async fn claim_next_ai_job(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<Option<BoundClaimedAiJob>, String> {
    let binding = window.state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    crate::diagnostics::blocking_request(window, "claim_next_ai_job", diagnostic, move |root| {
        if root != Path::new(&binding.library_path) {
            return Err("当前窗口已经切换想法库，请重新领取任务".into());
        }
        Ok(claim_next_ai_job_at(&root)?.map(|claim| BoundClaimedAiJob {
            library_id: binding.library_id, claim,
        }))
    })
    .await
}

#[tauri::command]
pub async fn complete_ai_job(
    window: WebviewWindow,
    input: CompleteAiJobInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiJob, String> {
    crate::diagnostics::blocking_request(window, "complete_ai_job", diagnostic, move |root| {
        complete_ai_job_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn fail_ai_job(
    window: WebviewWindow,
    input: FailAiJobInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiJob, String> {
    crate::diagnostics::blocking_request(window, "fail_ai_job", diagnostic, move |root| {
        fail_ai_job_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn retry_ai_job(
    window: WebviewWindow,
    input: AiJobIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiJob, String> {
    crate::diagnostics::blocking_request(window, "retry_ai_job", diagnostic, move |root| {
        retry_ai_job_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn skip_ai_job(
    window: WebviewWindow,
    input: AiJobIdInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiJob, String> {
    crate::diagnostics::blocking_request(window, "skip_ai_job", diagnostic, move |root| {
        skip_ai_job_at(&root, &input.id)
    })
    .await
}

#[tauri::command]
pub async fn resolve_ai_job(
    window: WebviewWindow,
    input: ResolveAiJobInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<AiJob, String> {
    crate::diagnostics::blocking_request(window, "resolve_ai_job", diagnostic, move |root| {
        resolve_ai_job_at(&root, &input)
    })
    .await
}

#[tauri::command]
pub async fn apply_ai_title_job(
    window: WebviewWindow,
    input: ApplyAiTitleJobInput,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<StoredDocument, String> {
    crate::diagnostics::blocking_request(window, "apply_ai_title_job", diagnostic, move |root| {
        apply_ai_title_job_at(&root, &input)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::TempDir;

    fn task(kind: &str, model: &str) -> AiJobTaskInput {
        AiJobTaskInput {
            kind: kind.to_string(),
            provider: "ollama".to_string(),
            model: model.to_string(),
            options: if kind == "polish" {
                json!({"strength": "light", "personalPrompt": ""})
            } else {
                json!({})
            },
        }
    }

    #[test]
    #[ignore = "creates a retained isolated library for explicit M16 native acceptance"]
    fn prepare_m16_native_queue_library() {
        let directory = tempfile::Builder::new()
            .prefix("ThoughtRail-M16-")
            .tempdir()
            .unwrap()
            .keep();
        let root = directory.join("队列与回收验收.idea-vault");
        for status in [
            "queued",
            "awaiting_review",
            "applied",
            "failed",
            "rejected",
            "skipped",
        ] {
            let doc = crate::storage::create_document_at(&root, &format!("{status} 独立验收正文"))
                .unwrap();
            enqueue_ai_jobs_at(
                &root,
                &EnqueueAiJobsInput {
                    document_ids: vec![doc.id.clone()],
                    tasks: vec![task("title", "native-fixture")],
                    source: "manual".into(),
                    execution_mode: "continuous".into(),
                },
            )
            .unwrap();
            let db = open_database(&root).unwrap();
            db.execute("UPDATE ai_jobs SET status = ?1, attempt_count = 1, result_json = ?2, error = ?3 WHERE document_id = ?4", params![status, r#"{"candidate":"原生验收候选"}"#, if status == "failed" { Some("测试失败详情") } else { None }, doc.id]).unwrap();
            db.execute("UPDATE documents SET title = ?1, title_origin = ?2, blank_draft_recyclable = 0, draft_closed = 1 WHERE id = ?3", params![format!("{status} 任务样本"), if status == "applied" { "ai" } else { "manual" }, doc.id]).unwrap();
        }
        for body in ["", "回收站普通正文"] {
            let doc = crate::storage::create_document_at(&root, body).unwrap();
            open_database(&root).unwrap().execute("UPDATE documents SET status = 'trashed', trashed_at = 1, draft_visible = 1, blank_draft_recyclable = 0, draft_closed = 1 WHERE id = ?1", [&doc.id]).unwrap();
        }
        set_ai_queue_paused_at(&root, true).unwrap();
        println!("M16_NATIVE_LIBRARY={}", root.display());
    }

    #[test]
    fn unchanged_polish_completes_without_mutating_body_and_requires_a_real_candidate() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "保持原文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id.clone()],
                tasks: vec![task("polish", "test")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        let claimed = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        let candidate_id = Uuid::now_v7().to_string();
        let input = CompleteAiJobInput {
            id: claimed.job.id.clone(),
            attempt_count: claimed.job.attempt_count,
            result: json!({"candidateId": candidate_id, "noChange": true}),
        };
        assert!(complete_ai_job_at(directory.path(), &input).is_err());
        let connection = open_database(directory.path()).unwrap();
        connection.execute(
            "INSERT INTO polish_candidates (id, document_id, created_at, status, original_body, original_text, revised_text, \
             selection_start, selection_end, summary, confidence, provider, model, polish_strength, elapsed_ms, ai_job_id) \
             VALUES (?1, ?2, 1, 'pending', ?3, ?3, ?3, 0, 4, '无需修改', 1, 'ollama', 'test', 'light', 1, ?4)",
            params![candidate_id, document.id, "保持原文", claimed.job.id],
        ).unwrap();
        let result = complete_ai_job_at(directory.path(), &input).unwrap();
        assert_eq!(result.status, "applied");
        assert_eq!(
            serde_json::to_value(get_document(&connection, &document.id).unwrap()).unwrap()["body"],
            "保持原文"
        );
        let candidate_status: String = connection
            .query_row(
                "SELECT status FROM polish_candidates WHERE id = ?1",
                [&candidate_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(candidate_status, "applied");
        assert!(complete_ai_job_at(directory.path(), &input).is_err());
    }

    #[test]
    fn explicit_cancellation_preserves_attempt_guard_and_can_retry() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "取消测试").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![task("title", "test")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        let first = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        let input = FailAiJobInput {
            id: first.job.id.clone(),
            attempt_count: first.job.attempt_count,
            error: "用户取消".to_string(),
            cancelled: true,
        };
        assert_eq!(
            fail_ai_job_at(directory.path(), &input).unwrap().status,
            "skipped"
        );
        retry_ai_job_at(directory.path(), &first.job.id).unwrap();
        let second = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert!(fail_ai_job_at(directory.path(), &input).is_err());
        assert_eq!(second.job.attempt_count, first.job.attempt_count + 1);
    }

    #[test]
    fn private_deposit_removes_running_and_waiting_tasks_from_every_queue_entry() {
        let directory = TempDir::new().unwrap();
        let root = directory.path();
        let first = crate::storage::create_document_at(root, "合成私密队列样本").unwrap();
        let second = crate::storage::create_document_at(root, "合成普通队列样本").unwrap();
        let mut input = EnqueueAiJobsInput {
            document_ids: vec![first.id.clone()],
            tasks: vec![task("title","fixture"), task("polish","fixture")],
            source: "manual".into(), execution_mode: "continuous".into(),
        };
        enqueue_ai_jobs_at(root, &input).unwrap();
        let claimed = claim_next_ai_job_at(root).unwrap().unwrap().job;
        let mut db = open_database(root).unwrap();
        let tx = db.transaction().unwrap();
        tx.execute("INSERT INTO private_documents VALUES (?1,1)", [&first.id]).unwrap();
        on_document_hidden(&tx, &first.id).unwrap();
        tx.commit().unwrap();
        assert!(list_ai_queue_at(root).unwrap().jobs.is_empty());
        assert!(claim_next_ai_job_at(root).unwrap().is_none());
        assert!(get_ai_job(&db,&claimed.id).is_err());
        assert!(retry_ai_job_at(root,&claimed.id).is_err());
        assert!(complete_ai_job_at(root, &CompleteAiJobInput {
            id: claimed.id, attempt_count: 1, result: json!({"candidate":"合成过期结果"}),
        }).is_err());
        assert!(enqueue_ai_jobs_at(root, &input).is_err());
        input.document_ids.push(second.id.clone());
        assert_eq!(enqueue_ai_jobs_at(root, &input).unwrap().created_job_count, 2);
        assert!(list_ai_queue_at(root).unwrap().jobs.iter().all(|j|j.document_id==second.id));
        db.execute("DELETE FROM private_documents WHERE document_id=?1", [&first.id]).unwrap();
        assert!(list_ai_queue_at(root).unwrap().jobs.iter()
            .filter(|j|j.document_id==first.id).all(|j|j.status=="skipped"));
    }

    #[test]
    fn preserves_document_first_task_order_and_skips_active_duplicates() {
        let directory = TempDir::new().unwrap();
        let first = crate::storage::create_document_at(directory.path(), "第一篇正文").unwrap();
        let second = crate::storage::create_document_at(directory.path(), "第二篇正文").unwrap();
        let input = EnqueueAiJobsInput {
            document_ids: vec![first.id.clone(), second.id.clone()],
            tasks: vec![
                task("organization", "tags:4b"),
                task("title", "title:4b"),
                task("polish", "polish:9b"),
            ],
            source: "manual".to_string(),
            execution_mode: "continuous".to_string(),
        };
        let receipt = enqueue_ai_jobs_at(directory.path(), &input).unwrap();
        assert_eq!(receipt.created_job_count, 6);
        let duplicate = enqueue_ai_jobs_at(directory.path(), &input).unwrap();
        assert_eq!(duplicate.created_job_count, 0);
        assert_eq!(duplicate.duplicate_job_count, 6);

        let expected = [
            (&first.id, "title"),
            (&first.id, "polish"),
            (&first.id, "organization"),
            (&second.id, "title"),
            (&second.id, "polish"),
            (&second.id, "organization"),
        ];
        for (document_id, kind) in expected {
            let claimed = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
            assert_eq!(&claimed.job.document_id, document_id);
            assert_eq!(claimed.job.kind, kind);
            complete_ai_job_at(
                directory.path(),
                &CompleteAiJobInput {
                    attempt_count: claimed.job.attempt_count,
                    id: claimed.job.id,
                    result: json!({"ok": true}),
                },
            )
            .unwrap();
        }
        assert!(claim_next_ai_job_at(directory.path()).unwrap().is_none());
        assert_eq!(
            list_ai_queue_at(directory.path())
                .unwrap()
                .jobs
                .iter()
                .filter(|job| job.status == "awaiting_review")
                .count(),
            6
        );
    }

    #[test]
    fn snapshots_supported_cloud_providers_and_rejects_unknown_ones() {
        let directory = TempDir::new().unwrap();
        let document =
            crate::storage::create_document_at(directory.path(), "云端队列正文").unwrap();
        let mut openai = task("title", "gpt-5-mini");
        openai.provider = "openai".to_string();
        let mut claude = task("polish", "claude-sonnet-4-5");
        claude.provider = "claude".to_string();
        let mut gemini = task("organization", "gemini-2.5-flash");
        gemini.provider = "gemini".to_string();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id.clone()],
                tasks: vec![openai, claude, gemini],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        let providers = list_ai_queue_at(directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .map(|job| job.provider)
            .collect::<Vec<_>>();
        assert_eq!(providers, vec!["openai", "claude", "gemini"]);

        let mut unknown = task("title", "model");
        unknown.provider = "unknown".to_string();
        let error = enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![unknown],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap_err();
        assert!(error.contains("提供器无效"));
    }

    #[test]
    fn review_gated_batch_waits_for_resolution_and_can_release_remaining_jobs() {
        let directory = TempDir::new().unwrap();
        let document =
            crate::storage::create_document_at(directory.path(), "逐步确认正文").unwrap();
        let receipt = enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![
                    task("organization", "tags:4b"),
                    task("title", "title:4b"),
                    task("polish", "polish:9b"),
                ],
                source: "manual".to_string(),
                execution_mode: "review_gated".to_string(),
            },
        )
        .unwrap();
        let first = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(first.job.kind, "polish");
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: first.job.attempt_count,
                id: first.job.id.clone(),
                result: json!({"candidateId": "candidate"}),
            },
        )
        .unwrap();
        assert!(claim_next_ai_job_at(directory.path()).unwrap().is_none());
        resolve_ai_job_at(
            directory.path(),
            &ResolveAiJobInput {
                id: first.job.id,
                outcome: "rejected".to_string(),
            },
        )
        .unwrap();
        let second = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(second.job.kind, "title");
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: second.job.attempt_count,
                id: second.job.id,
                result: json!({"candidate": {"title": "标题"}}),
            },
        )
        .unwrap();
        assert!(claim_next_ai_job_at(directory.path()).unwrap().is_none());
        release_ai_batch_at(directory.path(), receipt.batch_id.as_deref().unwrap()).unwrap();
        let third = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(third.job.kind, "organization");
        assert_eq!(third.job.batch_execution_mode, "continuous");
    }

    #[test]
    fn review_gated_batch_continues_other_documents_while_one_waits_for_review() {
        let directory = TempDir::new().unwrap();
        let first_document =
            crate::storage::create_document_at(directory.path(), "第一篇正文").unwrap();
        let second_document =
            crate::storage::create_document_at(directory.path(), "第二篇正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![first_document.id.clone(), second_document.id.clone()],
                tasks: vec![
                    task("polish", "polish:9b"),
                    task("title", "title:4b"),
                    task("organization", "tags:4b"),
                ],
                source: "manual".to_string(),
                execution_mode: "review_gated".to_string(),
            },
        )
        .unwrap();

        let first_polish = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(first_polish.job.document_id, first_document.id);
        assert_eq!(first_polish.job.kind, "polish");
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: first_polish.job.attempt_count,
                id: first_polish.job.id.clone(),
                result: json!({"candidateId": "first-candidate"}),
            },
        )
        .unwrap();

        let second_polish = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(second_polish.job.document_id, second_document.id);
        assert_eq!(second_polish.job.kind, "polish");
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: second_polish.job.attempt_count,
                id: second_polish.job.id,
                result: json!({"candidateId": "second-candidate"}),
            },
        )
        .unwrap();

        assert!(claim_next_ai_job_at(directory.path()).unwrap().is_none());
        resolve_ai_job_at(
            directory.path(),
            &ResolveAiJobInput {
                id: first_polish.job.id,
                outcome: "rejected".to_string(),
            },
        )
        .unwrap();
        let first_title = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(first_title.job.document_id, first_document.id);
        assert_eq!(first_title.job.kind, "title");
    }

    #[test]
    fn pause_recovery_retry_and_skip_keep_truthful_states() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![task("title", "title:4b"), task("polish", "polish:9b")],
                source: "import".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        set_ai_queue_paused_at(directory.path(), true).unwrap();
        assert!(claim_next_ai_job_at(directory.path()).unwrap().is_none());
        set_ai_queue_paused_at(directory.path(), false).unwrap();
        let running = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(recover_interrupted_ai_jobs_at(directory.path()).unwrap(), 1);
        let failed = list_ai_queue_at(directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .find(|job| job.id == running.job.id)
            .unwrap();
        assert_eq!(failed.status, "failed");
        assert!(failed.error.unwrap().contains("中断"));
        retry_ai_job_at(directory.path(), &failed.id).unwrap();
        let retried = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        fail_ai_job_at(
            directory.path(),
            &FailAiJobInput {
                cancelled: false,
                attempt_count: retried.job.attempt_count,
                id: retried.job.id.clone(),
                error: "模型暂不可用".to_string(),
            },
        )
        .unwrap();
        let skipped = skip_ai_job_at(directory.path(), &retried.job.id).unwrap();
        assert_eq!(skipped.status, "skipped");
        let next = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(next.job.kind, "polish");
    }

    #[test]
    fn stale_attempt_cannot_complete_or_fail_a_retried_job() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![task("title", "title:4b")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();

        let first = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        fail_ai_job_at(
            directory.path(),
            &FailAiJobInput {
                cancelled: false,
                id: first.job.id.clone(),
                attempt_count: first.job.attempt_count,
                error: "第一次执行中断".to_string(),
            },
        )
        .unwrap();
        retry_ai_job_at(directory.path(), &first.job.id).unwrap();
        let second = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        assert_eq!(second.job.id, first.job.id);
        assert_eq!(second.job.attempt_count, first.job.attempt_count + 1);

        let stale_complete = complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                id: first.job.id.clone(),
                attempt_count: first.job.attempt_count,
                result: json!({"candidate": {"title": "过期结果"}}),
            },
        )
        .unwrap_err();
        assert!(stale_complete.contains("本次运行状态"));
        let stale_failure = fail_ai_job_at(
            directory.path(),
            &FailAiJobInput {
                cancelled: false,
                id: first.job.id.clone(),
                attempt_count: first.job.attempt_count,
                error: "过期失败".to_string(),
            },
        )
        .unwrap_err();
        assert!(stale_failure.contains("本次运行状态"));

        let still_running = list_ai_queue_at(directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .find(|job| job.id == second.job.id)
            .unwrap();
        assert_eq!(still_running.status, "running");
        assert_eq!(still_running.attempt_count, second.job.attempt_count);
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                id: second.job.id,
                attempt_count: second.job.attempt_count,
                result: json!({"candidate": {"title": "当前结果"}}),
            },
        )
        .unwrap();
    }

    #[test]
    fn retry_rejects_another_active_job_of_the_same_document_and_kind() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "正文").unwrap();
        let input = EnqueueAiJobsInput {
            document_ids: vec![document.id],
            tasks: vec![task("title", "title:4b")],
            source: "manual".to_string(),
            execution_mode: "continuous".to_string(),
        };
        enqueue_ai_jobs_at(directory.path(), &input).unwrap();
        let failed = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        fail_ai_job_at(
            directory.path(),
            &FailAiJobInput {
                cancelled: false,
                id: failed.job.id.clone(),
                attempt_count: failed.job.attempt_count,
                error: "首次失败".to_string(),
            },
        )
        .unwrap();
        assert_eq!(
            enqueue_ai_jobs_at(directory.path(), &input)
                .unwrap()
                .created_job_count,
            1
        );

        let error = retry_ai_job_at(directory.path(), &failed.job.id).unwrap_err();
        assert!(error.contains("没有同类活动任务"));
        let jobs = list_ai_queue_at(directory.path()).unwrap().jobs;
        assert_eq!(
            jobs.iter()
                .filter(|job| {
                    job.kind == "title"
                        && matches!(
                            job.status.as_str(),
                            "queued" | "running" | "awaiting_review"
                        )
                })
                .count(),
            1
        );
        assert_eq!(
            jobs.iter()
                .find(|job| job.id == failed.job.id)
                .unwrap()
                .status,
            "failed"
        );
    }

    #[test]
    fn process_recovery_is_shared_by_same_library_and_isolated_between_libraries() {
        const LIBRARY_A: &str = "018f0000-0000-7000-8000-000000000101";
        const LIBRARY_B: &str = "018f0000-0000-7000-8000-000000000102";
        let directory = TempDir::new().unwrap();
        let other_directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id],
                tasks: vec![task("title", "title:4b")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();

        let recovery = AiQueueRecoveryState::default();
        assert_eq!(
            recovery
                .recover_once_at(LIBRARY_A, directory.path())
                .unwrap(),
            0
        );
        let running = claim_next_ai_job_at(directory.path()).unwrap().unwrap();

        assert_eq!(
            recovery
                .recover_once_at(LIBRARY_A, directory.path())
                .unwrap(),
            0
        );
        let stored = list_ai_queue_at(directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .find(|job| job.id == running.job.id)
            .unwrap();
        assert_eq!(stored.status, "running");

        let other_document =
            crate::storage::create_document_at(other_directory.path(), "另一库正文").unwrap();
        enqueue_ai_jobs_at(
            other_directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![other_document.id],
                tasks: vec![task("title", "title:4b")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        let other_running = claim_next_ai_job_at(other_directory.path())
            .unwrap()
            .unwrap();
        let first_library_gate = recovery.gate_for_library(LIBRARY_A).unwrap();
        let _held_first_library_recovery = first_library_gate.lock().unwrap();
        assert_eq!(
            recovery
                .recover_once_at(LIBRARY_B, other_directory.path())
                .unwrap(),
            1
        );
        let other_stored = list_ai_queue_at(other_directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .find(|job| job.id == other_running.job.id)
            .unwrap();
        assert_eq!(other_stored.status, "failed");
    }

    #[test]
    fn identical_job_uuid_updates_only_the_selected_library_queue() {
        let first_directory = TempDir::new().unwrap();
        let second_directory = TempDir::new().unwrap();
        let first_document =
            crate::storage::create_document_at(first_directory.path(), "第一库正文").unwrap();
        let second_document =
            crate::storage::create_document_at(second_directory.path(), "第二库正文").unwrap();
        for (path, document_id) in [
            (first_directory.path(), first_document.id),
            (second_directory.path(), second_document.id),
        ] {
            enqueue_ai_jobs_at(
                path,
                &EnqueueAiJobsInput {
                    document_ids: vec![document_id],
                    tasks: vec![task("title", "title:4b")],
                    source: "manual".to_string(),
                    execution_mode: "continuous".to_string(),
                },
            )
            .unwrap();
        }
        let first_id = list_ai_queue_at(first_directory.path()).unwrap().jobs[0]
            .id
            .clone();
        let second_id = list_ai_queue_at(second_directory.path()).unwrap().jobs[0]
            .id
            .clone();
        open_database(second_directory.path())
            .unwrap()
            .execute(
                "UPDATE ai_jobs SET id = ?1 WHERE id = ?2",
                params![first_id, second_id],
            )
            .unwrap();

        let first_claim = claim_next_ai_job_at(first_directory.path())
            .unwrap()
            .unwrap();
        let second_claim = claim_next_ai_job_at(second_directory.path())
            .unwrap()
            .unwrap();
        assert_eq!(first_claim.job.id, second_claim.job.id);
        complete_ai_job_at(
            first_directory.path(),
            &CompleteAiJobInput {
                id: first_claim.job.id.clone(),
                attempt_count: first_claim.job.attempt_count,
                result: serde_json::json!({"title": "第一库标题"}),
            },
        )
        .unwrap();
        fail_ai_job_at(
            second_directory.path(),
            &FailAiJobInput {
                cancelled: false,
                id: second_claim.job.id.clone(),
                attempt_count: second_claim.job.attempt_count,
                error: "第二库独立失败".to_string(),
            },
        )
        .unwrap();

        let first_job = list_ai_queue_at(first_directory.path()).unwrap().jobs[0].clone();
        let second_job = list_ai_queue_at(second_directory.path()).unwrap().jobs[0].clone();
        assert_eq!(first_job.id, second_job.id);
        assert_eq!(first_job.status, "awaiting_review");
        assert!(first_job.error.is_none());
        assert_eq!(second_job.status, "failed");
        assert_eq!(second_job.error.as_deref(), Some("第二库独立失败"));
    }

    #[test]
    fn queued_title_apply_rejects_changed_source_and_resolves_atomically() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "最初正文").unwrap();
        let enqueue = || EnqueueAiJobsInput {
            document_ids: vec![document.id.clone()],
            tasks: vec![task("title", "title:4b")],
            source: "manual".to_string(),
            execution_mode: "continuous".to_string(),
        };
        enqueue_ai_jobs_at(directory.path(), &enqueue()).unwrap();
        let first = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: first.job.attempt_count,
                id: first.job.id.clone(),
                result: json!({"candidate": {"title": "旧建议"}}),
            },
        )
        .unwrap();
        let connection = open_database(directory.path()).unwrap();
        connection
            .execute(
                "UPDATE documents SET body = '后来正文', content_hash = 'changed', \
                 updated_at = updated_at + 1 WHERE id = ?1",
                [&document.id],
            )
            .unwrap();
        let error = apply_ai_title_job_at(
            directory.path(),
            &ApplyAiTitleJobInput {
                job_id: first.job.id,
                title: "不能覆盖".to_string(),
                force: false,
            },
        )
        .unwrap_err();
        assert!(error.contains("已经变化"));

        apply_ai_title_job_at(
            directory.path(),
            &ApplyAiTitleJobInput {
                job_id: list_ai_queue_at(directory.path()).unwrap().jobs[0]
                    .id
                    .clone(),
                title: "强制标题".to_string(),
                force: true,
            },
        )
        .unwrap();
        enqueue_ai_jobs_at(directory.path(), &enqueue()).unwrap();
        let second = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                attempt_count: second.job.attempt_count,
                id: second.job.id.clone(),
                result: json!({"candidate": {"title": "新标题"}}),
            },
        )
        .unwrap();
        apply_ai_title_job_at(
            directory.path(),
            &ApplyAiTitleJobInput {
                job_id: second.job.id.clone(),
                title: "新标题".to_string(),
                force: false,
            },
        )
        .unwrap();
        let connection = open_database(directory.path()).unwrap();
        let applied_title: String = connection
            .query_row(
                "SELECT title FROM documents WHERE id = ?1",
                [&document.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(applied_title, "新标题");
        let resolved = list_ai_queue_at(directory.path())
            .unwrap()
            .jobs
            .into_iter()
            .find(|job| job.id == second.job.id)
            .unwrap();
        assert_eq!(resolved.status, "applied");
    }

    #[test]
    fn applying_same_queued_title_keeps_the_temporary_session_and_protects_the_draft() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id.clone()],
                tasks: vec![task("title", "title:4b")],
                source: "manual".into(),
                execution_mode: "continuous".into(),
            },
        )
        .unwrap();
        let claimed = claim_next_ai_job_at(directory.path()).unwrap().unwrap();
        let title: String = open_database(directory.path())
            .unwrap()
            .query_row(
                "SELECT title FROM documents WHERE id = ?1",
                [&document.id],
                |row| row.get(0),
            )
            .unwrap();
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                id: claimed.job.id.clone(),
                attempt_count: claimed.job.attempt_count,
                result: json!({"candidate": {"title": title}}),
            },
        )
        .unwrap();
        apply_ai_title_job_at(
            directory.path(),
            &ApplyAiTitleJobInput {
                job_id: claimed.job.id,
                title,
                force: false,
            },
        )
        .unwrap();
        let state: (bool, bool, String) = open_database(directory.path())
            .unwrap()
            .query_row(
                "SELECT blank_draft_recyclable = 1 AND draft_closed = 0,
                        cleanup_protected = 1 AND draft_visible = 1, title_origin FROM documents WHERE id = ?1",
                [&document.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .unwrap();
        assert_eq!(state, (true, true, "ai".into()));
    }

    #[test]
    fn deletion_accepts_every_status_blocks_late_writes_and_releases_following_tasks() {
        for status in [
            "queued",
            "running",
            "awaiting_review",
            "applied",
            "failed",
            "rejected",
            "skipped",
        ] {
            let directory = TempDir::new().unwrap();
            let document =
                crate::storage::create_document_at(directory.path(), "删除验收正文").unwrap();
            enqueue_ai_jobs_at(
                directory.path(),
                &EnqueueAiJobsInput {
                    document_ids: vec![document.id.clone()],
                    tasks: vec![task("polish", "test"), task("title", "test")],
                    source: "manual".into(),
                    execution_mode: "review_gated".into(),
                },
            )
            .unwrap();
            let jobs = list_ai_queue_at(directory.path()).unwrap().jobs;
            let job = jobs.iter().find(|job| job.kind == "polish").unwrap();
            let db = open_database(directory.path()).unwrap();
            db.execute(
                "UPDATE ai_jobs SET status = ?1, attempt_count = 1 WHERE id = ?2",
                params![status, job.id],
            )
            .unwrap();
            delete_ai_queue_history_at(
                directory.path(),
                &DeleteAiQueueHistoryInput {
                    job_ids: vec![job.id.clone()],
                },
            )
            .unwrap();
            assert!(complete_ai_job_at(
                directory.path(),
                &CompleteAiJobInput {
                    id: job.id.clone(),
                    attempt_count: 1,
                    result: json!({"candidate":"late"})
                }
            )
            .is_err());
            assert!(fail_ai_job_at(
                directory.path(),
                &FailAiJobInput {
                    id: job.id.clone(),
                    attempt_count: 1,
                    cancelled: false,
                    error: "迟到失败".into()
                }
            )
            .is_err());
            assert_eq!(
                claim_next_ai_job_at(directory.path())
                    .unwrap()
                    .unwrap()
                    .job
                    .kind,
                "title"
            );
            assert_eq!(
                db.query_row(
                    "SELECT body FROM documents WHERE id = ?1",
                    [&document.id],
                    |row| row.get::<_, String>(0)
                )
                .unwrap(),
                "删除验收正文"
            );
        }
    }

    #[test]
    fn delete_and_apply_race_keeps_any_committed_title_and_history() {
        let directory = TempDir::new().unwrap();
        let document =
            crate::storage::create_document_at(directory.path(), "标题并发验收").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id.clone()],
                tasks: vec![task("title", "test")],
                source: "manual".into(),
                execution_mode: "continuous".into(),
            },
        )
        .unwrap();
        let job = claim_next_ai_job_at(directory.path()).unwrap().unwrap().job;
        complete_ai_job_at(
            directory.path(),
            &CompleteAiJobInput {
                id: job.id.clone(),
                attempt_count: job.attempt_count,
                result: json!({"candidate":{"title":"已应用标题"}}),
            },
        )
        .unwrap();
        let barrier = Arc::new(std::sync::Barrier::new(3));
        let (path, id, gate) = (
            directory.path().to_path_buf(),
            job.id.clone(),
            barrier.clone(),
        );
        let apply = std::thread::spawn(move || {
            gate.wait();
            apply_ai_title_job_at(
                &path,
                &ApplyAiTitleJobInput {
                    job_id: id,
                    title: "已应用标题".into(),
                    force: false,
                },
            )
        });
        let (path, id, gate) = (
            directory.path().to_path_buf(),
            job.id.clone(),
            barrier.clone(),
        );
        let delete = std::thread::spawn(move || {
            gate.wait();
            delete_ai_queue_history_at(&path, &DeleteAiQueueHistoryInput { job_ids: vec![id] })
        });
        barrier.wait();
        let applied = apply.join().unwrap().is_ok();
        delete.join().unwrap().unwrap();
        let db = open_database(directory.path()).unwrap();
        let after: (String, String) = db
            .query_row(
                "SELECT title,body FROM documents WHERE id = ?1",
                [&document.id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(after.1, "标题并发验收");
        let before = serde_json::to_value(&document).unwrap();
        assert_eq!(
            after.0,
            if applied {
                "已应用标题"
            } else {
                before["title"].as_str().unwrap()
            }
        );
        let history: i64 = db
            .query_row(
                "SELECT count(*) FROM title_revisions WHERE document_id = ?1",
                [&document.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(history, i64::from(applied));
        assert!(list_ai_queue_at(directory.path()).unwrap().jobs.is_empty());
    }

    #[test]
    fn deletes_queue_records_atomically_and_discards_unapplied_candidates() {
        let directory = TempDir::new().unwrap();
        let document = crate::storage::create_document_at(directory.path(), "待整理正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![document.id.clone()],
                tasks: vec![task("title", "title:4b"), task("polish", "polish:9b")],
                source: "manual".to_string(),
                execution_mode: "continuous".to_string(),
            },
        )
        .unwrap();
        let jobs = list_ai_queue_at(directory.path()).unwrap().jobs;
        let title_job = jobs.iter().find(|job| job.kind == "title").unwrap();
        let polish_job = jobs.iter().find(|job| job.kind == "polish").unwrap();
        let connection = open_database(directory.path()).unwrap();
        connection
            .execute(
                "UPDATE ai_jobs SET status = 'applied', finished_at = 2 WHERE id = ?1",
                [&title_job.id],
            )
            .unwrap();

        let requested_ids = vec![title_job.id.clone(), polish_job.id.clone()];
        let error = delete_ai_queue_history_at(
            directory.path(),
            &DeleteAiQueueHistoryInput {
                job_ids: vec![title_job.id.clone(), Uuid::now_v7().to_string()],
            },
        )
        .unwrap_err();
        assert!(error.contains("已经不存在"));
        assert_eq!(list_ai_queue_at(directory.path()).unwrap().jobs.len(), 2);

        connection
            .execute(
                "UPDATE ai_jobs SET status = 'awaiting_review', finished_at = 3 WHERE id = ?1",
                [&polish_job.id],
            )
            .unwrap();
        let candidate_id = Uuid::now_v7().to_string();
        connection
            .execute(
                "INSERT INTO polish_candidates (id, document_id, created_at, status, original_body, \
                 original_text, revised_text, selection_start, selection_end, summary, confidence, \
                 provider, model, polish_strength, elapsed_ms, applied_body, resolved_at, ai_job_id) \
                 VALUES (?1, ?2, 3, 'pending', '待整理正文', '待整理正文', '整理正文', 0, 5, \
                 '候选', 0.8, 'ollama', 'polish:9b', 'light', 10, NULL, 3, ?3)",
                params![candidate_id, document.id, polish_job.id],
            )
            .unwrap();

        let receipt = delete_ai_queue_history_at(
            directory.path(),
            &DeleteAiQueueHistoryInput {
                job_ids: requested_ids,
            },
        )
        .unwrap();
        assert_eq!(receipt.deleted_job_count, 2);
        assert_eq!(receipt.deleted_batch_count, 1);
        assert_eq!(receipt.discarded_polish_candidate_count, 1);
        assert!(list_ai_queue_at(directory.path()).unwrap().jobs.is_empty());
        let remaining: i64 = connection
            .query_row(
                "SELECT count(*) FROM polish_candidates WHERE id = ?1",
                [candidate_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
    }

    #[test]
    fn deleting_applied_polish_keeps_candidate_history_and_committed_body() {
        let directory = TempDir::new().unwrap();
        let doc = crate::storage::create_document_at(directory.path(), "已应用的正文").unwrap();
        enqueue_ai_jobs_at(
            directory.path(),
            &EnqueueAiJobsInput {
                document_ids: vec![doc.id.clone()],
                tasks: vec![task("polish", "test")],
                source: "manual".into(),
                execution_mode: "continuous".into(),
            },
        )
        .unwrap();
        let job = list_ai_queue_at(directory.path()).unwrap().jobs.remove(0);
        let db = open_database(directory.path()).unwrap();
        db.execute(
            "UPDATE ai_jobs SET status = 'applied' WHERE id = ?1",
            [&job.id],
        )
        .unwrap();
        db.execute("INSERT INTO polish_candidates (id, document_id, created_at, status, original_body, original_text, revised_text, selection_start, selection_end, summary, confidence, provider, model, polish_strength, elapsed_ms, applied_body, resolved_at, ai_job_id) VALUES (?1, ?2, 1, 'applied', '原文', '原文', '已应用的正文', 0, 2, '已应用', 0.8, 'ollama', 'test', 'light', 10, '已应用的正文', 2, ?3)", params![Uuid::now_v7().to_string(), doc.id, job.id]).unwrap();
        let receipt = delete_ai_queue_history_at(
            directory.path(),
            &DeleteAiQueueHistoryInput {
                job_ids: vec![job.id],
            },
        )
        .unwrap();
        assert_eq!(receipt.discarded_polish_candidate_count, 0);
        let retained: (String, String, Option<String>) = db.query_row("SELECT status, applied_body, ai_job_id FROM polish_candidates WHERE document_id = ?1", [&doc.id], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?))).unwrap();
        assert_eq!(retained, ("applied".into(), "已应用的正文".into(), None));
        assert_eq!(
            db.query_row(
                "SELECT body FROM documents WHERE id = ?1",
                [&doc.id],
                |row| row.get::<_, String>(0)
            )
            .unwrap(),
            "已应用的正文"
        );
    }
}
