use crate::storage::side_drafts::passages;
use crate::storage::{bound_library_id, ensure_vault_ready_at, now_millis, open_database};
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};
use tauri::WebviewWindow;
use uuid::Uuid;

pub(crate) const MIGRATION: &str = "
CREATE TABLE paragraph_refs (
 id TEXT PRIMARY KEY,
 document_id TEXT NOT NULL,
 side_id TEXT,
 excerpt TEXT NOT NULL,
 start_byte INTEGER,
 end_byte INTEGER,
 concealed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX paragraph_refs_source ON paragraph_refs(document_id,side_id);
CREATE INDEX paragraph_refs_side ON paragraph_refs(side_id) WHERE side_id IS NOT NULL;
CREATE TABLE paragraph_source_changes (
 source_id TEXT PRIMARY KEY,
 previous_body TEXT NOT NULL,
 writes INTEGER NOT NULL
);
CREATE TRIGGER paragraph_document_change AFTER UPDATE OF body ON documents
WHEN OLD.body != NEW.body AND EXISTS(SELECT 1 FROM paragraph_refs WHERE document_id=NEW.id AND side_id IS NULL AND start_byte IS NOT NULL)
BEGIN
 INSERT INTO paragraph_source_changes VALUES(NEW.id,OLD.body,1)
 ON CONFLICT(source_id) DO UPDATE SET writes=writes+1;
END;
CREATE TRIGGER paragraph_side_change AFTER UPDATE OF body ON side_drafts
WHEN OLD.body != NEW.body AND EXISTS(SELECT 1 FROM paragraph_refs WHERE side_id=NEW.id AND start_byte IS NOT NULL)
BEGIN
 INSERT INTO paragraph_source_changes VALUES(NEW.id,OLD.body,1)
 ON CONFLICT(source_id) DO UPDATE SET writes=writes+1;
END;
CREATE TRIGGER paragraph_source_deleted BEFORE DELETE ON documents BEGIN
 DELETE FROM paragraph_source_changes WHERE source_id=OLD.id;
 UPDATE paragraph_refs SET start_byte=NULL,end_byte=NULL WHERE document_id=OLD.id;
END;
CREATE TRIGGER paragraph_side_deleted BEFORE DELETE ON side_drafts BEGIN
 DELETE FROM paragraph_source_changes WHERE source_id=OLD.id;
 UPDATE paragraph_refs SET start_byte=NULL,end_byte=NULL WHERE side_id=OLD.id;
END;";

fn sql(error: rusqlite::Error) -> String {
    format!("无法读取或保存段落引用：{error}")
}

// Start at every line boundary so repeated, overlapping multi-line selections
// ("x\nx" within "x\nx\nx") count as distinct possible destinations.
fn paragraph_hits(text: &str, paragraph: &str) -> (usize, usize) {
    let mut hits = std::iter::once(0)
        .chain(text.match_indices('\n').map(|(i, _)| i + 1))
        .filter(|start| {
            text[*start..]
                .strip_prefix(paragraph)
                .is_some_and(|tail| tail.is_empty() || tail.starts_with('\n'))
        });
    match hits.next() {
        Some(first) => (1 + hits.count(), first),
        None => (0, 0),
    }
}

/// Map a saved range through a contiguous edit. The two possible placements of
/// an edit among repeated characters must agree; deleting one of two identical
/// paragraphs must never attach the old quote to its surviving twin.
fn rebase(old: &str, new: &str, from: usize, to: usize) -> Option<(usize, usize)> {
    if from >= to || old.get(from..to).is_none() {
        return None;
    }
    if old == new {
        return Some((from, to));
    }
    let line_from = old[..from].rfind('\n').map_or(0, |i| i + 1);
    let line_to = old[to..].find('\n').map_or(old.len(), |i| to + i);
    let paragraph = &old[line_from..line_to];
    let (before, _) = paragraph_hits(old, paragraph);
    let (after, at) = paragraph_hits(new, paragraph);
    if before == 1 && after == 1 {
        // A longer neighbouring paragraph can be shortened to the exact quote
        // while the original is removed. Its lost occurrence makes even an
        // otherwise unique whole-line match ambiguous.
        let old_copies = old.matches(paragraph).count();
        if old_copies > 1 && new.matches(paragraph).count() < old_copies {
            return None;
        }
        // Disjoint edits in one autosave may surround an unchanged passage.
        return Some((at + from - line_from, at + to - line_from));
    }
    if before != after && before.max(after) > 1 {
        // A second simultaneous edit elsewhere may make a surviving twin look
        // like an unchanged prefix. Do not silently adopt that twin.
        return None;
    }
    let prefix: usize = old
        .chars()
        .zip(new.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum();
    let suffix: usize = old
        .chars()
        .rev()
        .zip(new.chars().rev())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum();
    let common_limit = old.len().min(new.len());
    let map = |p: usize, s: usize| -> Option<(usize, usize)> {
        let old_end = old.len() - s;
        let new_end = new.len() - s;
        if to <= p {
            return Some((from, to));
        }
        if from >= old_end {
            return Some((new_end + (from - old_end), new_end + (to - old_end)));
        }
        if from >= p && to <= old_end {
            return None;
        }
        let start = if from <= p { from } else { new_end };
        let end = if to >= old_end {
            new_end + (to - old_end)
        } else {
            p
        };
        (start < end).then_some((start, end))
    };
    let left = map(prefix.min(common_limit - suffix), suffix);
    let right = map(prefix, suffix.min(common_limit - prefix));
    let (start, end) = (left == right).then_some(left).flatten()?;
    let a = new[..start].rfind('\n').map_or(0, |at| at + 1);
    let b = new[end..].find('\n').map_or(new.len(), |at| end + at);
    let destination = &new[a..b];
    let selected = &old[from..to];
    if destination != paragraph {
        if paragraph_hits(old, destination).0 > 0 {
            return None;
        }
        let confined_to_paragraph = old[..line_from] == new[..a] && old[line_to..] == new[b..];
        if !confined_to_paragraph {
            // The text diff spans other paragraphs too. A common character
            // prefix can now be the remains of an entirely different passage.
            // Across such edits only positively identify a unique selection.
            if old.find(selected) != old.rfind(selected) {
                return None;
            }
            let exact = new.get(start..end) == Some(selected)
                && new.find(selected) == Some(start)
                && new.rfind(selected) == Some(start);
            let same_neighbour = |left: Option<&str>, right: Option<&str>| match (left, right) {
                (None, None) => true,
                (Some(x), Some(y)) => {
                    x == y && paragraph_hits(old, x).0 == 1 && paragraph_hits(new, x).0 == 1
                }
                _ => false,
            };
            let previous = same_neighbour(
                old[..line_from]
                    .lines()
                    .rev()
                    .find(|line| !line.trim().is_empty()),
                new[..a].lines().rev().find(|line| !line.trim().is_empty()),
            );
            let next = same_neighbour(
                old[line_to..].lines().find(|line| !line.trim().is_empty()),
                new[b..].lines().find(|line| !line.trim().is_empty()),
            );
            if !exact && !(previous && next) {
                return None;
            }
        }
    }
    let twins = paragraph.matches(selected).count();
    if twins > 1 {
        if destination.matches(selected).count() != twins {
            return None;
        }
    }
    Some((start, end))
}

fn pending(db: &Connection, id: &str) -> Result<Option<(String, i64)>, String> {
    db.query_row(
        "SELECT previous_body,writes FROM paragraph_source_changes WHERE source_id=?1",
        [id],
        |r| Ok((editor_body(r.get(0)?), r.get(1)?)),
    )
    .optional()
    .map_err(sql)
}

// CodeMirror represents CRLF and bare CR as one LF even when an older vault
// still stores the original line endings. All anchor offsets use its text.
fn normalized_lines(text: &str) -> Option<String> {
    text.contains('\r')
        .then(|| text.replace("\r\n", "\n").replace('\r', "\n"))
}

fn editor_body(raw: String) -> String {
    normalized_lines(&raw).unwrap_or(raw)
}

fn offset(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<Option<usize>> {
    Ok(row
        .get::<_, Option<i64>>(column)?
        .and_then(|value| usize::try_from(value).ok()))
}

fn sql_offset(value: usize) -> Result<i64, String> {
    i64::try_from(value).map_err(|_| "引用位置超出可存储范围".into())
}

/// Called in the same transaction as the text write. Triggers leave a journal
/// for writes from older import paths, so a read can also resolve them safely.
pub(crate) fn sync_source(tx: &Transaction<'_>, id: &str, body: &str) -> Result<(), String> {
    let Some((old, writes)) = pending(tx, id)? else {
        return Ok(());
    };
    let normalized = normalized_lines(body);
    let body = normalized.as_deref().unwrap_or(body);
    let mut statement = tx
        .prepare(
            "SELECT id,start_byte,end_byte FROM paragraph_refs
         WHERE (side_id=?1 OR (document_id=?1 AND side_id IS NULL)) AND start_byte IS NOT NULL",
        )
        .map_err(sql)?;
    let anchors = statement
        .query_map([id], |r| {
            Ok((r.get::<_, String>(0)?, offset(r, 1)?, offset(r, 2)?))
        })
        .map_err(sql)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(sql)?;
    drop(statement);
    for (anchor, from, to) in anchors {
        let range = from
            .zip(to)
            .filter(|_| writes == 1)
            .and_then(|(a, b)| rebase(&old, body, a, b));
        tx.execute(
            "UPDATE paragraph_refs SET start_byte=?1,end_byte=?2 WHERE id=?3",
            params![
                range.map(|r| sql_offset(r.0)).transpose()?,
                range.map(|r| sql_offset(r.1)).transpose()?,
                anchor
            ],
        )
        .map_err(sql)?;
    }
    tx.execute(
        "DELETE FROM paragraph_source_changes WHERE source_id=?1",
        [id],
    )
    .map_err(sql)?;
    Ok(())
}

pub(crate) fn relocate_body(
    tx: &Transaction<'_>,
    document_id: &str,
    from_side: Option<&str>,
    to_side: Option<&str>,
) -> Result<(), String> {
    let old_id = from_side.unwrap_or(document_id);
    if pending(tx, old_id)?.is_some() {
        let source = source_body(tx, document_id, from_side)?.ok_or("段落引用来源已改变")?;
        sync_source(tx, old_id, &source.1)?;
    }
    tx.execute(
        "UPDATE paragraph_refs SET side_id=?1 WHERE document_id=?2 AND side_id IS ?3",
        params![to_side, document_id, from_side],
    )
    .map_err(sql)?;
    Ok(())
}

fn source_body(
    db: &Connection,
    document_id: &str,
    side: Option<&str>,
) -> Result<Option<(String, String)>, String> {
    match side {
        Some(id) => db.query_row(
            "SELECT d.title||' ／ '||s.name,s.body FROM side_drafts s JOIN documents d ON d.id=s.document_id
             WHERE d.id=?1 AND s.id=?2 AND d.status!='trashed'",params![document_id,id],|r|Ok((r.get(0)?,r.get(1)?))),
        None => db.query_row("SELECT title,body FROM documents WHERE id=?1 AND status!='trashed'",[document_id],
            |r|Ok((r.get(0)?,r.get(1)?))),
    }.optional().map(|row| row.map(|(title, body)| (title, editor_body(body)))).map_err(sql)
}

pub(crate) fn byte_at_utf16(text: &str, at: usize) -> Option<usize> {
    let mut units = 0;
    for (i, ch) in text.char_indices() {
        if units == at {
            return Some(i);
        }
        units += ch.len_utf16();
        if units > at {
            return None;
        }
    }
    (units == at).then_some(text.len())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureInput {
    source_id: String,
    expected_body: String,
    from: usize,
    to: usize,
    annotate: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureReceipt {
    id: String,
    document_id: String,
    side_id: Option<String>,
    note_end: Option<usize>,
}

fn capture(tx: &Transaction<'_>, input: CaptureInput) -> Result<CaptureReceipt, String> {
    let parent: Option<String> = tx
        .query_row(
            "SELECT document_id FROM side_drafts WHERE id=?1 AND archived_at IS NULL",
            [&input.source_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(sql)?;
    let side = parent.as_ref().map(|_| input.source_id.as_str());
    let document_id = parent.as_deref().unwrap_or(&input.source_id);
    crate::privacy::require_public(tx, document_id)?;
    let (_, body) = source_body(tx, document_id, side)?.ok_or("引用来源不可用")?;
    let (shown, spans) = match side {
        Some(side) => passages::expand(tx, side, &body)?,
        None => (body.clone(), Vec::new()),
    };
    if shown != input.expected_body {
        return Err("原文已变化，请重新选取要引用的文字。".into());
    }
    let from = byte_at_utf16(&shown, input.from).ok_or("选区起点失效")?;
    let to = byte_at_utf16(&shown, input.to).ok_or("选区终点失效")?;
    if side.is_none()
        && passages::hidden_ranges(tx, document_id, &body)?
            .iter()
            .any(|range| from < range.end && to > range.start)
    {
        return Err("选中的文字之间有收进侧稿的段落，请分开选取。".into());
    }
    // A passage set aside is a part of the manuscript, so that is what the reference points to.
    let passage = spans
        .iter()
        .find(|span| from >= span.shown.start && to <= span.shown.end);
    let (side, body, from, to) = if let Some(span) = passage {
        let (_, main) = source_body(tx, document_id, None)?.ok_or("引用来源不可用")?;
        let start = passages::start_in_main(tx, document_id, &main, &span.id)?
            .ok_or("原文已变化，请重新选取要引用的文字。")?;
        let shift = |at: usize| at - span.shown.start + start;
        (None, main, shift(from), shift(to))
    } else {
        if spans.iter().any(|s| from < s.shown.end && to > s.shown.start) {
            return Err("请分别选取摘录的段落和自己写的文字。".into());
        }
        let raw = |at| passages::to_raw(&spans, at).ok_or("选区失效");
        (side, body, raw(from)?, raw(to)?)
    };
    let excerpt = body
        .get(from..to)
        .filter(|s| !s.trim().is_empty())
        .ok_or("请选择要引用的文字。")?;
    sync_source(tx, side.unwrap_or(document_id), &body)?;
    let (start, end) = (sql_offset(from)?, sql_offset(to)?);
    let existing: Option<String> = tx
        .query_row(
            "SELECT id FROM paragraph_refs WHERE document_id=?1 AND side_id IS ?2 AND
         start_byte=?3 AND end_byte=?4 AND excerpt=?5 AND concealed=0 LIMIT 1",
            params![document_id, side, start, end, excerpt],
            |row| row.get(0),
        )
        .optional()
        .map_err(sql)?;
    let id = match existing {
        Some(id) => id,
        None => {
            let id = Uuid::now_v7().to_string();
            tx.execute(
                "INSERT INTO paragraph_refs(id,document_id,side_id,excerpt,start_byte,end_byte)
                VALUES(?1,?2,?3,?4,?5,?6)",
                params![id, document_id, side, excerpt, start, end],
            )
            .map_err(sql)?;
            id
        }
    };
    let (note_side, end) = if input.annotate {
        let (side_id, note) = crate::storage::side_drafts::append_annotation(
            tx,
            document_id,
            &format!("[[tr-ref:{id}]]"),
            now_millis()?,
        )?;
        (Some(side_id), Some(note.encode_utf16().count()))
    } else {
        (None, None)
    };
    Ok(CaptureReceipt {
        id,
        document_id: document_id.into(),
        side_id: note_side,
        note_end: end,
    })
}

#[tauri::command]
pub async fn capture_paragraph_reference(
    window: WebviewWindow,
    library_id: String,
    input: CaptureInput,
) -> Result<CaptureReceipt, String> {
    if bound_library_id(&window)? != library_id {
        return Err("当前窗口已经切换想法库".into());
    }
    crate::diagnostics::blocking_request(window, "capture_paragraph_reference", None, move |root| {
        ensure_vault_ready_at(&root)?;
        let mut db = open_database(&root)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        let receipt = capture(&tx, input)?;
        tx.commit().map_err(sql)?;
        Ok(receipt)
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParagraphReference {
    id: String,
    state: &'static str,
    excerpt: Option<String>,
    title: Option<String>,
    document_id: Option<String>,
    side_id: Option<String>,
    from: Option<usize>,
    to: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source_body: Option<String>,
}

fn resolve(db: &Connection, id: &str, for_navigation: bool) -> Result<ParagraphReference, String> {
    let mut result = ParagraphReference {
        id: id.into(),
        state: "unknown",
        excerpt: None,
        title: None,
        document_id: None,
        side_id: None,
        from: None,
        to: None,
        source_body: None,
    };
    let excerpt = match visible_excerpt(db, id)? {
        SavedExcerpt::Unknown => return Ok(result),
        SavedExcerpt::Private => {
            result.state = "private";
            return Ok(result);
        }
        SavedExcerpt::Public(text) => text,
    };
    let (parent, side, from, to) = db
        .query_row(
            "SELECT document_id,side_id,start_byte,end_byte FROM paragraph_refs WHERE id=?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    offset(r, 2)?,
                    offset(r, 3)?,
                ))
            },
        )
        .map_err(sql)?;
    result.excerpt = Some(redact_for_external(db, &excerpt)?);
    result.state = "missing";
    let Some((title, body)) = source_body(db, &parent, side.as_deref())? else {
        return Ok(result);
    };
    result.title = Some(title);
    let Some((mut start, mut end)) = from.zip(to) else {
        return Ok(result);
    };
    if let Some((old, writes)) = pending(db, side.as_deref().unwrap_or(&parent))? {
        let Some(range) = (writes == 1)
            .then(|| rebase(&old, &body, start, end))
            .flatten()
        else {
            return Ok(result);
        };
        (start, end) = range;
    }
    if body.get(start..end).is_none() {
        return Ok(result);
    }
    // The editor shows a side draft with its passages in place of their markers.
    let body = match side.as_deref() {
        Some(side) => {
            let (shown, spans) = passages::expand(db, side, &body)?;
            start = passages::to_shown(&spans, start);
            end = passages::to_shown(&spans, end);
            shown
        }
        None => body,
    };
    result.state = "available";
    result.from = Some(body[..start].encode_utf16().count());
    result.to = Some(result.from.unwrap_or(0) + body[start..end].encode_utf16().count());
    result.document_id = Some(parent);
    result.side_id = side;
    if for_navigation {
        result.source_body = Some(body);
    }
    Ok(result)
}

#[tauri::command]
pub async fn read_paragraph_references(
    window: WebviewWindow,
    library_id: String,
    ids: Vec<String>,
    for_navigation: Option<bool>,
) -> Result<Vec<ParagraphReference>, String> {
    if bound_library_id(&window)? != library_id {
        return Err("当前窗口已经切换想法库".into());
    }
    crate::diagnostics::blocking_request(window, "read_paragraph_references", None, move |root| {
        if ids.len() > 256 {
            return Err("一次最多查询 256 个段落引用".into());
        }
        ensure_vault_ready_at(&root)?;
        let mut db = open_database(&root)?;
        let tx = db.transaction().map_err(sql)?;
        ids.iter()
            .map(|id| resolve(&tx, id, for_navigation.unwrap_or(false) && ids.len() == 1))
            .collect()
    })
    .await
}

enum SavedExcerpt {
    Unknown,
    Private,
    Public(String),
}

fn visible_excerpt(db: &Connection, id: &str) -> Result<SavedExcerpt, String> {
    let row: Option<Option<String>> = db.query_row(
        "SELECT CASE WHEN concealed=1 OR EXISTS(SELECT 1 FROM private_documents p WHERE p.document_id=r.document_id)
         THEN NULL ELSE excerpt END FROM paragraph_refs r WHERE id=?1", [id], |r|r.get(0)).optional().map_err(sql)?;
    Ok(match row {
        None => SavedExcerpt::Unknown,
        Some(None) => SavedExcerpt::Private,
        Some(Some(text))
            if crate::resource_maintenance::excerpt_has_private_resource(db, &text)? =>
        {
            SavedExcerpt::Private
        }
        Some(Some(text)) => SavedExcerpt::Public(text),
    })
}

pub(crate) fn expand_for_output(db: &Connection, text: &str) -> Result<String, String> {
    replace_markers(text, |id| match visible_excerpt(db, id)? {
        SavedExcerpt::Public(excerpt) => redact_for_external(db, &excerpt),
        SavedExcerpt::Private => Ok("〔私密引用〕".into()),
        SavedExcerpt::Unknown => Ok("〔引用来源不可用〕".into()),
    })
}

pub(crate) fn redact_for_external(db: &Connection, text: &str) -> Result<String, String> {
    replace_markers(text, |id| {
        Ok(
            if matches!(visible_excerpt(db, id)?, SavedExcerpt::Private) {
                "〔私密引用〕".into()
            } else {
                format!("[[tr-ref:{id}]]")
            },
        )
    })
}

pub(crate) fn marker_is_private(db: &Connection, id: &str) -> Result<bool, String> {
    Ok(matches!(visible_excerpt(db, id)?, SavedExcerpt::Private))
}

pub(crate) fn visit_markers(
    text: &str,
    mut visit: impl FnMut(std::ops::Range<usize>, &str) -> Result<(), String>,
) -> Result<(), String> {
    let mut offset = 0;
    while let Some(next) = text[offset..].find("[[tr-ref:") {
        let start = offset + next;
        offset = start + "[[tr-ref:".len();
        let rest = &text[offset..];
        if let Some(id) = rest
            .get(..36)
            .filter(|id| Uuid::parse_str(id).is_ok() && rest[36..].starts_with("]]"))
        {
            offset += 38;
            visit(start..offset, &id.to_ascii_lowercase())?;
        }
    }
    Ok(())
}

fn replace_markers(
    text: &str,
    mut replace: impl FnMut(&str) -> Result<String, String>,
) -> Result<String, String> {
    let mut copied = 0;
    let mut out = String::with_capacity(text.len());
    visit_markers(text, |range, id| {
        out.push_str(&text[copied..range.start]);
        out.push_str(&replace(id)?);
        copied = range.end;
        Ok(())
    })?;
    out.push_str(&text[copied..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library(body: &str) -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("PRAGMA foreign_keys=ON;
            CREATE TABLE documents(id TEXT PRIMARY KEY,title TEXT,body TEXT,status TEXT DEFAULT 'active',
                cleanup_protected INTEGER, blank_draft_recyclable INTEGER, draft_visible INTEGER);").unwrap();
        db.execute_batch(crate::storage::side_drafts::MIGRATION)
            .unwrap();
        db.execute_batch(passages::MIGRATION).unwrap();
        db.execute_batch(crate::storage::side_drafts::history::MIGRATION)
            .unwrap();
        db.execute_batch(crate::storage::side_drafts::archive::MIGRATION)
            .unwrap();
        db.execute_batch(MIGRATION).unwrap();
        db.execute_batch(crate::privacy::MIGRATION).unwrap();
        db.execute(
            "INSERT INTO documents(id,title,body) VALUES('main','桥头来信',?1)",
            [body],
        )
        .unwrap();
        db
    }

    fn input(body: &str, selected: &str, annotate: bool) -> CaptureInput {
        let from = body[..body.find(selected).unwrap()].encode_utf16().count();
        CaptureInput {
            source_id: "main".into(),
            expected_body: body.into(),
            from,
            to: from + selected.encode_utf16().count(),
            annotate,
        }
    }

    #[test]
    fn quote_survives_edits_deletion_and_ambiguous_duplicates() {
        let original = "😀起点\n天晴再过桥\n尾声";
        let mut db = library(original);
        let tx = db.transaction().unwrap();
        let id = capture(&tx, input(original, "天晴再过桥", false))
            .unwrap()
            .id;
        let changed = "桥前😀起点\n天晴再过旧桥\n尾声";
        // Editing within the quote maps once and a prefix edit then moves it.
        let intermediate = "😀起点\n天晴再过旧桥\n尾声";
        for new in [intermediate, changed] {
            tx.execute("UPDATE documents SET body=?1 WHERE id='main'", [new])
                .unwrap();
            sync_source(&tx, "main", new).unwrap();
        }
        let current = resolve(&tx, &id, true).unwrap();
        assert_eq!(current.excerpt.as_deref(), Some("天晴再过桥"));
        assert_eq!(current.source_body.as_deref(), Some(changed));
        let (from, to) = (current.from.unwrap(), current.to.unwrap());
        assert_eq!(
            &changed[byte_at_utf16(changed, from).unwrap()..byte_at_utf16(changed, to).unwrap()],
            "天晴再过旧桥"
        );
        let without_quote = "桥前😀起点\n尾声";
        tx.execute(
            "UPDATE documents SET body=?1 WHERE id='main'",
            [without_quote],
        )
        .unwrap();
        sync_source(&tx, "main", without_quote).unwrap();
        assert_eq!(resolve(&tx, &id, false).unwrap().state, "missing");
        assert_eq!(
            expand_for_output(&tx, &format!("甲[[tr-ref:{id}]]乙")).unwrap(),
            "甲天晴再过桥乙"
        );
        assert_eq!(rebase("重复\n重复", "重复", 0, "重复".len()), None);
        // Removing a twin while also editing the suffix must not fool a prefix match.
        assert_eq!(
            rebase(
                "甲\n重\n乙\n重\n丙",
                "甲\n重\n丙！",
                "甲\n".len(),
                "甲\n重".len()
            ),
            None
        );
        assert_eq!(
            rebase("重复\n重复", "重复", "重复\n".len(), "重复\n重复".len()),
            None
        );
        assert_eq!(
            rebase(
                "甲\n唯一\n乙",
                "前\n唯一\n后",
                "甲\n".len(),
                "甲\n唯一".len()
            ),
            Some(("前\n".len(), "前\n唯一".len()))
        );
        assert_eq!(byte_at_utf16("😀", 1), None);
    }

    #[test]
    fn annotations_follow_the_owned_side_and_return_on_undo() {
        let body = "门口的青石很滑。";
        let mut db = library(body);
        let tx = db.transaction().unwrap();
        let first = capture(&tx, input(body, "门口", true)).unwrap();
        let second = capture(&tx, input(body, "青石", true)).unwrap();
        assert_eq!(first.side_id, second.side_id);
        let aside = first.side_id.unwrap();
        let (_, notes) = source_body(&tx, "main", Some(&aside)).unwrap().unwrap();
        assert!(notes.contains(&format!("[[tr-ref:{}]]", first.id)));
        assert_eq!(Some(notes.encode_utf16().count()), second.note_end);
        tx.execute(
            "INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
             VALUES('draft','main','草稿',?1,2,0,0)",
            [body],
        )
        .unwrap();
        relocate_body(&tx, "main", None, Some("draft")).unwrap();
        tx.execute("UPDATE documents SET body='' WHERE id='main'", [])
            .unwrap();
        sync_source(&tx, "main", "").unwrap();
        assert_eq!(
            resolve(&tx, &first.id, false).unwrap().side_id.as_deref(),
            Some("draft")
        );
        tx.execute("UPDATE documents SET body=?1 WHERE id='main'", [body])
            .unwrap();
        sync_source(&tx, "main", body).unwrap();
        relocate_body(&tx, "main", Some("draft"), None).unwrap();
        tx.execute("DELETE FROM side_drafts WHERE id='draft'", [])
            .unwrap();
        let restored = resolve(&tx, &first.id, true).unwrap();
        assert_eq!(
            (restored.state, restored.side_id, restored.from, restored.to),
            ("available", None, Some(0), Some(2))
        );
        let mut stale = input(body, "门口", true);
        stale.expected_body = "旧内容".into();
        assert!(capture(&tx, stale).is_err());
    }

    #[test]
    fn a_deleted_paragraph_never_becomes_its_neighbours_prefix() {
        let old = "首段\n\n潮位记录\n\n潮位记录的参考\n\n尾注";
        let quote = "潮位记录";
        let from = old.find(quote).unwrap();
        for changed in [
            "首段\n\n潮位记录的参考\n\n另加尾注",
            "首段\n\n潮位记录的新参考\n\n另加尾注",
            "首段\n\n潮位记录\n\n另加尾注",
        ] {
            assert_eq!(rebase(old, changed, from, from + quote.len()), None);
        }
        for original in ["潮位记录左岸", "左岸潮位记录", "左岸潮位记录草案"] {
            let source = old.replacen(quote, original, 1);
            let changed = "首段\n\n潮位记录的参考附录\n\n另加尾注";
            let from = source.find(quote).unwrap();
            assert_eq!(rebase(&source, changed, from, from + quote.len()), None);
        }
        let revised = old.replacen(quote, "潮位复核记录", 1);
        let (a, b) = rebase(old, &revised, from, from + quote.len()).unwrap();
        assert_eq!(&revised[a..b], "潮位复核记录");
        let padded = format!("前记\n{old}\n后记");
        let (a, b) = rebase(old, &padded, from, from + quote.len()).unwrap();
        assert_eq!(a, padded.find(quote).unwrap());
        assert_eq!(&padded[a..b], quote);
    }

    #[test]
    fn windows_line_endings_share_editor_offsets_through_save() {
        let original = "题头\r\n😀石桥\r落款";
        let normalized = "题头\n😀石桥\n落款";
        let mut db = library(original);
        let tx = db.transaction().unwrap();
        let id = capture(&tx, input(normalized, "石桥", false)).unwrap().id;
        let source = resolve(&tx, &id, true).unwrap();
        assert_eq!((source.from, source.to), (Some(5), Some(7)));
        assert_eq!(source.source_body.as_deref(), Some(normalized));
        let changed = format!("前言\r\n{original}");
        tx.execute("UPDATE documents SET body=?1", [&changed])
            .unwrap();
        sync_source(&tx, "main", &changed).unwrap();
        let shifted = resolve(&tx, &id, true).unwrap();
        assert_eq!((shifted.from, shifted.to), (Some(8), Some(10)));
    }

    #[test]
    fn outdated_public_excerpt_tracks_current_resource_visibility() {
        let uri = format!("{}{}", crate::file_snapshot::URI_PREFIX, Uuid::now_v7());
        let body = format!("[夜班联络表]({uri})");
        let mut db = library(&body);
        let tx = db.transaction().unwrap();
        tx.execute_batch("CREATE TABLE revisions(document_id TEXT,body TEXT);
            CREATE TABLE polish_candidates(document_id TEXT,original_body TEXT,revised_text TEXT,applied_body TEXT);").unwrap();
        let id = capture(&tx, input(&body, &body, false)).unwrap().id;
        let marker = format!("[[tr-ref:{id}]]");
        tx.execute(
            "INSERT INTO documents(id,title,body) VALUES('hidden','合成测试',?1)",
            [&uri],
        )
        .unwrap();
        tx.execute("INSERT INTO private_documents VALUES('hidden', 1)", [])
            .unwrap();
        assert_eq!(expand_for_output(&tx, &marker).unwrap(), body);
        tx.execute("UPDATE documents SET body='新版正文' WHERE id='main'", [])
            .unwrap();
        sync_source(&tx, "main", "新版正文").unwrap();
        assert_eq!(resolve(&tx, &id, true).unwrap().state, "private");
        assert_eq!(expand_for_output(&tx, &marker).unwrap(), "〔私密引用〕");
        assert_eq!(redact_for_external(&tx, &marker).unwrap(), "〔私密引用〕");
        tx.execute(
            "DELETE FROM private_documents WHERE document_id='hidden'",
            [],
        )
        .unwrap();
        assert_eq!(expand_for_output(&tx, &marker).unwrap(), body);
    }

    #[test]
    fn private_source_masks_saved_quotes_exports_and_navigation_even_after_deletion() {
        let body = "合成机密💠";
        let mut db = library(body);
        let tx = db.transaction().unwrap();
        let id = capture(&tx, input(body, body, false)).unwrap().id;
        let token = format!("[[tr-ref:{id}]]");
        assert_eq!(redact_for_external(&tx, &token).unwrap(), token);
        tx.execute("INSERT INTO private_documents VALUES('main',1)", [])
            .unwrap();
        for deleted in [false, true] {
            if deleted {
                tx.execute("DELETE FROM documents WHERE id='main'", [])
                    .unwrap();
            }
            let r = resolve(&tx, &id, true).unwrap();
            assert_eq!(
                (
                    r.state,
                    r.title,
                    r.excerpt,
                    r.document_id,
                    r.side_id,
                    r.source_body
                ),
                ("private", None, None, None, None, None)
            );
            assert_eq!(expand_for_output(&tx, &token).unwrap(), "〔私密引用〕");
            assert_eq!(redact_for_external(&tx, &token).unwrap(), "〔私密引用〕");
            assert!(capture(&tx, input(body, body, true)).is_err());
        }
        assert_eq!(
            expand_for_output(&tx, "[[tr-ref:坏格式]]").unwrap(),
            "[[tr-ref:坏格式]]"
        );
    }
}
