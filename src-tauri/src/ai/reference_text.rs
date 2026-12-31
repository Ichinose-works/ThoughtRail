use crate::paragraph_refs::{marker_is_private, visit_markers};
use rusqlite::{Connection, OptionalExtension};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet},
    ops::Range,
    path::Path,
};

const PRIVATE_MARKER: &str = "〔私密引用〕";

#[derive(Default, Debug, Clone, PartialEq, Eq)]
pub(crate) struct ReferenceVisibility {
    states: BTreeMap<String, bool>,
    public_sources: BTreeSet<String>,
}

impl ReferenceVisibility {
    fn hidden(&mut self, db: &Connection, id: &str) -> Result<bool, String> {
        if let Some(hidden) = self.states.get(id) {
            return Ok(*hidden);
        }
        let hidden = marker_is_private(db, id)?;
        if !hidden {
            let owner = db
                .query_row(
                    "SELECT document_id FROM paragraph_refs WHERE id=?1",
                    [id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(owner) = owner {
                self.public_sources.insert(owner);
            }
        }
        self.states.insert(id.to_owned(), hidden);
        Ok(hidden)
    }

    pub(crate) fn verify(&self, db: &Connection) -> Result<(), String> {
        for (id, previous) in &self.states {
            if *previous != marker_is_private(db, id)? {
                return Err("段落引用的可见范围已变动，请重新生成".into());
            }
        }
        Ok(())
    }

    pub(crate) fn public_sources(&self) -> impl Iterator<Item = &str> {
        self.public_sources.iter().map(String::as_str)
    }

    pub(crate) fn project<'a>(
        &mut self,
        db: &Connection,
        raw: &'a str,
        keep_offsets: bool,
    ) -> Result<Cow<'a, str>, String> {
        let mut safe = String::new();
        let mut copied = 0;
        visit_markers(raw, |range, id| {
            if self.hidden(db, id)? {
                safe.push_str(&raw[copied..range.start]);
                safe.push_str(PRIVATE_MARKER);
                if keep_offsets {
                    // Each source marker is ASCII. Padding before chunking keeps
                    // offsets in the editor's UTF-16 coordinate system.
                    safe.extend(std::iter::repeat_n(
                        ' ',
                        range.len() - PRIVATE_MARKER.chars().count(),
                    ));
                }
                copied = range.end;
            }
            Ok(())
        })?;
        if copied == 0 {
            return Ok(Cow::Borrowed(raw));
        }
        safe.push_str(&raw[copied..]);
        Ok(Cow::Owned(safe))
    }

    pub(super) fn for_text<'a>(
        root: &Path,
        text: &'a str,
        keep_offsets: bool,
    ) -> Result<(Self, Cow<'a, str>), String> {
        let mut state = Self::default();
        if !text.contains("[[tr-ref:") {
            return Ok((state, Cow::Borrowed(text)));
        }
        let db = crate::storage::open_database(root)?;
        let safe = state.project(&db, text, keep_offsets)?;
        Ok((state, safe))
    }

    pub(super) fn for_polish(
        db: &Connection,
        id: &str,
        at: usize,
        selected: &str,
    ) -> Result<Self, String> {
        let body: String = db
            .query_row("SELECT body FROM public_documents WHERE id=?1", [id], |r| {
                r.get(0)
            })
            .map_err(|_| "润色来源已变动，请重新选择")?;
        let set_aside = crate::storage::side_drafts::passages::hidden_ranges(db, id, &body)?;
        Self::for_polish_body(db, &body, at, selected, &set_aside)
    }

    /// `selected` is what is sent: the text from `at` on without the passages in `skipped`.
    pub(super) fn for_polish_body(db:&Connection, body:&str, at:usize, selected:&str, skipped:&[Range<usize>]) -> Result<Self,String> {
        let from = crate::paragraph_refs::byte_at_utf16(body, at).ok_or("润色范围已变动")?;
        let mut to = from;
        let mut rest = selected;
        while !rest.is_empty() {
            if let Some(range) = skipped.iter().find(|range| range.start <= to && to < range.end) {
                to = range.end;
                continue;
            }
            let end = skipped.iter().map(|range| range.start).filter(|start| *start > to).min().unwrap_or(body.len());
            let length = rest.len().min(end - to);
            let (Some(sent), Some(there)) = (rest.get(..length), body.get(to..to + length)) else {
                return Err("润色范围无效".into());
            };
            if length == 0 || sent != there {
                return Err("润色范围已变动，请重新选择".into());
            }
            rest = &rest[length..];
            to += length;
        }
        let mut state = Self::default();
        visit_markers(body, |range, marker| {
            if from < range.end && to > range.start && !skipped.iter().any(|other| other.start <= range.start && range.end <= other.end) {
                if state.hidden(db, marker)? {
                    return Err("为保留原文中的私密段落引用，请选择引用前后的正文分别润色。".into());
                }
                if from > range.start || to < range.end {
                    return Err("选区截断了段落引用，请选取完整引用或周围的正文。".into());
                }
            }
            Ok(())
        })?;
        Ok(state)
    }
}

pub(crate) fn preserve_polish_markers(original: &str, revised: &str) -> Result<(), String> {
    fn ordered(text: &str) -> Result<Vec<String>, String> {
        let mut ids = Vec::new();
        visit_markers(text, |_, id| {
            ids.push(id.to_owned());
            Ok(())
        })?;
        Ok(ids)
    }
    if ordered(original)? != ordered(revised)? {
        Err("润色会改变段落引用，请保留原引用并只修改周围的正文。".into())
    } else {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::*;
    use std::io::{BufRead, Read, Write};

    #[test]
    fn polish_accepts_the_shown_text_around_passages_and_nothing_else() {
        let directory = tempfile::tempdir().unwrap();
        crate::storage::create_document_at(directory.path(), "").unwrap();
        let db = crate::storage::open_database(directory.path()).unwrap();
        let body = "开头🚆甲收起乙结尾";
        let from = body.find("收起").unwrap();
        let skipped = [from..from + "收起".len()];
        let check = |at, sent| ReferenceVisibility::for_polish_body(&db, body, at, sent, &skipped).is_ok();
        assert!(check(0, "开头🚆甲乙结尾"));
        assert!(check(4, "甲乙"));
        assert!(!check(4, "甲收起乙"));
        assert!(!check(4, "甲丙"));
        assert!(!check(4, "甲乙结尾以外"));
    }

    #[tokio::test]
    async fn private_reference_is_masked_on_actual_title_wire_and_preserved_in_polish_source() {
        check_title_wire(false).await;
    }

    #[tokio::test]
    async fn side_title_wire_sends_bound_side_text_and_masks_private_references() {
        check_title_wire(true).await;
    }

    async fn check_title_wire(use_side: bool) {
        const SECRET: &str = "abba0123-abba-4abc-8abc-cafe0123cafe";
        const PUBLIC: &str = "feed3210-feed-4abc-8abc-babe3210babe";
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        let hidden =
            crate::storage::create_document_at(root, "synthetic-never-sent-excerpt").unwrap();
        let marker = format!("[[tr-ref:{SECRET}]]");
        let visible_marker = format!("[[tr-ref:{PUBLIC}]]");
        let prefix = format!("普通文字😀 {visible_marker} {}", "甲".repeat(8_915));
        let body = format!("{prefix}{marker}{} 末段 {marker}", "乙".repeat(4_000));
        let doc = crate::storage::create_document_at(root, &body).unwrap();
        let db = crate::storage::open_database(root).unwrap();
        for (reference, source) in [(SECRET, &hidden.id), (PUBLIC, &doc.id)] {
            db.execute(
                "INSERT INTO paragraph_refs(id,document_id,excerpt) VALUES(?1,?2,'sample')",
                rusqlite::params![reference, source],
            )
            .unwrap();
        }
        let before = ReferenceVisibility::for_text(root, &body, true).unwrap().0;
        db.execute("INSERT INTO private_documents VALUES(?1,1)", [&hidden.id])
            .unwrap();
        assert!(before.verify(&db).is_err());
        assert!(ReferenceVisibility::for_polish(&db, &doc.id, 0, &body).is_err());
        let inside = prefix.encode_utf16().count() + "[[tr-ref:".len();
        assert!(ReferenceVisibility::for_polish(&db, &doc.id, inside, &SECRET[..8]).is_err());
        assert!(ReferenceVisibility::for_polish(&db, &doc.id, 0, "普通文字").is_ok());
        assert!(ReferenceVisibility::for_polish(
            &db,
            &doc.id,
            "普通文字😀 ".encode_utf16().count(),
            &visible_marker
        )
        .is_ok());
        assert!(preserve_polish_markers(&body, &body.replace(&marker, "〔私密引用〕")).is_err());
        assert!(preserve_polish_markers(&body, &body.replace("普通文字", "调整后的文字")).is_ok());

        let job_id = Uuid::now_v7().to_string();
        let owner = if use_side {
            let owner = crate::storage::create_document_at(root, "synthetic-never-send-parent").unwrap().id;
            let side_id = Uuid::now_v7().to_string();
            db.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at) VALUES(?1,?2,'一稿',?3,1,0,0)",
                rusqlite::params![side_id,owner,body]).unwrap();
            db.execute("INSERT INTO ai_job_batches(id,source,created_at) VALUES(?1,'manual',0)",[&job_id]).unwrap();
            let opts=json!({"sideDraft":{"id":side_id,"libraryId":"fixture","revision":1,"name":"一稿"}});
            db.execute("INSERT INTO ai_jobs(id,batch_id,document_id,document_rank,task_rank,kind,status,model,provider,options_json,attempt_count,created_at)
                VALUES(?1,?1,?2,0,0,'title','running','synthetic','ollama',?3,1,0)",rusqlite::params![job_id,owner,opts.to_string()]).unwrap();
            owner
        } else { doc.id.clone() };
        let target = crate::ai_queue::side::running_target(root,&job_id,&owner,use_side.then_some(1)).unwrap();
        let wire_body = match &target {
            Some(target) => target.check(&db,&owner).unwrap(),
            None => body.clone()
        };
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let endpoint = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(3)))
                .unwrap();
            let mut reader = std::io::BufReader::new(&stream);
            let mut length = None;
            loop {
                let mut line = String::new();
                assert!(reader.read_line(&mut line).unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                if let Some(value) = line.to_ascii_lowercase().strip_prefix("content-length:") {
                    length = Some(value.trim().parse::<usize>().unwrap());
                }
            }
            let mut bytes = vec![0; length.unwrap()];
            reader.read_exact(&mut bytes).unwrap();
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            let prompt = body["prompt"].as_str().unwrap();
            assert!(
                prompt.contains("普通文字😀")
                    && prompt.contains(&visible_marker)
                    && prompt.contains("〔私密引用〕")
            );
            assert!(
                !prompt.contains("abba0123")
                    && !prompt.contains("cafe0123")
                    && !prompt.contains("never-sent-excerpt") && !prompt.contains("never-send-parent")
            );
            let response=json!({"response":json!({"title":"合成标题","reason":"测试","confidence":1.0}).to_string()}).to_string();
            write!(
                stream,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                response.len(),
                response
            )
            .unwrap();
        });
        let input = GenerateTitleInput {
            source: AiDocumentSource {
                library_id: "fixture".into(),
                document_id: owner.clone(),
            },
            task_id: job_id,
            proposal_library: None,
            queue_attempt: use_side.then_some(1),
            provider: "ollama".into(),
            base_url: endpoint,
            model: "synthetic".into(),
            body: wire_body,
            controls: Default::default(),
            core_version: TITLE_PROMPT_CORE_VERSION.into(),
            task_instruction: format!("样本 {marker}"),
        };
        let scope = RequestScope::new(root, vec![&owner], |db, _| {
            if let Some(target) = &target { assert_eq!(target.check(db,&owner)?,input.body); }
            crate::privacy::require_public(db, &owner)
        });
        let result = run_title(&input, &AiTaskRegistry::default(), &scope, false)
            .await
            .unwrap();
        assert!(result.input_truncated);
        server.join().unwrap();
        let saved: String = db
            .query_row("SELECT body FROM documents WHERE id=?1", [&doc.id], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(saved, body);
    }
}
