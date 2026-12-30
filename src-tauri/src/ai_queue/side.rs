#[cfg(test)]
mod tests;

use super::*;
use crate::storage::side_drafts::passages;
use rusqlite::Transaction;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SideTarget {
    pub(crate) id: String,
    pub(crate) library_id: String,
    revision: i64,
    pub(super) name: String,
}

pub(crate) fn target(options: &Value) -> Result<Option<SideTarget>, String> {
    options
        .get("sideDraft")
        .map(|value| {
            serde_json::from_value(value.clone()).map_err(|_| "侧稿任务目标无效".to_string())
        })
        .transpose()
}

impl SideTarget {
    pub(crate) fn check(&self, db: &Connection, owner: &str) -> Result<String, String> {
        Ok(self.parts(db, owner)?.0)
    }

    /// The side draft as it is read, and where it shows passages of the manuscript.
    pub(crate) fn parts(
        &self,
        db: &Connection,
        owner: &str,
    ) -> Result<(String, Vec<std::ops::Range<usize>>), String> {
        let raw: String = db.query_row(
            "SELECT s.body FROM side_drafts s JOIN public_documents d ON d.id=s.document_id
             WHERE d.id=?1 AND s.id=?2 AND s.revision=?3 AND s.name=?4 AND s.archived_at IS NULL AND d.status!='trashed' AND trim(s.body)!=''",
            params![owner,self.id,self.revision,self.name], |r| r.get(0)
        ).optional().map_err(|e| e.to_string())?
         .ok_or_else(|| "侧稿已变动或移走，请按当前侧稿重新发起任务".to_string())?;
        let (shown, spans) = passages::expand(db, &self.id, &raw)?;
        Ok((shown, spans.into_iter().map(|span| span.shown).collect()))
    }
}

pub(crate) fn running_target(
    root: &Path,
    id: &str,
    owner: &str,
    attempt: Option<i64>,
) -> Result<Option<SideTarget>, String> {
    let Some(attempt) = attempt else {
        return Ok(None);
    };
    let db = open_database(root)?;
    let options: String = db.query_row(
        "SELECT options_json FROM ai_jobs WHERE id=?1 AND document_id=?2 AND attempt_count=?3 AND status='running'",
        params![id,owner,attempt], |r|r.get(0)
    ).map_err(|_| "AI 任务已不再运行，请重新检查队列".to_string())?;
    target(&parse_json(&options, "任务参数")?)
}

fn apply(tx: &Transaction<'_>, job: &AiJob, target: &SideTarget) -> Result<(), String> {
    if job.status != "awaiting_review" {
        return Err("只有待确认的侧稿结果可以应用".into());
    }
    let mut body = target.check(tx, &job.document_id)?;
    let result = job.result.as_ref().ok_or("侧稿候选已失效")?;
    let now = now_millis()?;
    let mut name = target.name.clone();
    match job.kind.as_str() {
        "title" => {
            name = validate_ai_title(
                result["candidate"]["title"]
                    .as_str()
                    .ok_or("拟题结果无效")?,
            )?;
        }
        "polish" => {
            let selected = &job.options["selection"];
            let byte = |field: &str| {
                selected[field]
                    .as_u64()
                    .and_then(|n| usize::try_from(n).ok())
                    .and_then(|offset| crate::paragraph_refs::byte_at_utf16(&body, offset))
            };
            let start = byte("selectionStart").ok_or("原选区无效")?;
            let end = byte("selectionEnd").ok_or("原选区无效")?;
            let original = body.get(start..end).ok_or("原选区无效")?;
            if result["originalText"].as_str() != Some(original) {
                return Err("原选区已变动".into());
            }
            let revised = result["proposal"]["revisedText"]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                .ok_or("润色结果无效")?;
            crate::ai::reference_text::preserve_polish_markers(original, revised)?;
            body.replace_range(start..end, revised);
        }
        _ => return Err("侧稿任务类型无效".into()),
    }
    crate::storage::side_drafts::history::checkpoint(tx, &target.id, now, "ai")?;
    tx.execute("UPDATE side_drafts SET name=?1,revision=revision+1,updated_at=?2 WHERE id=?3 AND document_id=?4",
        params![name,now,target.id,job.document_id]).map_err(|e|e.to_string())?;
    if job.kind == "polish" {
        let body = passages::adopt(tx, &target.id, &body)?;
        tx.execute("UPDATE side_drafts SET body=?1 WHERE id=?2", params![body, target.id])
            .map_err(|e| e.to_string())?;
        crate::paragraph_refs::sync_source(tx, &target.id, &body)?;
        passages::prune(tx, &job.document_id, &target.id, &body, now)?;
    }
    tx.execute(
        "UPDATE ai_jobs SET status='applied',finished_at=?1 WHERE id=?2",
        params![now, job.id],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub(super) fn apply_at(root: &Path, library_id: &str, job_id: &str) -> Result<(), String> {
    let mut db = open_database(root)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let job = get_ai_job(&tx, job_id)?;
    let target = target(&job.options)?.ok_or("只有侧稿任务可以应用到侧稿")?;
    if target.library_id != library_id {
        return Err("AI 候选来自其他想法库".into());
    }
    apply(&tx, &job, &target)?;
    tx.commit().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn apply_side_ai_job(
    window: WebviewWindow,
    library_id: String,
    job_id: String,
) -> Result<(), String> {
    let binding = window
        .state::<crate::library_registry::LibraryRegistry>()
        .context_for_window(window.label())?;
    if binding.library_id != library_id {
        return Err("当前窗口已切换想法库".into());
    }
    crate::diagnostics::blocking_request(window, "apply_side_ai_job", None, move |root| {
        if Path::new(&binding.library_path) != root {
            return Err("当前窗口已切换想法库".into());
        }
        apply_at(&root, &library_id, &job_id)
    })
    .await
}
