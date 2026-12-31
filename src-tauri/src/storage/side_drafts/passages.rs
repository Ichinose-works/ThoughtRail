//! Passages of a manuscript that are set aside in one of its side drafts.
//!
//! The text never leaves `documents.body`. A row says where it stands, and the side draft's own
//! body holds `[[tr-excerpt:id]]` in its place, so there is only ever one text to edit. Whenever a
//! body is rewritten without exact positions, a passage that cannot be identified beyond doubt is
//! shown in the manuscript again, and its side draft keeps the last text as its own.

use super::{get_side, history, sql};
use rusqlite::{params, Connection, Transaction};
use serde::{Deserialize, Serialize};
use std::{borrow::Cow, collections::HashMap, ops::Range};
use uuid::Uuid;

/// Positions are UTF-16 offsets with every line break counted as one, as the editor counts them.
/// `lead` and `tail` are the line breaks hidden along with a passage of whole lines.
pub(crate) const MIGRATION: &str = "
CREATE TABLE IF NOT EXISTS side_passages (
    id TEXT PRIMARY KEY,
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    side_id TEXT NOT NULL REFERENCES side_drafts(id) ON DELETE CASCADE,
    start_at INTEGER NOT NULL, end_at INTEGER NOT NULL,
    lead INTEGER NOT NULL DEFAULT 0, tail INTEGER NOT NULL DEFAULT 0,
    text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS side_passages_document ON side_passages(document_id, start_at);
CREATE INDEX IF NOT EXISTS side_passages_side ON side_passages(side_id);";

const MARKER: &str = "[[tr-excerpt:";
const MARKER_LENGTH: usize = MARKER.len() + 36 + 2;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Passage {
    pub(crate) id: String,
    pub(crate) side_id: String,
    pub(crate) from: usize,
    pub(crate) to: usize,
    pub(crate) lead: usize,
    pub(crate) tail: usize,
}

/// Where a window's editor holds a passage in the body it is saving.
#[derive(Debug, Clone, Deserialize)]
pub struct Position {
    id: String,
    from: usize,
    to: usize,
}

/// A row together with its place in the line-normalized body.
#[derive(Debug, Clone)]
struct Placed {
    id: String,
    side_id: String,
    at: Range<usize>,
    lead: usize,
    tail: usize,
    text: String,
}

impl Placed {
    /// The passage with the line breaks hidden along with it.
    fn extent(&self) -> Range<usize> {
        self.at.start - self.lead..self.at.end + self.tail
    }
}

struct Row {
    id: String,
    side_id: String,
    start: usize,
    lead: usize,
    tail: usize,
    text: String,
}

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<(String, Row)> {
    let number = |column| {
        row.get::<_, i64>(column)
            .map(|value| usize::try_from(value).unwrap_or(0))
    };
    Ok((
        row.get(0)?,
        Row {
            id: row.get(1)?,
            side_id: row.get(2)?,
            start: number(3)?,
            lead: number(4)?,
            tail: number(5)?,
            text: row.get(6)?,
        },
    ))
}

const COLUMNS: &str = "document_id,id,side_id,start_at,lead,tail,text";

fn rows(db: &Connection, owner: &str) -> Result<Vec<Row>, String> {
    let mut query = db
        .prepare_cached(&format!(
            "SELECT {COLUMNS} FROM side_passages WHERE document_id=?1 ORDER BY start_at"
        ))
        .map_err(sql)?;
    let found = query
        .query_map([owner], |r| row(r).map(|(_, row)| row))
        .map_err(sql)?;
    found.collect::<Result<_, _>>().map_err(sql)
}

pub(crate) fn lines(body: &str) -> Cow<'_, str> {
    if body.contains('\r') {
        Cow::Owned(body.replace("\r\n", "\n").replace('\r', "\n"))
    } else {
        Cow::Borrowed(body)
    }
}

fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// Exactly where it was, or the only place its text occurs. Never a guess between equal texts.
fn find(body: &str, row: &Row) -> Option<Range<usize>> {
    let there = crate::paragraph_refs::byte_at_utf16(body, row.start)
        .filter(|at| body[*at..].starts_with(&row.text));
    let at = there.or_else(|| {
        let mut hits = (!row.text.trim().is_empty())
            .then(|| body.match_indices(&row.text))?
            .map(|(at, _)| at);
        hits.next().filter(|_| hits.next().is_none())
    })?;
    Some(at..at + row.text.len())
}

/// Rows in body order, and those whose passage is not in this body any more.
fn place(body: &str, rows: Vec<Row>) -> (Vec<Placed>, Vec<Row>) {
    let (mut placed, mut lost) = (Vec::<Placed>::new(), Vec::new());
    for row in rows {
        let at = find(body, &row).filter(|at| {
            placed
                .iter()
                .all(|other| at.end <= other.at.start || at.start >= other.at.end)
        });
        let Some(at) = at else {
            lost.push(row);
            continue;
        };
        placed.push(Placed {
            id: row.id,
            side_id: row.side_id,
            at,
            lead: row.lead,
            tail: row.tail,
            text: row.text,
        });
    }
    placed.sort_by_key(|passage| (passage.at.start, passage.at.end));
    // Hidden line breaks are only those still there, and each belongs to one passage.
    let mut taken = 0;
    for index in 0..placed.len() {
        let next = placed.get(index + 1).map_or(body.len(), |p| p.at.start);
        let passage = &mut placed[index];
        let before = &body[taken..passage.at.start];
        passage.lead = passage
            .lead
            .min(before.len() - before.trim_end_matches('\n').len());
        let after = &body[passage.at.end..next];
        passage.tail = passage
            .tail
            .min(after.len() - after.trim_start_matches('\n').len());
        taken = passage.at.end + passage.tail;
    }
    (placed, lost)
}

fn placed(db: &Connection, owner: &str, body: &str) -> Result<Vec<Placed>, String> {
    let rows = rows(db, owner)?;
    Ok(if rows.is_empty() {
        Vec::new()
    } else {
        place(body, rows).0
    })
}

fn store(tx: &Transaction<'_>, body: &str, passage: &Placed) -> Result<(), String> {
    let start = units(&body[..passage.at.start]);
    let number = |value: usize| i64::try_from(value).map_err(|_| "正文过长".to_string());
    tx.execute(
        "UPDATE side_passages SET start_at=?1,end_at=?2,lead=?3,tail=?4,text=?5 WHERE id=?6",
        params![
            number(start)?,
            number(start + units(&passage.text))?,
            number(passage.lead)?,
            number(passage.tail)?,
            passage.text,
            passage.id
        ],
    )
    .map_err(sql)?;
    Ok(())
}

fn described(body: &str, passages: &[Placed]) -> Vec<Passage> {
    passages
        .iter()
        .map(|passage| {
            let from = units(&body[..passage.at.start]);
            Passage {
                id: passage.id.clone(),
                side_id: passage.side_id.clone(),
                from,
                to: from + units(&passage.text),
                lead: passage.lead,
                tail: passage.tail,
            }
        })
        .collect()
}

pub(crate) fn of_document(
    db: &Connection,
    owner: &str,
    body: &str,
) -> Result<Vec<Passage>, String> {
    let body = lines(body);
    Ok(described(&body, &placed(db, owner, &body)?))
}

/// The passages of every document that has some.
pub(crate) fn of_documents<'a>(
    db: &Connection,
    bodies: impl Iterator<Item = (&'a str, &'a str)>,
) -> Result<HashMap<String, Vec<Passage>>, String> {
    let mut query = db
        .prepare(&format!(
            "SELECT {COLUMNS} FROM side_passages ORDER BY document_id,start_at"
        ))
        .map_err(sql)?;
    let mut by_document: HashMap<String, Vec<Row>> = HashMap::new();
    for found in query.query_map([], row).map_err(sql)? {
        let (owner, row) = found.map_err(sql)?;
        by_document.entry(owner).or_default().push(row);
    }
    if by_document.is_empty() {
        return Ok(HashMap::new());
    }
    Ok(bodies
        .filter_map(|(owner, body)| {
            let rows = by_document.remove(owner)?;
            let body = lines(body);
            Some((owner.to_owned(), described(&body, &place(&body, rows).0)))
        })
        .collect())
}

/// Byte ranges of `body` as it is stored that the manuscript does not show.
pub(crate) fn hidden_ranges(
    db: &Connection,
    owner: &str,
    body: &str,
) -> Result<Vec<Range<usize>>, String> {
    let shown = lines(body);
    placed(db, owner, &shown)?
        .iter()
        .map(|passage| {
            let extent = passage.extent();
            Ok(super::byte_at(body, units(&shown[..extent.start]))?
                ..super::byte_at(body, units(&shown[..extent.end]))?)
        })
        .collect()
}

/// A stretch of text without the given ranges, which are in order.
pub(crate) fn without(text: &str, stretch: Range<usize>, ranges: &[Range<usize>]) -> String {
    let (mut kept, mut from) = (String::new(), stretch.start);
    for range in ranges {
        if range.end <= from || range.start >= stretch.end {
            continue;
        }
        kept.push_str(&text[from..range.start.max(from)]);
        from = range.end.min(stretch.end);
    }
    kept.push_str(&text[from..stretch.end]);
    kept
}

/// The manuscript without the passages set aside: what is counted, exported and sent to a model.
pub(crate) fn visible(db: &Connection, owner: &str, body: String) -> Result<String, String> {
    let hidden = hidden_ranges(db, owner, &body)?;
    Ok(if hidden.is_empty() {
        body
    } else {
        without(&body, 0..body.len(), &hidden)
    })
}

/// Takes over the exact positions of the window that saved this body.
pub(crate) fn take_positions(
    tx: &Transaction<'_>,
    owner: &str,
    body: &str,
    positions: &[Position],
) -> Result<(), String> {
    if positions.is_empty() {
        return Ok(());
    }
    let body = lines(body);
    for row in rows(tx, owner)? {
        let Some(position) = positions.iter().find(|position| position.id == row.id) else {
            continue;
        };
        let bytes = |at| crate::paragraph_refs::byte_at_utf16(&body, at);
        let Some(text) = bytes(position.from)
            .zip(bytes(position.to))
            .and_then(|(from, to)| body.get(from..to))
        else {
            continue;
        };
        tx.execute(
            "UPDATE side_passages SET start_at=?1,end_at=?2,text=?3 WHERE id=?4",
            params![position.from as i64, position.to as i64, text, row.id],
        )
        .map_err(sql)?;
    }
    Ok(())
}

/// Called in the same transaction as every write of a manuscript.
pub(crate) fn sync(tx: &Transaction<'_>, owner: &str, body: &str) -> Result<(), String> {
    let rows = rows(tx, owner)?;
    if rows.is_empty() {
        return Ok(());
    }
    let body = lines(body);
    let (placed, lost) = place(&body, rows);
    for passage in &placed {
        store(tx, &body, passage)?;
    }
    for row in lost {
        let raw = side_body(tx, &row.side_id)?;
        if let Some(at) = marker_at(&raw, &row.id) {
            let mut kept = raw;
            kept.replace_range(at, &row.text);
            write_side(tx, &row.side_id, &kept)?;
        }
        remove(tx, &row.id)?;
    }
    Ok(())
}

fn remove(tx: &Transaction<'_>, id: &str) -> Result<(), String> {
    tx.execute("DELETE FROM side_passages WHERE id=?1", [id])
        .map_err(sql)?;
    Ok(())
}

fn side_body(db: &Connection, side_id: &str) -> Result<String, String> {
    db.query_row(
        "SELECT body FROM side_drafts WHERE id=?1",
        [side_id],
        |row| row.get(0),
    )
    .map_err(sql)
}

fn write_side(tx: &Transaction<'_>, side_id: &str, body: &str) -> Result<(), String> {
    tx.execute(
        "UPDATE side_drafts SET body=?1,discard_if_untouched=0,revision=revision+1,updated_at=MAX(updated_at,?2) WHERE id=?3",
        params![body, super::now_millis()?, side_id],
    )
    .map_err(sql)?;
    crate::paragraph_refs::sync_source(tx, side_id, body)
}

fn marker(id: &str) -> String {
    format!("{MARKER}{id}]]")
}

fn marker_at(raw: &str, id: &str) -> Option<Range<usize>> {
    raw.find(&marker(id)).map(|at| at..at + MARKER_LENGTH)
}

/// A passage inside a side draft as it is read: with its text in place of the marker.
pub(crate) struct Span {
    pub(crate) id: String,
    pub(crate) shown: Range<usize>,
    pub(crate) raw: Range<usize>,
}

/// A side draft as it is read, and which parts of it are passages of the manuscript.
pub(crate) fn expand(
    db: &Connection,
    side_id: &str,
    raw: &str,
) -> Result<(String, Vec<Span>), String> {
    let mut spans = Vec::new();
    if !raw.contains(MARKER) {
        return Ok((raw.to_owned(), spans));
    }
    let mut query = db
        .prepare_cached("SELECT id,text FROM side_passages WHERE side_id=?1")
        .map_err(sql)?;
    let mut texts = query
        .query_map([side_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(sql)?
        .collect::<Result<HashMap<String, String>, _>>()
        .map_err(sql)?;
    let (mut shown, mut copied, mut from) = (String::with_capacity(raw.len()), 0, 0);
    while let Some(next) = raw[from..].find(MARKER) {
        let start = from + next;
        from = start + MARKER.len();
        let Some(id) = raw
            .get(from..from + 36)
            .filter(|_| raw[from + 36..].starts_with("]]"))
        else {
            continue;
        };
        let Some(text) = texts.remove(id) else {
            continue;
        };
        shown.push_str(&raw[copied..start]);
        let at = shown.len();
        shown.push_str(&text);
        copied = start + MARKER_LENGTH;
        spans.push(Span {
            id: id.to_owned(),
            shown: at..shown.len(),
            raw: start..copied,
        });
        from = copied;
    }
    shown.push_str(&raw[copied..]);
    Ok((shown, spans))
}

/// Moves an offset between the text as read and the text as stored; none inside a passage.
pub(crate) fn to_raw(spans: &[Span], at: usize) -> Option<usize> {
    let mut shift = 0isize;
    for span in spans {
        if at > span.shown.start && at < span.shown.end {
            return None;
        }
        if at >= span.shown.end {
            shift = span.raw.end as isize - span.shown.end as isize;
        }
    }
    usize::try_from(at as isize + shift).ok()
}

pub(crate) fn to_shown(spans: &[Span], at: usize) -> usize {
    let mut shift = 0isize;
    for span in spans {
        if at >= span.raw.end {
            shift = span.shown.end as isize - span.raw.end as isize;
        }
    }
    usize::try_from(at as isize + shift).unwrap_or(at)
}

/// Where a passage starts in the line-normalized manuscript, in bytes.
pub(crate) fn start_in_main(
    db: &Connection,
    owner: &str,
    body: &str,
    id: &str,
) -> Result<Option<usize>, String> {
    Ok(placed(db, owner, body)?
        .into_iter()
        .find(|passage| passage.id == id)
        .map(|passage| passage.at.start))
}

/// Replaces a side draft with text that came back whole, such as an earlier version. A passage
/// that is still there word for word, on lines of its own, stays a passage.
pub(crate) fn adopt(db: &Connection, side_id: &str, text: &str) -> Result<String, String> {
    let mut raw = text.to_owned();
    let mut query = db
        .prepare_cached("SELECT id,text FROM side_passages WHERE side_id=?1 ORDER BY start_at")
        .map_err(sql)?;
    let passages = query
        .query_map([side_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(sql)?
        .collect::<Result<Vec<(String, String)>, _>>()
        .map_err(sql)?;
    for (id, passage) in passages {
        if passage.trim().is_empty() {
            continue;
        }
        let mut hits = raw.match_indices(&passage).map(|(at, _)| at);
        let Some(at) = hits.next().filter(|_| hits.next().is_none()) else {
            continue;
        };
        let end = at + passage.len();
        if (at == 0 || raw[..at].ends_with('\n'))
            && (end == raw.len() || raw[end..].starts_with(['\r', '\n']))
        {
            raw.replace_range(at..end, &marker(&id));
        }
    }
    Ok(raw)
}

/// Passages of a side draft that its body does not hold any more go back to the manuscript.
pub(crate) fn prune(
    tx: &Transaction<'_>,
    owner: &str,
    side_id: &str,
    raw: &str,
    now: i64,
) -> Result<bool, String> {
    let gone: Vec<String> = rows(tx, owner)?
        .into_iter()
        .filter(|row| row.side_id == side_id && marker_at(raw, &row.id).is_none())
        .map(|row| row.id)
        .collect();
    if gone.is_empty() {
        return Ok(false);
    }
    release(tx, owner, &gone, now)?;
    Ok(true)
}

pub(crate) fn any(db: &Connection, owner: &str) -> Result<bool, String> {
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM side_passages WHERE document_id=?1)",
        [owner],
        |row| row.get(0),
    )
    .map_err(sql)
}

/// All passages kept in one side draft.
pub(super) fn of_side(db: &Connection, side_id: &str) -> Result<Vec<String>, String> {
    let mut query = db
        .prepare("SELECT id FROM side_passages WHERE side_id=?1")
        .map_err(sql)?;
    let ids = query.query_map([side_id], |row| row.get(0)).map_err(sql)?;
    ids.collect::<Result<_, _>>().map_err(sql)
}

/// Selected text as whole passages: without what is already set aside, and with whole lines
/// taking their line break along so that no empty line stays behind.
fn passages_in(body: &str, taken: &[Placed], selected: &[(usize, usize)]) -> Vec<Placed> {
    let mut pieces = Vec::new();
    for &(start, end) in selected {
        let mut from = start;
        for other in taken.iter().map(Placed::extent) {
            if other.end <= from || other.start >= end {
                continue;
            }
            pieces.push(from..other.start.max(from));
            from = other.end.min(end);
        }
        pieces.push(from..end);
    }
    let mut found: Vec<Placed> = Vec::new();
    for piece in pieces {
        let text = body[piece.clone()].trim_matches('\n');
        if text.trim().is_empty() {
            continue;
        }
        let start = piece.start + (piece.len() - body[piece.clone()].trim_start_matches('\n').len());
        let at = start..start + text.len();
        let mut hidden: Vec<Range<usize>> = taken.iter().chain(&found).map(Placed::extent).collect();
        hidden.sort_unstable_by_key(|range| range.start);
        // The text around it as the reader sees it.
        let before = without(body, 0..at.start, &hidden);
        let free = |at: usize| {
            body[at..].starts_with('\n') && !hidden.iter().any(|r| r.contains(&at))
        };
        let whole = (before.is_empty() || before.ends_with('\n'))
            && (at.end == body.len() || body[at.end..].starts_with('\n'));
        let last = without(&body[at.end..], 0..body.len() - at.end, &hidden.iter()
            .filter(|r| r.start >= at.end)
            .map(|r| r.start - at.end..r.end - at.end)
            .collect::<Vec<_>>())
        .is_empty();
        let blank_before = before.is_empty() || before == "\n" || before.ends_with("\n\n");
        let (mut lead, mut tail) = (0, 0);
        if whole && free(at.end) {
            tail = 1 + usize::from(blank_before && free(at.end + 1));
        } else if whole && last {
            let own = body[..at.start].len() - body[..at.start].trim_end_matches('\n').len();
            lead = own.min(1 + usize::from(before.ends_with("\n\n")));
            while lead > 0 && hidden.iter().any(|r| r.start < at.start && r.end > at.start - lead) {
                lead -= 1;
            }
        }
        found.push(Placed {
            id: String::new(),
            side_id: String::new(),
            text: text.to_owned(),
            at,
            lead,
            tail,
        });
    }
    found
}

/// Sets the selected text aside. `ids` names the passages when an undone step is repeated.
pub(super) fn hide(
    tx: &Transaction<'_>,
    owner: &str,
    side_id: &str,
    body: &str,
    selected: &[(usize, usize)],
    ids: &[String],
    now: i64,
) -> Result<Vec<String>, String> {
    let body = lines(body);
    let taken = placed(tx, owner, &body)?;
    let mut added = passages_in(&body, &taken, selected);
    if added.is_empty() {
        return Err("选中的文字已经收在侧稿里".into());
    }
    let mut raw = get_side(tx, owner, side_id)?.body;
    let same = ids.len() == added.len();
    for (index, passage) in added.iter_mut().enumerate() {
        let known = ids
            .get(index)
            .filter(|id| same && Uuid::parse_str(id).is_ok());
        passage.id = match known {
            Some(id) if !taken.iter().any(|other| other.id == *id) => id.clone(),
            _ => Uuid::now_v7().to_string(),
        };
        passage.side_id = side_id.to_owned();
        tx.execute(
            "INSERT INTO side_passages(id,document_id,side_id,start_at,end_at,text) VALUES(?1,?2,?3,0,0,'')",
            params![passage.id, owner, side_id],
        )
        .map_err(sql)?;
        store(tx, &body, passage)?;
        // It goes before the next passage of the manuscript, and otherwise to the end. What the
        // writer added after an earlier passage stays with that passage.
        let next = taken
            .iter()
            .filter(|other| other.side_id == side_id && other.at.start > passage.at.start)
            .filter_map(|other| marker_at(&raw, &other.id))
            .map(|at| at.start)
            .min();
        let marker = marker(&passage.id);
        if let Some(at) = next {
            let line = raw[..at].rfind('\n').map_or(0, |at| at + 1);
            raw.insert_str(line, &format!("{marker}\n\n"));
        } else {
            while !raw.is_empty() && !raw.ends_with("\n\n") {
                raw.push('\n');
            }
            raw.push_str(&marker);
            raw.push('\n');
        }
    }
    history::checkpoint(tx, side_id, now, "excerpt")?;
    write_side(tx, side_id, &raw)?;
    touch(tx, owner, now)?;
    Ok(added.into_iter().map(|passage| passage.id).collect())
}

fn touch(tx: &Transaction<'_>, owner: &str, now: i64) -> Result<(), String> {
    tx.execute(
        "UPDATE documents SET updated_at=MAX(updated_at+1,?1) WHERE id=?2",
        params![now, owner],
    )
    .map_err(sql)?;
    Ok(())
}

/// Shows passages in the manuscript again, on lines of their own if they were whole lines.
pub(super) fn release(
    tx: &Transaction<'_>,
    owner: &str,
    ids: &[String],
    now: i64,
) -> Result<(), String> {
    take_out(tx, owner, ids, now, |body, passage| {
        if passage.lead + passage.tail == 0 {
            return Vec::new();
        }
        let mut breaks = Vec::new();
        let Range { start, end } = passage.at;
        if end < body.len() && !body[end..].starts_with('\n') {
            breaks.push((end..end, "\n"));
        }
        if start > 0 && !body[..start].ends_with('\n') {
            breaks.push((start..start, "\n"));
        }
        breaks
    })
}

/// Removes passages from the manuscript as well.
pub(super) fn erase(
    tx: &Transaction<'_>,
    owner: &str,
    ids: &[String],
    now: i64,
) -> Result<(), String> {
    take_out(tx, owner, ids, now, |_, passage| {
        vec![(passage.extent(), "")]
    })
}

/// Ends passages and applies the edits each needs in the manuscript, last edit first.
fn take_out(
    tx: &Transaction<'_>,
    owner: &str,
    ids: &[String],
    now: i64,
    edits: impl Fn(&str, &Placed) -> Vec<(Range<usize>, &'static str)>,
) -> Result<(), String> {
    let stored: String = tx
        .query_row("SELECT body FROM documents WHERE id=?1", [owner], |row| {
            row.get(0)
        })
        .map_err(sql)?;
    let mut body = lines(&stored).into_owned();
    let (mut ending, mut staying): (Vec<_>, Vec<_>) = placed(tx, owner, &body)?
        .into_iter()
        .partition(|passage| ids.contains(&passage.id));
    ending.reverse();
    let mut edited = false;
    for passage in &ending {
        for (range, insert) in edits(&body, passage) {
            for other in &mut staying {
                if other.at.start >= range.end {
                    let shift = |at: usize| at - range.len() + insert.len();
                    other.at = shift(other.at.start)..shift(other.at.end);
                }
            }
            body.replace_range(range, insert);
            edited = true;
        }
    }
    let mut sides: Vec<&str> = ending.iter().map(|p| p.side_id.as_str()).collect();
    sides.sort_unstable();
    sides.dedup();
    for side_id in sides {
        let before = side_body(tx, side_id)?;
        let mut raw = before.clone();
        for passage in ending.iter().filter(|passage| passage.side_id == side_id) {
            cut_marker(&mut raw, &passage.id);
        }
        if raw != before {
            history::checkpoint(tx, side_id, now, "release")?;
            write_side(tx, side_id, &raw)?;
        }
    }
    for id in ids {
        remove(tx, id)?;
    }
    if !edited {
        return touch(tx, owner, now);
    }
    for passage in &staying {
        store(tx, &body, passage)?;
    }
    super::write_main(tx, owner, &body, now)
}

/// Removes a marker with its line, and one of two blank lines that would meet there.
fn cut_marker(raw: &mut String, id: &str) {
    let Some(at) = marker_at(raw, id) else { return };
    let alone = (at.start == 0 || raw[..at.start].ends_with('\n'))
        && (at.end == raw.len() || raw[at.end..].starts_with('\n'));
    let mut end = at.end;
    if alone && raw[end..].starts_with('\n') {
        end += 1;
        let blank_before = at.start == 0 || raw[..at.start].ends_with("\n\n");
        if blank_before && raw[end..].starts_with('\n') {
            end += 1;
        }
    }
    raw.replace_range(at.start..end, "");
    if at.start == raw.len() && raw.ends_with("\n\n") {
        raw.pop();
    }
    if raw.trim().is_empty() {
        raw.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::super::{history as versions, mutate_at, update_side, ExcerptRange, SideAction};
    use super::*;
    use crate::storage::{
        create_document_at, get_document, open_database, replace_document_body_in_transaction,
        save_document_checked_at, SaveDocumentCheckedInput,
    };
    use std::path::Path;

    const BODY: &str = "甲段\n\n乙段\n\n丙段\n\n丁段";

    struct Draft {
        root: tempfile::TempDir,
        owner: String,
    }

    impl Draft {
        fn new(body: &str) -> Self {
            let root = tempfile::tempdir().unwrap();
            let owner = create_document_at(root.path(), body).unwrap().id;
            Self { root, owner }
        }
        fn path(&self) -> &Path {
            self.root.path()
        }
        fn db(&self) -> crate::diagnostics::DatabaseConnection {
            open_database(self.path()).unwrap()
        }
        fn body(&self) -> String {
            get_document(&self.db(), &self.owner).unwrap().body
        }
        fn act(&self, action: SideAction) -> super::super::SideReceipt {
            mutate_at(self.path(), &self.owner, action).unwrap()
        }
        /// Sets one occurrence of `text` aside and returns its id.
        fn hide(&self, text: &str) -> String {
            let body = lines(&self.body()).into_owned();
            let from = units(&body[..body.find(text).unwrap()]);
            let receipt = self.act(SideAction::Excerpt {
                side_id: None,
                expected_side_revision: None,
                expected_body: body,
                ranges: vec![ExcerptRange { from, to: from + units(text) }],
                move_text: true,
                ids: Vec::new(),
            });
            receipt.passages[0].clone()
        }
        fn visible(&self) -> String {
            visible(&self.db(), &self.owner, self.body()).unwrap()
        }
        fn side(&self) -> (String, String, i64) {
            self.db()
                .query_row("SELECT id,body,revision FROM side_drafts LIMIT 1", [], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                })
                .unwrap()
        }
        fn shown(&self) -> String {
            let (id, raw, _) = self.side();
            expand(&self.db(), &id, &raw).unwrap().0
        }
        fn save(&self, body: &str, positions: &[(&str, &str)]) {
            let position = |(id, text): &(&str, &str)| {
                let from = units(&body[..body.find(text).unwrap()]);
                Position { id: (*id).into(), from, to: from + units(text) }
            };
            save_document_checked_at(
                self.path(),
                &serde_json::from_value::<SaveDocumentCheckedInput>(serde_json::json!({
                    "id": self.owner, "body": body, "expectedBody": self.body(),
                    "passages": positions.iter().map(position).map(|p| serde_json::json!({
                        "id": p.id, "from": p.from, "to": p.to
                    })).collect::<Vec<_>>()
                }))
                .unwrap(),
            )
            .unwrap();
        }
        fn rewrite(&self, body: &str) {
            let mut db = self.db();
            let tx = db.transaction().unwrap();
            replace_document_body_in_transaction(&tx, &self.owner, body, "test", 1).unwrap();
            tx.commit().unwrap();
        }
    }

    #[test]
    fn passages_stay_in_the_body_and_are_listed_in_its_order_whenever_they_were_taken() {
        let draft = Draft::new(BODY);
        let last = draft.hide("丙段");
        draft.hide("甲段");
        let (side, raw, revision) = draft.side();
        let mut db = draft.db();
        let tx = db.transaction().unwrap();
        // The writer's own line after the first passage stays with it.
        let noted = raw.replacen("]]\n\n", "]]\n自己写的\n\n", 1);
        update_side(&tx, &draft.owner, &side, revision, &noted, 5).unwrap();
        tx.commit().unwrap();
        draft.hide("乙段");
        assert_eq!(draft.shown(), "甲段\n自己写的\n\n乙段\n\n丙段\n");
        assert_eq!(draft.body(), BODY);
        assert_eq!(draft.visible(), "丁段");
        draft.act(SideAction::Release { ids: vec![last] });
        assert_eq!(draft.visible(), "丙段\n\n丁段");
        assert_eq!(draft.shown(), "甲段\n自己写的\n\n乙段\n");
        assert_eq!(draft.body(), BODY);
    }

    #[test]
    fn hiding_from_the_end_upwards_leaves_no_empty_lines_and_copies_take_what_shows() {
        let draft = Draft::new("甲段\n\n乙段\n\n丙段");
        draft.hide("丙段");
        let second = draft.hide("乙段");
        assert_eq!(draft.visible(), "甲段");
        draft.act(SideAction::Release { ids: vec![second] });
        assert_eq!(draft.visible(), "甲段\n\n乙段");
        draft.hide("乙段");
        let copied = draft.act(SideAction::Excerpt {
            side_id: None,
            expected_side_revision: None,
            expected_body: draft.body(),
            ranges: vec![ExcerptRange { from: 1, to: units(&draft.body()) }],
            move_text: false,
            ids: Vec::new(),
        });
        assert_eq!(draft.shown(), "乙段\n\n丙段\n\n\n---\n\n段");
        assert!(copied.passages.is_empty());
        let blank = SideAction::Excerpt {
            side_id: None,
            expected_side_revision: None,
            expected_body: draft.body(),
            ranges: vec![ExcerptRange { from: 2, to: units(&draft.body()) }],
            move_text: false,
            ids: Vec::new(),
        };
        assert!(mutate_at(draft.path(), &draft.owner, blank).is_err());
    }

    #[test]
    fn whole_lines_come_back_as_lines_after_everything_around_them_was_deleted() {
        let draft = Draft::new(BODY);
        let id = draft.hide("乙段");
        assert_eq!(draft.visible(), "甲段\n\n丙段\n\n丁段");
        // The editor joined the lines around the passage, whose own line breaks it keeps.
        draft.save("甲乙段\n\n段丁段", &[(&id, "乙段")]);
        assert_eq!(draft.visible(), "甲段丁段");
        draft.act(SideAction::Release { ids: vec![id] });
        assert_eq!(draft.body(), "甲\n乙段\n\n段丁段");
        assert_eq!(draft.shown(), "");
    }

    #[test]
    fn an_edit_from_the_side_draft_changes_the_one_text_there_is() {
        let draft = Draft::new(BODY);
        let id = draft.hide("乙段");
        let raw = draft.side().1;
        draft.save(&BODY.replace("乙段", "乙段改过"), &[(&id, "乙段改过")]);
        assert_eq!(draft.side().1, raw);
        assert_eq!(draft.shown(), "乙段改过\n");
        assert_eq!(draft.visible(), "甲段\n\n丙段\n\n丁段");
        // Another window that knows nothing of the passage moves it with its text.
        draft.save("开头\n\n甲段\n\n乙段改过\n\n丙段", &[]);
        assert_eq!(draft.visible(), "开头\n\n甲段\n\n丙段");
    }

    #[test]
    fn a_passage_that_cannot_be_identified_is_shown_and_its_side_draft_keeps_the_words() {
        let draft = Draft::new("甲段\n乙段\n丙段");
        draft.hide("乙段");
        draft.rewrite("开头\n甲段\n乙段\n丙段\n乙段");
        assert_eq!(draft.visible(), draft.body(), "two equal texts: no guess");
        assert_eq!(draft.side().1, "乙段\n");
        draft.rewrite("甲段\n乙段\n丙段");
        let id = draft.hide("丙段");
        draft.rewrite("甲段");
        assert_eq!(draft.side().1, "乙段\n\n丙段\n");
        assert!(!any(&draft.db(), &draft.owner).unwrap());
        // Giving it back twice, for example from a second window, changes nothing more.
        draft.act(SideAction::Release { ids: vec![id] });
        assert_eq!(draft.body(), "甲段");
    }

    #[test]
    fn deleting_a_side_draft_gives_its_passages_back_and_only_erase_removes_text() {
        let draft = Draft::new(BODY);
        let second = draft.hide("乙段");
        draft.hide("丙段");
        draft.act(SideAction::Erase { ids: vec![second] });
        assert_eq!(draft.body(), "甲段\n\n丙段\n\n丁段");
        assert_eq!(draft.visible(), "甲段\n\n丁段");
        let (side_id, _, expected_revision) = draft.side();
        let closed = draft.act(SideAction::Close { side_id: side_id.clone(), expected_revision });
        assert!(closed.main.is_none());
        assert_eq!(draft.visible(), "甲段\n\n丁段", "a closed side draft keeps them");
        let receipt = draft.act(SideAction::Delete {
            side_id,
            expected_revision: expected_revision + 1,
        });
        assert_eq!(receipt.main.unwrap().body, "甲段\n\n丙段\n\n丁段");
        assert_eq!(draft.visible(), draft.body());
    }

    #[test]
    fn versions_of_a_side_draft_hold_the_words_and_restoring_one_keeps_passages_in_place() {
        let draft = Draft::new(BODY);
        let id = draft.hide("乙段");
        draft.hide("丙段");
        let (side, _, revision) = draft.side();
        let version: String = draft
            .db()
            .query_row(
                "SELECT body FROM side_draft_revisions WHERE side_id=?1 AND revision=?2",
                params![side, revision - 1],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(version, "乙段\n");
        versions::restore_at(draft.path(), &draft.owner, &side, revision - 1, revision).unwrap();
        assert_eq!(draft.side().1, format!("{}\n", marker(&id)));
        assert_eq!(draft.visible(), "甲段\n\n丙段\n\n丁段");
        // The body cannot move to a side draft while it holds passages of another.
        assert!(mutate_at(
            draft.path(),
            &draft.owner,
            SideAction::Transfer { expected_body: BODY.into() }
        )
        .is_err());
    }

    #[test]
    fn repeating_an_undone_excerpt_uses_the_same_passage_and_skips_what_is_hidden() {
        let draft = Draft::new(BODY);
        let id = draft.hide("乙段");
        draft.act(SideAction::Release { ids: vec![id.clone()] });
        let again = |ids: Vec<String>, from, to| {
            draft.act(SideAction::Excerpt {
                side_id: None,
                expected_side_revision: None,
                expected_body: BODY.into(),
                ranges: vec![ExcerptRange { from, to }],
                move_text: true,
                ids,
            })
        };
        assert_eq!(again(vec![id.clone()], 4, 6).passages, [id]);
        assert_eq!(again(Vec::new(), 0, units(BODY)).passages.len(), 2);
        assert_eq!(draft.shown(), "甲段\n\n乙段\n\n丙段\n\n丁段\n");
        assert_eq!(draft.visible().trim(), "");
    }
}
