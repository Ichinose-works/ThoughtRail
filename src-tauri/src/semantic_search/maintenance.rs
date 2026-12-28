use super::*;

pub(crate) const MIGRATION_26: &str = r#"
ALTER TABLE document_embedding_chunks ADD COLUMN core_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE embedding_index_maintenance ADD COLUMN change_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE embedding_index_maintenance ADD COLUMN checked_generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE embedding_index_maintenance ADD COLUMN changed_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE embedding_index_maintenance ADD COLUMN last_check_base_url TEXT NOT NULL DEFAULT '';
ALTER TABLE embedding_index_maintenance ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE embedding_index_maintenance ADD COLUMN retry_at INTEGER;
ALTER TABLE embedding_index_maintenance ADD COLUMN failure_round INTEGER NOT NULL DEFAULT 0;
ALTER TABLE embedding_index_maintenance ADD COLUMN notified_round INTEGER NOT NULL DEFAULT 0;
-- Source changes are recorded in the same transaction as a successful write.
CREATE TRIGGER embedding_document_insert AFTER INSERT ON documents BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
CREATE TRIGGER embedding_document_update AFTER UPDATE OF body, title, document_type, series_name, status, draft_visible ON documents
WHEN NEW.body != OLD.body OR NEW.title != OLD.title OR NEW.document_type != OLD.document_type
 OR NEW.series_name != OLD.series_name OR NEW.status != OLD.status OR NEW.draft_visible != OLD.draft_visible BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
CREATE TRIGGER embedding_document_delete AFTER DELETE ON documents BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
CREATE TRIGGER embedding_tag_insert AFTER INSERT ON document_tags BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
CREATE TRIGGER embedding_tag_delete AFTER DELETE ON document_tags BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
CREATE TRIGGER embedding_tag_update AFTER UPDATE OF name ON tags WHEN NEW.name != OLD.name BEGIN
 UPDATE embedding_index_maintenance SET change_generation = change_generation + 1,
 changed_at = CAST((julianday('now') - 2440587.5) * 86400000 AS INTEGER);
END;
"#;

pub(super) const SAVE_QUIET_MS: i64 = 60_000;
const RETRY_DELAY_MS: i64 = 300_000;

pub(super) fn claim_maintenance_at(
    vault_path: &Path,
    local_date: &str,
    base_url: &str,
    model: &str,
    now: i64,
) -> Result<Option<bool>, String> {
    let mut connection = crate::storage::open_database(vault_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法开始索引检查：{error}"))?;
    let record = read_maintenance_record(&tx)?;
    let (generation, checked, changed_at, endpoint, failures, retry_at): (i64, i64, i64, String, i64, Option<i64>) = tx.query_row(
        "SELECT change_generation, checked_generation, changed_at, last_check_base_url, failure_count, retry_at
         FROM embedding_index_maintenance WHERE singleton_id = 1", [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    ).map_err(|error| format!("无法读取索引调度：{error}"))?;
    let config_changed = record.last_check_model != model
        || endpoint != base_url
        || record.last_check_core_version != EMBEDDING_INDEX_CORE_VERSION;
    if !config_changed {
        // Manual-intervention failures remain paused across windows/restarts.
        // Recoverable failures retain a fixed retry deadline, never a budget.
        if (failures > 0
            && retry_at.is_none()
            && !record.last_error.as_deref().is_some_and(transient_failure))
            || retry_at.is_some_and(|at| now < at)
            || (generation != checked && now < changed_at.saturating_add(SAVE_QUIET_MS))
            || (generation == checked
                && retry_at.is_none()
                && matches!(record.state.as_str(), "updated" | "up_to_date"))
        {
            return Ok(None);
        }
    }
    let rebuild = endpoint != base_url
        || record.successful_model != model
        || record.successful_core_version != EMBEDDING_INDEX_CORE_VERSION;
    if endpoint != base_url {
        // Identical model names at different endpoints do not prove identical
        // vectors. Mark old cache entries stale before incremental writes, so a
        // retry can keep completed new entries without reusing the old endpoint.
        tx.execute("UPDATE document_embedding_chunks SET core_version=0", [])
            .map_err(|error| format!("无法标记旧来源向量：{error}"))?;
    }
    tx.execute("UPDATE embedding_index_maintenance SET last_check_local_date = CASE WHEN ?1 = '' THEN date('now','localtime') ELSE ?1 END,
        last_check_model = ?2, last_check_core_version = ?3, last_check_base_url = ?4,
        state = 'updating', started_at = ?5, finished_at = NULL, checked_generation = change_generation,
        failure_count = CASE WHEN ?6 THEN 0 ELSE failure_count END,
        retry_at = NULL WHERE singleton_id = 1",
        params![local_date, model, EMBEDDING_INDEX_CORE_VERSION, base_url, now, config_changed],
    ).map_err(|error| format!("无法登记索引更新：{error}"))?;
    tx.commit()
        .map_err(|error| format!("无法提交索引检查：{error}"))?;
    Ok(Some(rebuild))
}

pub(super) fn transient_failure(error: &str) -> bool {
    // An unrecognised error is not evidence that human intervention is needed.
    // Keep retrying at the bounded cadence; only explicit configuration, model
    // compatibility, or storage-repair failures pause automatic maintenance.
    let status = error
        .strip_prefix("HTTP ")
        .and_then(|rest| rest.get(..3))
        .and_then(|code| code.parse::<u16>().ok());
    if matches!(
        status,
        Some(400 | 401 | 403 | 404 | 405 | 406 | 410 | 413 | 414 | 415 | 422)
    ) {
        return false;
    }
    ![
        "Ollama 地址不能为空",
        "Ollama 地址格式无效",
        "当前 Ollama 地址只支持",
        "Ollama 地址不能包含",
        "Ollama 地址应填写",
        "尚未选择 AI 模型",
        "AI 模型名称无效",
        "模型向量维度已经变化",
        "database or disk is full",
        "attempt to write a readonly database",
        "database disk image is malformed",
        "file is not a database",
        "Permission denied",
        "Access is denied",
        "拒绝访问",
    ]
    .iter()
    .any(|message| error.contains(message))
}

pub(super) fn record_failure_at(vault_path: &Path, error: &str, now: i64) -> Result<(), String> {
    crate::diagnostics::failure_at(vault_path, "index.maintenance", error);
    let mut connection = crate::storage::open_database(vault_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法记录索引失败：{error}"))?;
    let retry_at = if transient_failure(error) {
        Some(now.saturating_add(RETRY_DELAY_MS))
    } else {
        None
    };
    tx.execute("UPDATE embedding_index_maintenance SET state = 'failed', finished_at = ?1,
        last_error = ?2, failure_round = failure_round + CASE WHEN failure_count = 0 THEN 1 ELSE 0 END,
        failure_count = failure_count + 1, retry_at = ?3 WHERE singleton_id = 1",
        params![now, error.chars().take(MAINTENANCE_ERROR_CHARACTER_LIMIT).collect::<String>(), retry_at])
        .map_err(|error| format!("无法保存索引失败：{error}"))?;
    tx.commit()
        .map_err(|error| format!("无法提交索引失败：{error}"))
}

pub(super) fn claim_failure_notice_at(vault_path: &Path) -> Result<Option<String>, String> {
    let mut connection = crate::storage::open_database(vault_path)?;
    let tx = connection
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|error| format!("无法确认索引提醒：{error}"))?;
    let changed = tx
        .execute(
            "UPDATE embedding_index_maintenance SET notified_round = failure_round
        WHERE singleton_id = 1 AND state = 'failed' AND (retry_at IS NULL OR failure_count >= 2)
        AND failure_round > notified_round",
            [],
        )
        .map_err(|error| format!("无法确认索引提醒：{error}"))?;
    let notice = if changed > 0 {
        read_maintenance_record(&tx)?.last_error
    } else {
        None
    };
    tx.commit()
        .map_err(|error| format!("无法提交索引提醒：{error}"))?;
    Ok(notice)
}

pub(super) fn automatic_report_at(
    vault_path: &Path,
    model: &str,
    outcome: &str,
    rebuilt: bool,
    include_status: bool,
) -> Result<DailyEmbeddingMaintenanceReport, String> {
    let connection = crate::storage::open_database(vault_path)?;
    let record = read_maintenance_record(&connection)?;
    Ok(DailyEmbeddingMaintenanceReport {
        outcome: outcome.to_string(),
        rebuilt,
        status: if include_status {
            Some(embedding_index_status_at(vault_path, model)?)
        } else {
            None
        },
        maintenance_state: record.state,
        notice: claim_failure_notice_at(vault_path)?,
    })
}
