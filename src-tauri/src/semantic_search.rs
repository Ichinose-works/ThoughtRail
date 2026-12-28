use reqwest::Client;
use rusqlite::{params, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    net::IpAddr,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, State, WebviewWindow};

mod maintenance;
pub(crate) mod scheduler;
pub(crate) use maintenance::MIGRATION_26;
use maintenance::{automatic_report_at, claim_maintenance_at, record_failure_at};
pub(crate) use scheduler::close_window as close_maintenance_window;

const EMBEDDING_TIMEOUT_SECONDS: u64 = 180;
const EMBEDDING_BATCH_SIZE: usize = 16;
const EMBEDDING_SOURCES_CHANGED: &str = "索引文档范围已变动，请重新读取";
const CHUNK_CHARACTER_LIMIT: usize = 900;
const CHUNK_OVERLAP_CHARACTERS: usize = 120;
const SEARCH_QUERY_CHARACTER_LIMIT: usize = 500;
const SEARCH_RESULT_LIMIT: usize = 100;
const EMBEDDING_INDEX_CORE_VERSION: i64 = 1;
const MAINTENANCE_ERROR_CHARACTER_LIMIT: usize = 2_000;

#[derive(Default)]
pub struct EmbeddingMaintenanceState {
    active_libraries: Mutex<HashSet<(String, PathBuf)>>,
    schedulers: Mutex<HashMap<(String, PathBuf), std::sync::Arc<scheduler::LibraryScheduler>>>,
}

impl EmbeddingMaintenanceState {
    fn try_acquire<'a>(
        &'a self,
        library_id: &str,
        vault_path: &Path,
    ) -> Result<Option<EmbeddingMaintenanceLease<'a>>, String> {
        let mut active = self
            .active_libraries
            .lock()
            .map_err(|_| "语义索引维护状态锁已损坏".to_string())?;
        let key = (library_id.to_string(), vault_path.to_path_buf());
        if active.insert(key.clone()) {
            Ok(Some(EmbeddingMaintenanceLease { state: self, key }))
        } else {
            Ok(None)
        }
    }
}

struct EmbeddingMaintenanceLease<'a> {
    state: &'a EmbeddingMaintenanceState,
    key: (String, PathBuf),
}

impl Drop for EmbeddingMaintenanceLease<'_> {
    fn drop(&mut self) {
        if let Ok(mut active) = self.state.active_libraries.lock() {
            active.remove(&self.key);
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingIndexStatusInput {
    model: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildEmbeddingIndexInput {
    base_url: String,
    model: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyEmbeddingMaintenanceInput {
    base_url: String,
    model: String,
    local_date: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchInput {
    base_url: String,
    model: String,
    query: String,
    limit: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingIndexStatus {
    next_attempt_at: Option<i64>,
    total_document_count: usize,
    indexed_document_count: usize,
    outdated_document_count: usize,
    expected_chunk_count: usize,
    chunk_count: usize,
    stored_chunk_count: usize,
    dimensions: Option<usize>,
    last_indexed_at: Option<i64>,
    stored_models: Vec<String>,
    maintenance_state: String,
    last_checked_local_date: Option<String>,
    last_maintenance_error: Option<String>,
    index_core_version: i64,
    successful_core_version: i64,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EmbeddingIndexReport {
    model: String,
    document_count: usize,
    chunk_count: usize,
    dimensions: usize,
    elapsed_ms: u64,
    deferred: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DailyEmbeddingMaintenanceReport {
    outcome: String,
    rebuilt: bool,
    status: Option<EmbeddingIndexStatus>,
    maintenance_state: String,
    notice: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DeleteEmbeddingIndexReport {
    deleted_chunk_count: usize,
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchHit {
    document_id: String,
    score: f64,
    snippet: String,
    start_offset: usize,
    end_offset: usize,
}

#[derive(Debug)]
struct DocumentSource {
    id: String,
    title: String,
    body: String,
    document_type: String,
    series_name: String,
    tags: Vec<String>,
    source_hash: String,
    references: std::sync::Arc<crate::ai::reference_text::ReferenceVisibility>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct PreparedChunk {
    document_id: String,
    chunk_index: usize,
    source_hash: String,
    start_offset: usize,
    end_offset: usize,
    snippet: String,
    embedding_input: String,
    references: std::sync::Arc<crate::ai::reference_text::ReferenceVisibility>,
}

#[derive(Debug, Deserialize)]
struct EmbedResponse {
    embeddings: Vec<Vec<f32>>,
}

fn now_millis() -> Result<i64, String> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as i64)
        .map_err(|_| "系统时间早于 Unix 纪元".to_string())
}

#[derive(Debug)]
struct EmbeddingMaintenanceRecord {
    last_check_local_date: String,
    last_check_model: String,
    last_check_core_version: i64,
    state: String,
    successful_model: String,
    successful_core_version: i64,
    last_error: Option<String>,
    retry_at: Option<i64>,
}

fn validate_local_date(value: &str) -> Result<String, String> {
    let bytes = value.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || bytes
            .iter()
            .enumerate()
            .any(|(index, byte)| !matches!(index, 4 | 7) && !byte.is_ascii_digit())
    {
        return Err("本地日期必须使用 YYYY-MM-DD 格式".to_string());
    }
    let year = value[0..4]
        .parse::<u16>()
        .map_err(|_| "本地日期年份无效".to_string())?;
    let month = value[5..7]
        .parse::<u8>()
        .map_err(|_| "本地日期月份无效".to_string())?;
    let day = value[8..10]
        .parse::<u8>()
        .map_err(|_| "本地日期日期无效".to_string())?;
    if !(2000..=9999).contains(&year) || !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return Err("本地日期超出安全范围".to_string());
    }
    Ok(value.to_string())
}

pub(crate) fn is_loopback_embedding_endpoint(base_url: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(base_url) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    let host = host
        .strip_prefix('[')
        .and_then(|value| value.strip_suffix(']'))
        .unwrap_or(host);
    host.eq_ignore_ascii_case("localhost")
        || host
            .parse::<IpAddr>()
            .is_ok_and(|address| address.is_loopback())
}

fn read_maintenance_record(
    connection: &rusqlite::Connection,
) -> Result<EmbeddingMaintenanceRecord, String> {
    connection
        .query_row(
            "SELECT last_check_local_date, last_check_model, last_check_core_version, state, \
                    successful_model, successful_core_version, last_error, retry_at \
             FROM embedding_index_maintenance WHERE singleton_id = 1",
            [],
            |row| {
                Ok(EmbeddingMaintenanceRecord {
                    last_check_local_date: row.get(0)?,
                    last_check_model: row.get(1)?,
                    last_check_core_version: row.get(2)?,
                    state: row.get(3)?,
                    successful_model: row.get(4)?,
                    successful_core_version: row.get(5)?,
                    last_error: row.get(6)?,
                    retry_at: row.get(7)?,
                })
            },
        )
        .map_err(|error| format!("无法读取语义索引维护状态：{error}"))
}

fn finish_daily_maintenance_at(
    vault_path: &Path,
    state: &str,
    error: Option<&str>,
    finished_at: i64,
) -> Result<(), String> {
    let error = error.map(|message| {
        message
            .chars()
            .take(MAINTENANCE_ERROR_CHARACTER_LIMIT)
            .collect::<String>()
    });
    crate::storage::open_database(vault_path)?
        .execute(
            "UPDATE embedding_index_maintenance \
             SET state = ?1, finished_at = ?2, last_error = ?3, failure_count = 0, retry_at = NULL \
             WHERE singleton_id = 1",
            params![state, finished_at, error],
        )
        .map_err(|database_error| format!("无法保存语义索引日检结果：{database_error}"))?;
    Ok(())
}

fn source_hash(
    title: &str,
    body: &str,
    document_type: &str,
    series_name: &str,
    tags: &[String],
) -> String {
    let mut hasher = Sha256::new();
    for value in [title, body, document_type, series_name] {
        hasher.update(value.as_bytes());
        hasher.update([0x1f]);
    }
    for tag in tags {
        hasher.update(tag.as_bytes());
        hasher.update([0x1e]);
    }
    format!("{:x}", hasher.finalize())
}

fn load_document_sources_from_connection(
    connection: &rusqlite::Connection,
) -> Result<Vec<DocumentSource>, String> {
    load_index_sources(connection, false)
}

fn load_index_sources(connection: &rusqlite::Connection, indexed_references_only: bool) -> Result<Vec<DocumentSource>, String> {
    let mut statement = connection
        .prepare(
            "SELECT d.id, d.title, d.body, d.document_type, d.series_name, \
                    COALESCE(( \
                        SELECT GROUP_CONCAT(ordered_tags.name, char(31)) FROM ( \
                            SELECT t.name AS name FROM document_tags dt \
                            JOIN tags t ON t.id = dt.tag_id \
                            WHERE dt.document_id = d.id \
                            ORDER BY t.normalized_name, t.id \
                        ) ordered_tags \
                    ), '') \
             FROM public_documents d \
             WHERE d.status != 'trashed' AND d.draft_visible = 1 \
               AND (NOT ?1 OR (EXISTS(SELECT 1 FROM document_embedding_chunks e WHERE e.document_id=d.id)
                 AND (instr(d.body,'[[tr-ref:') OR instr(d.title,'[[tr-ref:') OR instr(d.series_name,'[[tr-ref:')
                      OR EXISTS(SELECT 1 FROM document_tags dt JOIN tags t ON t.id=dt.tag_id
                                WHERE dt.document_id=d.id AND instr(t.name,'[[tr-ref:'))))) \
             ORDER BY d.sequence, d.created_at, d.id",
        )
        .map_err(|error| format!("无法准备向量索引文档查询：{error}"))?;
    let mut documents = statement
        .query_map([indexed_references_only], |row| {
            let tag_text: String = row.get(5)?;
            let tags = tag_text
                .split('\u{1f}')
                .filter(|value| !value.is_empty())
                .map(ToOwned::to_owned)
                .collect::<Vec<_>>();
            let title: String = row.get(1)?;
            let body: String = row.get(2)?;
            let document_type: String = row.get(3)?;
            let series_name: String = row.get(4)?;
            let hash = source_hash(&title, &body, &document_type, &series_name, &tags);
            Ok(DocumentSource {
                id: row.get(0)?,
                title,
                body,
                document_type,
                series_name,
                tags,
                source_hash: hash,
                references: Default::default(),
            })
        })
        .map_err(|error| format!("无法读取向量索引文档：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析向量索引文档：{error}"))?;
    for doc in &mut documents {
        if !doc.body.contains("[[tr-ref:") && !doc.title.contains("[[tr-ref:") &&
            !doc.series_name.contains("[[tr-ref:") && !doc.tags.iter().any(|tag| tag.contains("[[tr-ref:")) {
            continue;
        }
        let state = std::sync::Arc::make_mut(&mut doc.references);
        doc.body = state.project(connection, &doc.body, true)?.into_owned();
        doc.title = state.project(connection, &doc.title, false)?.into_owned();
        doc.series_name = state.project(connection, &doc.series_name, false)?.into_owned();
        for tag in &mut doc.tags { *tag = state.project(connection, tag, false)?.into_owned(); }
        doc.source_hash = source_hash(&doc.title, &doc.body, &doc.document_type, &doc.series_name, &doc.tags);
    }
    Ok(documents)
}

pub(crate) fn discard_changed_reference_chunks(connection: &rusqlite::Connection) -> Result<(), String> {
    for doc in load_index_sources(connection, true)? {
        connection.execute("DELETE FROM document_embedding_chunks WHERE document_id=?1 AND source_hash!=?2",
            params![doc.id, doc.source_hash]).map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn load_document_sources(vault_path: &Path) -> Result<Vec<DocumentSource>, String> {
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let connection = crate::storage::open_database(vault_path)?;
    load_document_sources_from_connection(&connection)
}

fn compact_snippet(value: &str) -> String {
    let compact = value.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = compact.chars();
    let snippet = chars.by_ref().take(180).collect::<String>();
    if chars.next().is_some() {
        format!("{snippet}…")
    } else {
        snippet
    }
}

fn document_chunks(document: &DocumentSource) -> Vec<PreparedChunk> {
    let characters = document.body.chars().collect::<Vec<_>>();
    let mut utf16_offsets = Vec::with_capacity(characters.len() + 1);
    let mut utf16_offset = 0usize;
    utf16_offsets.push(0);
    for character in &characters {
        utf16_offset += character.len_utf16();
        utf16_offsets.push(utf16_offset);
    }
    let tags = document.tags.join("、");
    let metadata = format!(
        "标题：{}\n类型：{}\n系列：{}\n标签：{}\n正文片段：\n",
        document.title, document.document_type, document.series_name, tags
    );
    if characters.is_empty() {
        return vec![PreparedChunk {
            document_id: document.id.clone(),
            references: document.references.clone(),
            chunk_index: 0,
            source_hash: document.source_hash.clone(),
            start_offset: 0,
            end_offset: 0,
            snippet: document.title.clone(),
            embedding_input: metadata,
        }];
    }
    let mut chunks = Vec::new();
    let mut start = 0usize;
    while start < characters.len() {
        let end = (start + CHUNK_CHARACTER_LIMIT).min(characters.len());
        let text = characters[start..end].iter().collect::<String>();
        chunks.push(PreparedChunk {
            document_id: document.id.clone(),
            references: document.references.clone(),
            chunk_index: chunks.len(),
            source_hash: document.source_hash.clone(),
            start_offset: utf16_offsets[start],
            end_offset: utf16_offsets[end],
            snippet: compact_snippet(&text),
            embedding_input: format!("{metadata}{text}"),
        });
        if end == characters.len() {
            break;
        }
        start = end.saturating_sub(CHUNK_OVERLAP_CHARACTERS);
    }
    chunks
}

fn prepare_chunks(documents: &[DocumentSource]) -> Vec<PreparedChunk> {
    documents.iter().flat_map(document_chunks).collect()
}

fn validate_embedding_batch(
    embeddings: Vec<Vec<f32>>,
    expected_count: usize,
    expected_dimensions: Option<usize>,
) -> Result<(Vec<Vec<f32>>, usize), String> {
    if embeddings.len() != expected_count {
        return Err("Ollama 返回的向量数量与输入片段不一致".to_string());
    }
    let dimensions = embeddings
        .first()
        .map(Vec::len)
        .filter(|length| *length > 0)
        .ok_or_else(|| "Ollama 返回了空向量".to_string())?;
    if expected_dimensions.is_some_and(|expected| expected != dimensions) {
        return Err("Ollama 在同一次索引中返回了不同维度的向量".to_string());
    }
    if embeddings
        .iter()
        .any(|vector| vector.len() != dimensions || vector.iter().any(|value| !value.is_finite()))
    {
        return Err("Ollama 返回了维度不一致或包含非法数值的向量".to_string());
    }
    Ok((embeddings, dimensions))
}

enum EmbeddingInput<'a> {
    Documents(&'a Path, &'a [PreparedChunk]),
    SearchQuery(&'a Path, &'a str),
}

async fn request_embeddings(
    base_url: &str,
    model: &str,
    source: EmbeddingInput<'_>,
) -> Result<Vec<Vec<f32>>, String> {
    let mut query_state = crate::ai::reference_text::ReferenceVisibility::default();
    let projected_query;
    let inputs: Vec<&str> = match source {
        EmbeddingInput::Documents(_, chunks) => chunks.iter().map(|chunk| chunk.embedding_input.as_str()).collect(),
        EmbeddingInput::SearchQuery(root, query) => {
            let db = crate::storage::open_database(root)?;
            projected_query = query_state.project(&db, query, false)?;
            vec![projected_query.as_ref()]
        }
    };
    let mut builder = Client::builder().redirect(reqwest::redirect::Policy::none());
    if is_loopback_embedding_endpoint(base_url) { builder = builder.no_proxy(); }
    let client = builder
        .timeout(Duration::from_secs(EMBEDDING_TIMEOUT_SECONDS))
        .build()
        .map_err(|error| format!("无法创建 Ollama 向量客户端：{error}"))?;
    let mut all_embeddings = Vec::with_capacity(inputs.len());
    let mut dimensions = None;
    for (index, batch) in inputs.chunks(EMBEDDING_BATCH_SIZE).enumerate() {
        let request = client
            .post(format!("{base_url}/api/embed"))
            .json(&json!({ "model": model, "input": batch, "truncate": true }));
        let failure = |error: reqwest::Error| {
                if error.is_timeout() {
                    format!("Ollama 向量生成超时（{EMBEDDING_TIMEOUT_SECONDS} 秒）")
                } else if error.is_connect() {
                    format!("无法连接 Ollama 向量服务：{error}")
                } else {
                    format!("Ollama 向量生成失败：{error}")
                }
        };
        let cancellation = std::sync::Arc::new(crate::ai::AiCancellation::default());
        let received = match source {
            EmbeddingInput::Documents(root, chunks) => {
                let start = index * EMBEDDING_BATCH_SIZE;
                let documents = &chunks[start..start+batch.len()];
                let mut ids: Vec<_> = documents.iter().map(|chunk| chunk.document_id.as_str()).collect();
                ids.sort_unstable();
                ids.dedup();
                let mut watched = ids.clone();
                watched.extend(documents.iter().flat_map(|chunk| chunk.references.public_sources()));
                watched.sort_unstable();
                watched.dedup();
                let scope = crate::ai::dispatch::RequestScope::new(root, watched, move |db, _| {
                    for id in &ids {
                        let eligible: bool = db.query_row(
                            "SELECT EXISTS(SELECT 1 FROM public_documents WHERE id=?1 AND status!='trashed' AND draft_visible=1)",
                            [id], |row| row.get(0),
                        ).map_err(|e| e.to_string())?;
                        if !eligible { return Err(EMBEDDING_SOURCES_CHANGED.into()); }
                        if let Some(chunk) = documents.iter().find(|chunk| &chunk.document_id == *id) {
                            chunk.references.verify(db).map_err(|_| EMBEDDING_SOURCES_CHANGED.to_string())?;
                        }
                    }
                    Ok(())
                });
                crate::ai::dispatch::send_scoped(request, &scope, &cancellation, failure).await
                    .map_err(|error| if cancellation.is_cancelled() { EMBEDDING_SOURCES_CHANGED.to_owned() } else { error })?
            }
            EmbeddingInput::SearchQuery(root, _) => {
                let scope = crate::ai::dispatch::RequestScope::new(root, query_state.public_sources().collect(), |db,_| query_state.verify(db));
                crate::ai::dispatch::send_scoped(request, &scope, &cancellation, failure).await?
            }
        };
        let status = received.response.status();
        let text = tokio::select! {
            biased;
            _ = cancellation.cancelled() => return Err(EMBEDDING_SOURCES_CHANGED.into()),
            text = crate::ai::response_text_or_error(received.response) =>
                text.map_err(|error| format!("HTTP {}：{error}", status.as_u16()))?,
        };
        let parsed: EmbedResponse =
            serde_json::from_str(&text).map_err(|_| "Ollama 向量响应格式无效".to_string())?;
        let (batch_embeddings, batch_dimensions) =
            validate_embedding_batch(parsed.embeddings, batch.len(), dimensions)?;
        dimensions = Some(batch_dimensions);
        all_embeddings.extend(batch_embeddings);
    }
    Ok(all_embeddings)
}

fn replace_embedding_index_at(
    vault_path: &Path,
    model: &str,
    chunks: &[PreparedChunk],
    embeddings: &[Vec<f32>],
    indexed_at: i64,
) -> Result<usize, String> {
    if chunks.len() != embeddings.len() {
        return Err("待写入片段与向量数量不一致".to_string());
    }
    crate::storage::ensure_vault_ready_at(vault_path)?;
    let mut connection = crate::storage::open_database(vault_path)?;
    let transaction = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始替换向量索引事务：{error}"))?;
    let current_chunks = prepare_chunks(&load_document_sources_from_connection(&transaction)?);
    let mut accepted = HashSet::new();
    for chunk in chunks {
        if accepted.contains(&chunk.document_id) {
            continue;
        }
        let expected = current_chunks
            .iter()
            .filter(|item| item.document_id == chunk.document_id);
        let generated = chunks
            .iter()
            .filter(|item| item.document_id == chunk.document_id);
        if expected.eq(generated) {
            accepted.insert(chunk.document_id.clone());
        }
    }
    // Commit complete, still-current documents only. Changed/deleted sources are
    // left pending; their stale offsets remain excluded by source-hash checks.
    transaction
        .execute(
            "DELETE FROM document_embedding_chunks WHERE document_id NOT IN \
            (SELECT id FROM public_documents WHERE status != 'trashed' AND draft_visible = 1)",
            [],
        )
        .map_err(|error| format!("无法清理旧向量索引：{error}"))?;
    for document_id in &accepted {
        transaction
            .execute(
                "DELETE FROM document_embedding_chunks WHERE document_id = ?1",
                [document_id],
            )
            .map_err(|error| format!("无法替换文档向量：{error}"))?;
    }
    if let Some(dimensions) = embeddings.first().map(Vec::len) {
        if dimensions == 0 || embeddings.iter().any(|vector| vector.len() != dimensions) {
            return Err("同批文档向量维度不一致".to_string());
        }
        let incompatible: i64 = transaction.query_row(
            "SELECT COUNT(*) FROM document_embedding_chunks WHERE model = ?1 AND core_version = ?2 AND dimensions != ?3",
            params![model, EMBEDDING_INDEX_CORE_VERSION, dimensions as i64], |row| row.get(0))
            .map_err(|error| format!("无法核对索引模型维度：{error}"))?;
        if incompatible > 0 {
            return Err("模型向量维度已经变化，请在设置中手动重建索引".to_string());
        }
    }
    let mut written = 0;
    for (chunk, vector) in chunks.iter().zip(embeddings) {
        if !accepted.contains(&chunk.document_id) {
            continue;
        }
        if vector.is_empty() || vector.iter().any(|value| !value.is_finite()) {
            return Err("待写入向量为空或包含非法数值".to_string());
        }
        let vector_json =
            serde_json::to_string(vector).map_err(|error| format!("无法编码文档向量：{error}"))?;
        transaction
            .execute(
                "INSERT INTO document_embedding_chunks \
                    (document_id, chunk_index, model, source_hash, start_offset, end_offset, \
                     dimensions, snippet, vector_json, indexed_at, core_version) \
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    chunk.document_id,
                    chunk.chunk_index as i64,
                    model,
                    chunk.source_hash,
                    chunk.start_offset as i64,
                    chunk.end_offset as i64,
                    vector.len() as i64,
                    chunk.snippet,
                    vector_json,
                    indexed_at,
                    EMBEDDING_INDEX_CORE_VERSION
                ],
            )
            .map_err(|error| format!("无法写入文档向量：{error}"))?;
        written += 1;
    }
    transaction
        .execute(
            "UPDATE embedding_index_maintenance \
             SET successful_model = ?1, successful_core_version = ?2, \
                 last_success_at = ?3, last_error = NULL \
             WHERE singleton_id = 1",
            params![model, EMBEDDING_INDEX_CORE_VERSION, indexed_at],
        )
        .map_err(|error| format!("无法记录语义索引版本：{error}"))?;
    transaction
        .commit()
        .map_err(|error| format!("无法提交向量索引：{error}"))?;
    Ok(written)
}

fn pending_chunks_at(
    vault_path: &Path,
    model: &str,
    force: bool,
) -> Result<Vec<PreparedChunk>, String> {
    let documents = load_document_sources(vault_path)?;
    let chunks = prepare_chunks(&documents);
    if force {
        return Ok(chunks);
    }
    let connection = crate::storage::open_database(vault_path)?;
    let mut statement = connection.prepare("SELECT chunk_index, source_hash, start_offset, end_offset, snippet
        FROM document_embedding_chunks WHERE document_id = ?1 AND model = ?2 AND core_version = ?3 ORDER BY chunk_index")
        .map_err(|error| format!("无法检查已有文档向量：{error}"))?;
    let mut pending = Vec::new();
    for document in documents {
        let expected = chunks
            .iter()
            .filter(|chunk| chunk.document_id == document.id)
            .collect::<Vec<_>>();
        let stored = statement
            .query_map(
                params![document.id, model, EMBEDDING_INDEX_CORE_VERSION],
                |row| {
                    Ok((
                        row.get::<_, i64>(0)?,
                        row.get::<_, String>(1)?,
                        row.get::<_, i64>(2)?,
                        row.get::<_, i64>(3)?,
                        row.get::<_, String>(4)?,
                    ))
                },
            )
            .map_err(|error| format!("无法读取已有文档向量：{error}"))?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|error| format!("无法解析已有文档向量：{error}"))?;
        if !stored
            .iter()
            .map(|(index, hash, start, end, snippet)| (*index, hash, *start, *end, snippet))
            .eq(expected.iter().map(|chunk| {
                (
                    chunk.chunk_index as i64,
                    &chunk.source_hash,
                    chunk.start_offset as i64,
                    chunk.end_offset as i64,
                    &chunk.snippet,
                )
            }))
        {
            pending.extend(expected.into_iter().cloned());
        }
    }
    Ok(pending)
}

fn embedding_index_status_at(
    vault_path: &Path,
    model: &str,
) -> Result<EmbeddingIndexStatus, String> {
    let documents = load_document_sources(vault_path)?;
    let expected_chunk_count = prepare_chunks(&documents).len();
    let source_hashes = documents
        .iter()
        .map(|document| (document.id.clone(), document.source_hash.clone()))
        .collect::<HashMap<_, _>>();
    let connection = crate::storage::open_database(vault_path)?;
    let maintenance = read_maintenance_record(&connection)?;
    let stored_chunk_count = connection
        .query_row(
            "SELECT COUNT(*) FROM document_embedding_chunks e JOIN public_documents d ON d.id=e.document_id",
            [],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| format!("无法统计向量索引：{error}"))?
        .max(0) as usize;
    let mut model_statement = connection
        .prepare("SELECT DISTINCT e.model FROM document_embedding_chunks e JOIN public_documents d ON d.id=e.document_id ORDER BY e.model")
        .map_err(|error| format!("无法准备索引模型查询：{error}"))?;
    let stored_models = model_statement
        .query_map([], |row| row.get(0))
        .map_err(|error| format!("无法读取索引模型：{error}"))?
        .collect::<Result<Vec<String>, _>>()
        .map_err(|error| format!("无法解析索引模型：{error}"))?;
    let mut statement = connection
        .prepare(
            "SELECT document_id, source_hash, dimensions, indexed_at \
             FROM document_embedding_chunks WHERE model = ?1 AND core_version = ?2",
        )
        .map_err(|error| format!("无法准备当前模型索引查询：{error}"))?;
    let rows = statement
        .query_map(params![model, EMBEDDING_INDEX_CORE_VERSION], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
            ))
        })
        .map_err(|error| format!("无法读取当前模型索引：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析当前模型索引：{error}"))?;
    let valid_rows = rows
        .into_iter()
        .filter(|(document_id, hash, _, _)| {
            source_hashes
                .get(document_id)
                .is_some_and(|current| current == hash)
        })
        .collect::<Vec<_>>();
    let indexed_documents = valid_rows
        .iter()
        .map(|(document_id, _, _, _)| document_id.as_str())
        .collect::<HashSet<_>>();
    Ok(EmbeddingIndexStatus {
        next_attempt_at: maintenance.retry_at,
        total_document_count: documents.len(),
        indexed_document_count: indexed_documents.len(),
        outdated_document_count: documents.len().saturating_sub(indexed_documents.len()),
        expected_chunk_count,
        chunk_count: valid_rows.len(),
        stored_chunk_count,
        dimensions: valid_rows
            .first()
            .map(|(_, _, dimensions, _)| (*dimensions).max(0) as usize),
        last_indexed_at: valid_rows
            .iter()
            .map(|(_, _, _, indexed_at)| *indexed_at)
            .max(),
        stored_models,
        maintenance_state: maintenance.state,
        last_checked_local_date: (!maintenance.last_check_local_date.is_empty())
            .then_some(maintenance.last_check_local_date),
        last_maintenance_error: maintenance.last_error,
        index_core_version: EMBEDDING_INDEX_CORE_VERSION,
        successful_core_version: maintenance.successful_core_version,
    })
}

fn cosine_similarity(left: &[f32], right: &[f32]) -> Option<f64> {
    if left.is_empty() || left.len() != right.len() {
        return None;
    }
    let mut dot = 0.0f64;
    let mut left_norm = 0.0f64;
    let mut right_norm = 0.0f64;
    for (&left_value, &right_value) in left.iter().zip(right) {
        let left_value = f64::from(left_value);
        let right_value = f64::from(right_value);
        dot += left_value * right_value;
        left_norm += left_value * left_value;
        right_norm += right_value * right_value;
    }
    let denominator = left_norm.sqrt() * right_norm.sqrt();
    (denominator > f64::EPSILON).then_some(dot / denominator)
}

async fn rebuild_embedding_index_at(
    vault_path: &Path,
    base_url: &str,
    model: &str,
    force: bool,
) -> Result<EmbeddingIndexReport, String> {
    rebuild_embedding_index_yielding_at(vault_path, base_url, model, force, None).await
}

async fn rebuild_embedding_index_yielding_at(
    vault_path: &Path,
    base_url: &str,
    model: &str,
    force: bool,
    scheduler: Option<&scheduler::LibraryScheduler>,
) -> Result<EmbeddingIndexReport, String> {
    let started = std::time::Instant::now();
    let chunks = crate::diagnostics::measure("index.prepare", || {
        pending_chunks_at(vault_path, model, force)
    })?;
    // Explicit/manual rebuild retains its atomic replacement, including a
    // model whose dimensions changed. Only automatic maintenance yields and
    // commits complete documents between batches.
    if scheduler.is_none() {
        let embeddings = if chunks.is_empty() {
            Vec::new()
        } else {
            crate::diagnostics::asynchronous(
                vault_path,
                "index.request",
                request_embeddings(base_url, model, EmbeddingInput::Documents(vault_path, &chunks)),
            )
            .await?
        };
        let written = crate::diagnostics::measure("index.commit", || {
            replace_embedding_index_at(vault_path, model, &chunks, &embeddings, now_millis()?)
        })?;
        return Ok(EmbeddingIndexReport {
            model: model.to_owned(),
            document_count: chunks
                .iter()
                .map(|chunk| &chunk.document_id)
                .collect::<HashSet<_>>()
                .len(),
            chunk_count: written,
            dimensions: embeddings.first().map_or(0, Vec::len),
            elapsed_ms: started.elapsed().as_millis() as u64,
            deferred: false,
        });
    }
    let mut embeddings = Vec::new();
    let mut committed = 0;
    let mut written = 0;
    let mut deferred = false;
    for batch in chunks.chunks(EMBEDDING_BATCH_SIZE) {
        if scheduler.is_some_and(|s| s.should_yield()) {
            deferred = true;
            break;
        }
        match request_embeddings(base_url, model, EmbeddingInput::Documents(vault_path, batch)).await {
            Ok(vectors) => embeddings.extend(vectors),
            Err(error) if error == EMBEDDING_SOURCES_CHANGED => {
                deferred = true;
                break;
            }
            Err(error) => return Err(error),
        }
        let mut complete = embeddings.len();
        if complete < chunks.len() {
            let next_document = &chunks[complete].document_id;
            while complete > committed && &chunks[complete - 1].document_id == next_document {
                complete -= 1;
            }
        }
        if complete > committed {
            written += replace_embedding_index_at(
                vault_path,
                model,
                &chunks[committed..complete],
                &embeddings[committed..complete],
                now_millis()?,
            )?;
            committed = complete;
        }
    }
    if chunks.is_empty() {
        replace_embedding_index_at(vault_path, model, &[], &[], now_millis()?)?;
    }
    let dimensions = embeddings.first().map(Vec::len).unwrap_or(0);
    Ok(EmbeddingIndexReport {
        model: model.to_string(),
        document_count: chunks
            .iter()
            .map(|chunk| &chunk.document_id)
            .collect::<HashSet<_>>()
            .len(),
        chunk_count: written,
        dimensions,
        elapsed_ms: started.elapsed().as_millis() as u64,
        deferred,
    })
}

fn maintenance_requires_rebuild(
    status: &EmbeddingIndexStatus,
    requires_core_rebuild: bool,
    model: &str,
) -> bool {
    requires_core_rebuild
        || status.outdated_document_count > 0
        || status.expected_chunk_count != status.chunk_count
        || status.stored_chunk_count != status.chunk_count
        || (status.total_document_count > 0
            && (status.stored_models.len() != 1
                || status
                    .stored_models
                    .first()
                    .is_none_or(|stored| stored != model)))
}

#[tauri::command]
pub async fn get_embedding_index_status(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    input: EmbeddingIndexStatusInput,
) -> Result<EmbeddingIndexStatus, String> {
    crate::diagnostics::blocking_request(
        window,
        "get_embedding_index_status",
        diagnostic,
        move |path| embedding_index_status_at(&path, input.model.trim()),
    )
    .await
}

#[tauri::command]
pub async fn rebuild_embedding_index(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    maintenance: State<'_, EmbeddingMaintenanceState>,
    input: RebuildEmbeddingIndexInput,
) -> Result<EmbeddingIndexReport, String> {
    let base_url = crate::ai::normalize_base_url(&input.base_url)?;
    let model = crate::ai::validate_model_name(&input.model)?;
    let library_id = crate::storage::bound_library_id(&window)?;
    let vault_path = crate::storage::bound_vault_path(&window)?;
    crate::diagnostics::async_request(&window,&vault_path,"rebuild_embedding_index",diagnostic, async {
    let Some(_lease) = maintenance.try_acquire(&library_id, &vault_path)? else {
        return Err("语义索引正在另一个窗口中更新".to_string());
    };
    crate::storage::ensure_vault_ready_at(&vault_path)?;
    crate::storage::open_database(&vault_path)?.execute(
        "UPDATE embedding_index_maintenance SET state = 'updating', failure_count = 0, retry_at = NULL,
         checked_generation = change_generation, last_check_model = ?1, last_check_core_version = ?2,
         last_check_base_url = ?3, started_at = ?4 WHERE singleton_id = 1",
        params![model, EMBEDDING_INDEX_CORE_VERSION, base_url, now_millis()?],
    ).map_err(|error| format!("无法登记手动索引更新：{error}"))?;
    let result = rebuild_embedding_index_at(&vault_path, &base_url, &model, true).await;
    match &result {
        Ok(_) => {
            finish_daily_maintenance_at(&vault_path, "updated", None, now_millis()?)?;
        }
        Err(error) => {
            record_failure_at(&vault_path, error, now_millis()?)?;
        }
    }
    result
    }).await
}

#[tauri::command]
pub async fn run_daily_embedding_maintenance(
    diagnostic: Option<crate::diagnostics::RequestTrace>,
    window: WebviewWindow,
    maintenance: State<'_, EmbeddingMaintenanceState>,
    input: DailyEmbeddingMaintenanceInput,
) -> Result<DailyEmbeddingMaintenanceReport, String> {
    if !is_loopback_embedding_endpoint(&input.base_url) {
        return Err("每日自动索引只允许使用本机 Ollama；远程地址请在设置中手动重建".to_string());
    }
    let base_url = input.base_url.trim().trim_end_matches('/').to_string();
    let model = input.model.trim().to_string();
    let local_date = validate_local_date(input.local_date.trim())?;
    let library_id = crate::storage::bound_library_id(&window)?;
    let vault_path = crate::storage::bound_vault_path(&window)?;
    crate::diagnostics::async_request(
        &window,
        &vault_path,
        "run_daily_embedding_maintenance",
        diagnostic,
        async {
            run_automatic_at(
                &maintenance,
                &library_id,
                &vault_path,
                &base_url,
                &model,
                &local_date,
                None,
            )
            .await
        },
    )
    .await
}

async fn run_automatic_at(
    maintenance: &EmbeddingMaintenanceState,
    library_id: &str,
    vault_path: &Path,
    base_url: &str,
    model: &str,
    local_date: &str,
    scheduler: Option<&scheduler::LibraryScheduler>,
) -> Result<DailyEmbeddingMaintenanceReport, String> {
    crate::diagnostics::asynchronous(vault_path,"index.maintenance",async {
    let Some(_lease) = maintenance.try_acquire(library_id, vault_path)? else {
        return automatic_report_at(vault_path, model, "alreadyRunning", false, false);
    };

    let result: Result<DailyEmbeddingMaintenanceReport, String> = async {
        let Some(requires_core_rebuild) =
            claim_maintenance_at(vault_path, local_date, base_url, model, now_millis()?)?
        else {
            return automatic_report_at(vault_path, model, "alreadyChecked", false, false);
        };
        let base_url = crate::ai::normalize_base_url(base_url)?;
        let model = crate::ai::validate_model_name(model)?;
        let status = embedding_index_status_at(vault_path, &model)?;
        let rebuilt = maintenance_requires_rebuild(&status, requires_core_rebuild, &model);
        if rebuilt {
            let report = rebuild_embedding_index_yielding_at(vault_path, &base_url, &model, requires_core_rebuild, scheduler).await?;
            if report.deferred {
                crate::storage::open_database(vault_path)?.execute("UPDATE embedding_index_maintenance SET state='idle',checked_generation=-1,changed_at=?1 WHERE singleton_id=1", [now_millis()?]).map_err(|e|format!("无法登记待继续索引：{e}"))?;
                return automatic_report_at(vault_path,&model,"deferred",report.chunk_count>0,true);
            }
        }
        finish_daily_maintenance_at(
            vault_path,
            if rebuilt { "updated" } else { "up_to_date" },
            None,
            now_millis()?,
        )?;
        automatic_report_at(
            vault_path,
            &model,
            if rebuilt { "updated" } else { "upToDate" },
            rebuilt,
            true,
        )
    }
    .await;

    if let Err(error) = &result {
        record_failure_at(vault_path, error, now_millis()?)?;
        return automatic_report_at(vault_path, model, "failed", false, true);
    }
    result
    }).await
}

#[tauri::command]
pub async fn delete_embedding_index(
    window: WebviewWindow,
    diagnostic: Option<crate::diagnostics::RequestTrace>,
) -> Result<DeleteEmbeddingIndexReport, String> {
    let library_id = crate::storage::bound_library_id(&window)?;
    let worker_window = window.clone();
    crate::diagnostics::blocking_request(
        window,
        "delete_embedding_index",
        diagnostic,
        move |root| {
            let maintenance = worker_window.state::<EmbeddingMaintenanceState>();
            let vault_path = root;
            let Some(_lease) = maintenance.try_acquire(&library_id, &vault_path)? else {
                return Err("语义索引正在另一个窗口中更新".to_string());
            };
            crate::storage::ensure_vault_ready_at(&vault_path)?;
            (|| {
                let mut connection = crate::storage::open_database(&vault_path)?;
                let transaction = connection
                    .transaction()
                    .map_err(|error| format!("无法开始删除向量索引事务：{error}"))?;
                let deleted_chunk_count = transaction
                    .execute("DELETE FROM document_embedding_chunks", [])
                    .map_err(|error| format!("无法删除向量索引：{error}"))?;
                transaction
                    .execute(
                        "UPDATE embedding_index_maintenance \
                     SET state = 'idle', successful_model = '', successful_core_version = 0, \
                     last_success_at = NULL, last_error = NULL, failure_count = 0, retry_at = NULL \
                     WHERE singleton_id = 1",
                        [],
                    )
                    .map_err(|error| format!("无法重置语义索引维护状态：{error}"))?;
                transaction
                    .commit()
                    .map_err(|error| format!("无法提交向量索引删除：{error}"))?;
                Ok(DeleteEmbeddingIndexReport {
                    deleted_chunk_count,
                })
            })()
        },
    )
    .await
}

#[tauri::command]
pub async fn semantic_search(
    window: WebviewWindow,
    input: SemanticSearchInput,
) -> Result<Vec<SemanticSearchHit>, String> {
    let query = input.query.trim();
    if query.is_empty() {
        return Ok(Vec::new());
    }
    if query.chars().count() > SEARCH_QUERY_CHARACTER_LIMIT
        || query
            .chars()
            .any(|character| character.is_control() && !character.is_whitespace())
    {
        return Err(format!(
            "语义搜索词不能超过 {SEARCH_QUERY_CHARACTER_LIMIT} 字且不能包含控制字符"
        ));
    }
    let base_url = crate::ai::normalize_base_url(&input.base_url)?;
    let model = crate::ai::validate_model_name(&input.model)?;
    let vault_path = crate::storage::bound_vault_path(&window)?;
    crate::storage::ensure_vault_ready_at(&vault_path)?;
    let indexed_chunks = crate::storage::open_database(&vault_path)?
        .query_row(
            "SELECT COUNT(*) FROM document_embedding_chunks e JOIN public_documents d ON d.id=e.document_id WHERE e.model = ?1",
            [&model],
            |row| row.get::<_, i64>(0),
        )
        .map_err(|error| format!("无法检查语义索引：{error}"))?
        .max(0) as usize;
    if indexed_chunks == 0 {
        return Ok(Vec::new());
    }
    let query_embeddings = request_embeddings(&base_url, &model, EmbeddingInput::SearchQuery(&vault_path, query)).await?;
    let query_vector = query_embeddings
        .into_iter()
        .next()
        .ok_or_else(|| "Ollama 没有返回查询向量".to_string())?;
    let documents = load_document_sources(&vault_path)?;
    let source_hashes = documents
        .into_iter()
        .map(|document| (document.id, document.source_hash))
        .collect::<HashMap<_, _>>();
    let connection = crate::storage::open_database(&vault_path)?;
    let mut statement = connection
        .prepare(
            "SELECT e.document_id, e.source_hash, e.start_offset, e.end_offset, \
                    e.snippet, e.vector_json \
             FROM document_embedding_chunks e \
             JOIN public_documents d ON d.id = e.document_id \
             WHERE e.model = ?1 AND e.core_version = ?2 AND d.status != 'trashed' AND d.draft_visible = 1",
        )
        .map_err(|error| format!("无法准备语义检索：{error}"))?;
    let rows = statement
        .query_map(params![model, EMBEDDING_INDEX_CORE_VERSION], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })
        .map_err(|error| format!("无法读取语义索引：{error}"))?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| format!("无法解析语义索引：{error}"))?;
    let mut best_by_document = HashMap::<String, SemanticSearchHit>::new();
    for (document_id, hash, start_offset, end_offset, snippet, vector_json) in rows {
        if source_hashes.get(&document_id) != Some(&hash) {
            continue;
        }
        let vector: Vec<f32> = serde_json::from_str(&vector_json)
            .map_err(|_| "本地向量索引包含损坏记录，可以删除后重建".to_string())?;
        let Some(score) = cosine_similarity(&query_vector, &vector) else {
            continue;
        };
        let (start_offset, end_offset) = normalized_hit_offsets(start_offset, end_offset);
        let hit = SemanticSearchHit {
            document_id: document_id.clone(),
            score,
            snippet,
            start_offset,
            end_offset,
        };
        if best_by_document
            .get(&document_id)
            .is_none_or(|current| hit.score > current.score)
        {
            best_by_document.insert(document_id, hit);
        }
    }
    let mut hits = best_by_document.into_values().collect::<Vec<_>>();
    hits.sort_by(|left, right| {
        right
            .score
            .partial_cmp(&left.score)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then_with(|| left.document_id.cmp(&right.document_id))
    });
    hits.truncate(input.limit.clamp(1, SEARCH_RESULT_LIMIT));
    Ok(hits)
}

fn normalized_hit_offsets(start_offset: i64, end_offset: i64) -> (usize, usize) {
    let start = usize::try_from(start_offset.max(0)).unwrap_or(usize::MAX);
    let end = usize::try_from(end_offset.max(start_offset).max(0))
        .unwrap_or(usize::MAX)
        .max(start);
    (start, end)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::create_document_at;
    use std::fs;
    use uuid::Uuid;

    fn test_vault(label: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("thoughtrail-semantic-{label}-{}", Uuid::now_v7()))
    }

    fn source(id: &str, body: &str) -> DocumentSource {
        DocumentSource {
            id: id.to_string(),
            title: "测试标题".to_string(),
            body: body.to_string(),
            document_type: "灵感碎片".to_string(),
            series_name: "".to_string(),
            tags: vec!["列车".to_string()],
            source_hash: source_hash("测试标题", body, "灵感碎片", "", &["列车".to_string()]),
            references: Default::default(),
        }
    }

    #[test]
    fn chunks_long_unicode_text_with_overlap_and_utf16_offsets() {
        let body = format!("{}😀{}", "日".repeat(898), "本".repeat(200));
        let chunks = document_chunks(&source("document", &body));
        assert_eq!(chunks.len(), 2);
        assert_eq!(chunks[0].start_offset, 0);
        assert_eq!(chunks[0].end_offset, 901);
        assert!(chunks[1].start_offset < chunks[0].end_offset);
        assert_eq!(chunks[1].end_offset, body.encode_utf16().count());
    }

    #[test]
    fn validates_embedding_dimensions_and_cosine_similarity() {
        let (vectors, dimensions) =
            validate_embedding_batch(vec![vec![1.0, 0.0], vec![0.0, 1.0]], 2, None).unwrap();
        assert_eq!(dimensions, 2);
        assert_eq!(cosine_similarity(&vectors[0], &vectors[0]), Some(1.0));
        assert_eq!(cosine_similarity(&vectors[0], &vectors[1]), Some(0.0));
        assert!(validate_embedding_batch(vec![vec![1.0], vec![1.0, 2.0]], 2, None).is_err());
    }

    #[test]
    fn preserves_the_full_utf16_range_of_a_search_hit() {
        assert_eq!(normalized_hit_offsets(12, 37), (12, 37));
        assert_eq!(normalized_hit_offsets(-5, 8), (0, 8));
        assert_eq!(normalized_hit_offsets(12, 7), (12, 12));
    }

    #[test]
    fn index_is_replaceable_deletable_and_invalidated_by_document_changes() {
        let path = test_vault("cache-lifecycle");
        create_document_at(&path, "旧正文").unwrap();
        let documents = load_document_sources(&path).unwrap();
        let document_id = documents[0].id.clone();
        let chunks = prepare_chunks(&documents);
        let vectors = chunks.iter().map(|_| vec![1.0, 0.0]).collect::<Vec<_>>();
        replace_embedding_index_at(&path, "embedding-test", &chunks, &vectors, 123).unwrap();
        let ready = embedding_index_status_at(&path, "embedding-test").unwrap();
        assert_eq!(ready.total_document_count, 1);
        assert_eq!(ready.indexed_document_count, 1);
        assert_eq!(ready.outdated_document_count, 0);
        assert_eq!(ready.chunk_count, 1);
        assert_eq!(ready.dimensions, Some(2));

        crate::storage::open_database(&path)
            .unwrap()
            .execute(
                "UPDATE documents SET body = ?1 WHERE id = ?2",
                params!["正文后来变化", document_id],
            )
            .unwrap();
        let stale = embedding_index_status_at(&path, "embedding-test").unwrap();
        assert_eq!(stale.indexed_document_count, 0);
        assert_eq!(stale.outdated_document_count, 1);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn validates_daily_keys_and_restricts_automatic_embeddings_to_loopback() {
        assert_eq!(validate_local_date("2026-09-01").unwrap(), "2026-09-01");
        assert!(validate_local_date("2026-9-1").is_err());
        assert!(validate_local_date("2026-13-01").is_err());
        assert!(is_loopback_embedding_endpoint("http://localhost:11434"));
        assert!(is_loopback_embedding_endpoint("http://127.0.0.1:11434"));
        assert!(is_loopback_embedding_endpoint("http://[::1]:11434"));
        assert!(!is_loopback_embedding_endpoint("http://192.168.1.20:11434"));
        assert!(!is_loopback_embedding_endpoint(
            "https://embedding.example.com"
        ));
    }

    #[test]
    fn daily_claim_is_shared_by_windows_and_rechecks_after_model_changes() {
        let path = test_vault("daily-claim");
        crate::storage::initialize_vault_at(&path).unwrap();

        assert_eq!(
            claim_maintenance_at(&path, "2026-09-01", "http://localhost:11434", "model-a", 10)
                .unwrap(),
            Some(true)
        );
        finish_daily_maintenance_at(&path, "up_to_date", None, 20).unwrap();
        assert_eq!(
            claim_maintenance_at(&path, "2026-09-01", "http://localhost:11434", "model-a", 30)
                .unwrap(),
            None
        );
        assert_eq!(
            claim_maintenance_at(&path, "2026-09-01", "http://localhost:11434", "model-b", 40)
                .unwrap(),
            Some(true)
        );

        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn incomplete_or_rejected_replacements_keep_the_previous_index_available() {
        let path = test_vault("atomic-replacement");
        create_document_at(&path, &"长正文".repeat(400)).unwrap();
        let documents = load_document_sources(&path).unwrap();
        let chunks = prepare_chunks(&documents);
        assert!(chunks.len() > 1);
        let complete_vectors = chunks.iter().map(|_| vec![1.0, 0.0]).collect::<Vec<_>>();
        replace_embedding_index_at(&path, "model-a", &chunks, &complete_vectors, 100).unwrap();

        crate::storage::open_database(&path)
            .unwrap()
            .execute(
                "DELETE FROM document_embedding_chunks WHERE chunk_index = (\
                    SELECT MAX(chunk_index) FROM document_embedding_chunks\
                 )",
                [],
            )
            .unwrap();
        let incomplete = embedding_index_status_at(&path, "model-a").unwrap();
        assert_eq!(incomplete.indexed_document_count, 1);
        assert!(incomplete.expected_chunk_count > incomplete.chunk_count);
        assert!(maintenance_requires_rebuild(&incomplete, false, "model-a"));

        let rejected = replace_embedding_index_at(&path, "model-b", &chunks, &[], 300);
        assert!(rejected.is_err());
        let preserved = embedding_index_status_at(&path, "model-a").unwrap();
        assert_eq!(preserved.chunk_count, 1);
        assert_eq!(preserved.stored_models, vec!["model-a"]);

        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn leaves_changed_sources_pending_without_failing_the_whole_update() {
        let path = test_vault("concurrent-document-change");
        create_document_at(&path, "生成向量前的正文").unwrap();
        let old_chunks = prepare_chunks(&load_document_sources(&path).unwrap());
        let vectors = old_chunks
            .iter()
            .map(|_| vec![1.0, 0.0])
            .collect::<Vec<_>>();
        replace_embedding_index_at(&path, "model-a", &old_chunks, &vectors, 100).unwrap();
        let stored_before = embedding_index_status_at(&path, "model-a")
            .unwrap()
            .stored_chunk_count;

        crate::storage::open_database(&path)
            .unwrap()
            .execute("UPDATE documents SET body = '另一个窗口已经保存'", [])
            .unwrap();
        let written =
            replace_embedding_index_at(&path, "model-a", &old_chunks, &vectors, 200).unwrap();
        assert_eq!(written, 0);
        let status = embedding_index_status_at(&path, "model-a").unwrap();
        assert_eq!(status.stored_chunk_count, stored_before);
        assert_eq!(status.outdated_document_count, 1);

        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn index_failure_and_deletion_do_not_change_another_librarys_index() {
        let first_path = test_vault("isolated-index-a");
        let second_path = test_vault("isolated-index-b");
        create_document_at(&first_path, "第一库索引正文").unwrap();
        create_document_at(&second_path, "第二库索引正文").unwrap();
        let first_chunks = prepare_chunks(&load_document_sources(&first_path).unwrap());
        let second_chunks = prepare_chunks(&load_document_sources(&second_path).unwrap());
        replace_embedding_index_at(
            &first_path,
            "shared-model",
            &first_chunks,
            &vec![vec![1.0, 0.0]; first_chunks.len()],
            100,
        )
        .unwrap();
        replace_embedding_index_at(
            &second_path,
            "shared-model",
            &second_chunks,
            &vec![vec![0.0, 1.0]; second_chunks.len()],
            100,
        )
        .unwrap();

        assert!(
            replace_embedding_index_at(&first_path, "broken-model", &first_chunks, &[], 200,)
                .is_err()
        );
        let second_before = embedding_index_status_at(&second_path, "shared-model").unwrap();
        assert_eq!(second_before.indexed_document_count, 1);
        assert_eq!(second_before.chunk_count, second_chunks.len());
        assert_eq!(second_before.stored_models, vec!["shared-model"]);

        crate::storage::open_database(&first_path)
            .unwrap()
            .execute("DELETE FROM document_embedding_chunks", [])
            .unwrap();
        let first_after = embedding_index_status_at(&first_path, "shared-model").unwrap();
        let second_after = embedding_index_status_at(&second_path, "shared-model").unwrap();
        assert_eq!(first_after.stored_chunk_count, 0);
        assert_eq!(second_after.stored_chunk_count, second_chunks.len());
        assert_eq!(second_after.indexed_document_count, 1);
        fs::remove_dir_all(first_path).unwrap();
        fs::remove_dir_all(second_path).unwrap();
    }

    #[test]
    fn maintenance_lease_is_released_on_every_exit_path() {
        const LIBRARY_A: &str = "018f0000-0000-7000-8000-000000000101";
        const LIBRARY_B: &str = "018f0000-0000-7000-8000-000000000102";
        let state = EmbeddingMaintenanceState::default();
        let path = test_vault("maintenance-lease");
        let first = state.try_acquire(LIBRARY_A, &path).unwrap().unwrap();
        assert!(state.try_acquire(LIBRARY_A, &path).unwrap().is_none());
        assert!(state.try_acquire(LIBRARY_B, &path).unwrap().is_some());
        drop(first);
        assert!(state.try_acquire(LIBRARY_A, &path).unwrap().is_some());
    }

    #[test]
    fn successful_writes_coalesce_and_rollback_does_not_schedule_an_update() {
        let path = test_vault("save-debounce");
        let document = create_document_at(&path, "初始内容").unwrap();
        let endpoint = "http://localhost:11434";
        let now = now_millis().unwrap();
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", now)
                .unwrap()
                .is_some()
        );
        finish_daily_maintenance_at(&path, "updated", None, now).unwrap();
        let mut connection = crate::storage::open_database(&path).unwrap();
        {
            let tx = connection.transaction().unwrap();
            tx.execute(
                "UPDATE documents SET body = '失败写入' WHERE id = ?1",
                [&document.id],
            )
            .unwrap();
            // Dropping an uncommitted write must roll back its scheduling marker too.
        }
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", now + 120_000)
                .unwrap()
                .is_none()
        );
        connection
            .execute(
                "UPDATE documents SET body = '窗口 A 成功保存' WHERE id = ?1",
                [&document.id],
            )
            .unwrap();
        connection
            .execute(
                "UPDATE documents SET body = '窗口 B 成功保存' WHERE id = ?1",
                [&document.id],
            )
            .unwrap();
        let changed_at: i64 = connection
            .query_row(
                "SELECT changed_at FROM embedding_index_maintenance",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", changed_at + 59_999)
                .unwrap()
                .is_none()
        );
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", changed_at + 60_000)
                .unwrap()
                .is_some()
        );
        finish_daily_maintenance_at(&path, "updated", None, changed_at + 60_010).unwrap();
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", changed_at + 80_000)
                .unwrap()
                .is_none()
        );
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn only_explicit_intervention_errors_pause_persistent_retries() {
        let path = test_vault("retry-classification");
        crate::storage::initialize_vault_at(&path).unwrap();
        let connection = crate::storage::open_database(&path).unwrap();
        for error in [
            "HTTP 408：请求超时",
            "HTTP 429：请求过多",
            "HTTP 503：暂时不可用",
            "Ollama 向量生成失败：connection reset by peer",
            "Ollama 向量响应格式无效",
            "无法提交索引检查：locking protocol",
            "尚未分类的暂时错误",
        ] {
            record_failure_at(&path, error, 1_000).unwrap();
            assert_eq!(
                read_maintenance_record(&connection).unwrap().retry_at,
                Some(301_000),
                "{error}"
            );
        }
        for error in [
            "HTTP 404：模型不存在",
            "HTTP 401：没有权限",
            "尚未选择 AI 模型",
            "模型向量维度已经变化，请在设置中手动重建索引",
            "无法写入文档向量：database or disk is full",
        ] {
            record_failure_at(&path, error, 1_000).unwrap();
            assert_eq!(
                read_maintenance_record(&connection).unwrap().retry_at,
                None,
                "{error}"
            );
        }
        drop(connection);
        fs::remove_dir_all(path).unwrap();
    }

    #[test]
    fn retries_and_single_failure_notice_survive_new_windows_and_restarts() {
        use maintenance::{claim_failure_notice_at, record_failure_at};
        let path = test_vault("persistent-retry");
        crate::storage::initialize_vault_at(&path).unwrap();
        let endpoint = "http://localhost:11434";
        let mut now = 1_000;
        assert!(
            claim_maintenance_at(&path, "2026-09-23", endpoint, "model", now)
                .unwrap()
                .is_some()
        );
        for attempt in 0..6 {
            let delay = 300_000;
            record_failure_at(&path, "无法连接 Ollama 向量服务", now).unwrap();
            assert_eq!(
                claim_failure_notice_at(&path).unwrap().is_some(),
                attempt == 1
            );
            assert!(
                claim_maintenance_at(&path, "2026-09-24", endpoint, "model", now + delay - 1)
                    .unwrap()
                    .is_none()
            );
            now += delay;
            assert!(
                claim_maintenance_at(&path, "2026-09-24", endpoint, "model", now)
                    .unwrap()
                    .is_some()
            );
        }
        record_failure_at(&path, "无法连接 Ollama 向量服务", now).unwrap();
        assert!(claim_failure_notice_at(&path).unwrap().is_none());
        assert!(
            claim_maintenance_at(&path, "2026-09-25", endpoint, "model", now + 86_400_000)
                .unwrap()
                .is_some()
        );
        assert!(
            claim_maintenance_at(&path, "2026-09-25", endpoint, "new-model", now)
                .unwrap()
                .is_some()
        );
        record_failure_at(&path, "HTTP 404：模型不存在", now).unwrap();
        assert!(claim_failure_notice_at(&path).unwrap().is_some());
        assert!(
            claim_maintenance_at(&path, "2026-09-26", endpoint, "new-model", now + 1_000_000)
                .unwrap()
                .is_none()
        );
        finish_daily_maintenance_at(&path, "updated", None, now).unwrap();
        assert!(
            read_maintenance_record(&crate::storage::open_database(&path).unwrap())
                .unwrap()
                .last_error
                .is_none()
        );
        assert!(claim_failure_notice_at(&path).unwrap().is_none());
        fs::remove_dir_all(path).unwrap();
    }

    fn embedding_server(
        on_request: impl FnOnce(&serde_json::Value) + Send + 'static,
    ) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let thread = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(10)))
                .unwrap();
            let mut bytes = Vec::new();
            let body = loop {
                let mut buffer = [0; 4096];
                let count = stream.read(&mut buffer).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&buffer[..count]);
                if let Some(header_end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..header_end]).to_lowercase();
                    let length = headers
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("content-length:")
                                .map(|value| value.trim().parse::<usize>().unwrap())
                        })
                        .unwrap();
                    if bytes.len() >= header_end + 4 + length {
                        break serde_json::from_slice::<serde_json::Value>(
                            &bytes[header_end + 4..header_end + 4 + length],
                        )
                        .unwrap();
                    }
                }
            };
            on_request(&body);
            let response = json!({"embeddings": vec![vec![1.0, 0.0]; body["input"].as_array().unwrap().len()]}).to_string();
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", response.len(), response).unwrap();
        });
        (endpoint, thread)
    }

    #[tokio::test]
    async fn private_reference_is_masked_before_embedding_chunks_and_old_vectors_are_removed_on_deposit() {
        const PRIVATE_REF: &str = "deca0123-abba-4abc-8abc-abcd1234abcd";
        const PUBLIC_REF: &str = "feed3210-abba-4abc-8abc-feed3210feed";
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let hidden = create_document_at(root, "synthetic-hidden-excerpt").unwrap();
        let marker = format!("[[tr-ref:{PRIVATE_REF}]]");
        let body = format!("😀正常文字 {marker} [[tr-ref:{PUBLIC_REF}]] {}{marker} 正常末尾", "字".repeat(772));
        let visible = create_document_at(root,&body).unwrap();
        let mut db = crate::storage::open_database(root).unwrap();
        for (reference, source) in [(PRIVATE_REF, &hidden.id), (PUBLIC_REF, &visible.id)] {
            db.execute("INSERT INTO paragraph_refs(id,document_id,excerpt) VALUES(?1,?2,'sample')",
                params![reference,source]).unwrap();
        }
        let pending:Vec<_>=pending_chunks_at(root,"sample",true).unwrap().into_iter()
            .filter(|chunk| chunk.document_id==visible.id).collect();
        assert!(pending.iter().any(|chunk| chunk.snippet.contains(PRIVATE_REF)));
        let vectors=vec![vec![1.0]; pending.len()];
        replace_embedding_index_at(root,"sample",&pending,&vectors,1).unwrap();
        let tx=db.transaction().unwrap();
        tx.execute("INSERT INTO private_documents VALUES (?1,1)",[&hidden.id]).unwrap();
        crate::ai_queue::on_document_hidden(&tx,&hidden.id).unwrap();
        tx.commit().unwrap();
        let count:i64=db.query_row("SELECT COUNT(*) FROM document_embedding_chunks WHERE document_id=?1",
            [&visible.id],|r|r.get(0)).unwrap();
        assert_eq!(count,0);

        let listener=std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint=format!("http://{}",listener.local_addr().unwrap());
        let stale=tokio::time::timeout(Duration::from_secs(2),
            request_embeddings(&endpoint,"sample",EmbeddingInput::Documents(root,&pending))).await.unwrap();
        assert!(stale.is_err());
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);

        let (endpoint,server)=embedding_server(|payload| {
            let wire=payload.to_string();
            assert!(wire.contains("〔私密引用〕") && wire.contains(PUBLIC_REF));
            assert!(wire.contains("正常文字") && wire.contains("正常末尾"));
            assert!(!wire.contains("deca0123") && !wire.contains("abcd1234") && !wire.contains("synthetic-hidden-excerpt"));
        });
        rebuild_embedding_index_at(root,&endpoint,"sample",true).await.unwrap();
        server.join().unwrap();
        let (end,snippets):(usize,String)=db.query_row("SELECT max(end_offset), group_concat(snippet) FROM document_embedding_chunks
            WHERE document_id=?1",[&visible.id],|r|Ok((r.get::<_,i64>(0)? as usize,r.get(1)?))).unwrap();
        assert_eq!(end,body.encode_utf16().count());
        assert!(!snippets.contains(PRIVATE_REF));
        let saved:String=db.query_row("SELECT body FROM documents WHERE id=?1",[&visible.id],|r|r.get(0)).unwrap();
        assert_eq!(saved,body);
    }

    #[tokio::test]
    async fn private_deposit_blocks_a_prepared_embedding_batch_before_http_and_excludes_it_from_rebuild() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let hidden = create_document_at(root, "synthetic-hidden-marker").unwrap();
        create_document_at(root, "synthetic-public-marker").unwrap();
        let prepared = pending_chunks_at(root, "fixture", true).unwrap();
        let mut db = crate::storage::open_database(root).unwrap();
        let tx = db.transaction().unwrap();
        tx.execute("INSERT INTO private_documents VALUES (?1,1)", [&hidden.id]).unwrap();
        crate::ai_queue::on_document_hidden(&tx, &hidden.id).unwrap();
        tx.commit().unwrap();

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(true).unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let attempt = tokio::time::timeout(Duration::from_secs(2),
            request_embeddings(&endpoint, "fixture", EmbeddingInput::Documents(root, &prepared))).await.unwrap();
        assert!(attempt.is_err());
        assert_eq!(listener.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);

        let (endpoint, server) = embedding_server(|body| {
            assert!(body.to_string().contains("synthetic-public-marker"));
            assert!(!body.to_string().contains("synthetic-hidden-marker"));
        });
        let report = rebuild_embedding_index_at(root, &endpoint, "fixture", true).await.unwrap();
        server.join().unwrap();
        assert_eq!(report.document_count, 1);
        assert_eq!(embedding_index_status_at(root, "fixture").unwrap().total_document_count, 1);
    }

    #[tokio::test]
    async fn renewed_input_yields_after_current_batch_and_keeps_completed_documents_persisted() {
        let path = test_vault("yield-http");
        for index in 0..20 {
            create_document_at(&path, &format!("document {index} body")).unwrap();
        }
        let scheduler = std::sync::Arc::new(scheduler::LibraryScheduler::default());
        let activity = scheduler.clone();
        let (endpoint, server) = embedding_server(move |request| {
            assert_eq!(request["input"].as_array().unwrap().len(), 16);
            activity.note_activity().unwrap();
        });
        let report =
            rebuild_embedding_index_yielding_at(&path, &endpoint, "model", false, Some(&scheduler))
                .await
                .unwrap();
        server.join().unwrap();
        assert!(report.deferred);
        assert_eq!(report.chunk_count, 16);
        let status = embedding_index_status_at(&path, "model").unwrap();
        assert_eq!(status.indexed_document_count, 16);
        assert_eq!(status.outdated_document_count, 4);
        assert_eq!(pending_chunks_at(&path, "model", false).unwrap().len(), 4);
        fs::remove_dir_all(path).unwrap();
    }

    #[tokio::test]
    async fn actual_requests_keep_unchanged_results_and_only_retry_changed_documents() {
        let path = test_vault("incremental-http");
        let first = create_document_at(&path, "first unchanged").unwrap();
        let second = create_document_at(&path, "second unchanged").unwrap();
        let during_request = path.clone();
        let first_id = first.id.clone();
        let (endpoint, server) = embedding_server(move |request| {
            assert_eq!(request["input"].as_array().unwrap().len(), 2);
            crate::storage::open_database(&during_request)
                .unwrap()
                .execute(
                    "UPDATE documents SET body = 'first changed while generating' WHERE id = ?1",
                    [&first_id],
                )
                .unwrap();
        });
        let report = rebuild_embedding_index_at(&path, &endpoint, "model", false)
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(report.chunk_count, 1);
        let pending = pending_chunks_at(&path, "model", false).unwrap();
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].document_id, first.id);
        let before: i64 = crate::storage::open_database(&path)
            .unwrap()
            .query_row(
                "SELECT indexed_at FROM document_embedding_chunks WHERE document_id = ?1",
                [&second.id],
                |row| row.get(0),
            )
            .unwrap();
        let (endpoint, server) = embedding_server(|request| {
            let inputs = request["input"].as_array().unwrap();
            assert_eq!(inputs.len(), 1);
            assert!(inputs[0]
                .as_str()
                .unwrap()
                .contains("first changed while generating"));
        });
        rebuild_embedding_index_at(&path, &endpoint, "model", false)
            .await
            .unwrap();
        server.join().unwrap();
        assert!(pending_chunks_at(&path, "model", false).unwrap().is_empty());
        let after: i64 = crate::storage::open_database(&path)
            .unwrap()
            .query_row(
                "SELECT indexed_at FROM document_embedding_chunks WHERE document_id = ?1",
                [&second.id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(before, after);
        assert_eq!(
            embedding_index_status_at(&path, "model")
                .unwrap()
                .indexed_document_count,
            2
        );
        fs::remove_dir_all(path).unwrap();
    }
}
