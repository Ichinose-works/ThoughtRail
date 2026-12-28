use super::{id, m29, Batch, Document, FixtureResult, BATCHES, EDITOR, HOME, OVERVIEW};
use rusqlite::{params, OptionalExtension, Transaction};

const FOLDER: u16 = 3200;
const DESK: u16 = 3201;
const SOURCES: u16 = 3202;
const ARTICLE: u16 = 3211;
pub(super) const PREVIOUS_HOME: &str = "0db140b236b1f69ca55256518f33a46929ee3352bdfe4277b589f868d459f9dc";

pub(super) const BATCH: Batch = Batch {
    name: "M32", folder: FOLDER, home: 3210, draft: 3214, idle_draft: None,
    previous_home_digest: Some(PREVIOUS_HOME),
    folders: &[(FOLDER, Some(BATCHES), "M32"), (DESK, Some(FOLDER), "采写桌"), (SOURCES, Some(FOLDER), "资料卡")],
    documents: &[
        Document { key: 3210, folder: FOLDER, title: "M32 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m32.md"), untitled_number: None },
        Document { key: ARTICLE, folder: DESK, title: "灯塔交接记",
            body: include_str!("../../../../scripts/manual-acceptance/m32-article.md"), untitled_number: None },
        Document { key: 3212, folder: DESK, title: "码头排班",
            body: "周四轮到梁师傅，周五轮到沈师傅。晚班的第一件事，是翻开前一天的灯塔交接簿。", untitled_number: None },
        Document { key: 3213, folder: SOURCES, title: "值班名单",
            body: "联络簿上按班次写了四个名字。梁师傅值周四的夜班，周五早班由小林来接。", untitled_number: None },
        Document { key: 3214, folder: FOLDER, title: "", body: "雨停以后，站台的灯照亮了倒映在铁轨旁的一排窗。", untitled_number: Some(7) },
    ],
    images: &[],
    overview_additions: &[("drafts-windows-and-editing", include_str!("../../../../scripts/manual-acceptance/m32-overview.md"))],
    extras: Some(prepare),
};

pub(super) fn update_corner_directions(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    // Replace only the shipped direction lines in their own guides. Trials,
    // edited instructions, missing samples and their line endings stay intact.
    for (key, templates) in [
        (OVERVIEW, &[include_str!("../../../../scripts/manual-acceptance/overview.md"), include_str!("../../../../scripts/manual-acceptance/m32-overview.md")][..]),
        (HOME, &[include_str!("../../../../scripts/manual-acceptance/m28.md")][..]),
        (EDITOR, &[include_str!("../../../../scripts/manual-acceptance/editor.md")][..]),
        (m29::BATCH.home, &[include_str!("../../../../scripts/manual-acceptance/m29.md")][..]),
    ] {
        let guide = id(key);
        let body: Option<String> = tx.query_row("SELECT body FROM documents WHERE id=?1", [&guide], |r| r.get(0)).optional()?;
        let Some(body) = body else { continue };
        let lines: Vec<_> = templates.iter().flat_map(|text| text.lines())
            .filter(|line| line.contains("窗口右上边缘"))
            .map(|line| (line.replace("窗口右上边缘", "窗口底边"), line)).collect();
        let mut updated = String::with_capacity(body.len());
        for line in body.split_inclusive('\n') {
            let content = line.trim_end_matches(['\r','\n']);
            if let Some((_, new)) = lines.iter().find(|(old, _)| old == content) {
                updated.push_str(new);
                updated.push_str(&line[content.len()..]);
            } else {
                updated.push_str(line);
            }
        }
        if updated != body {
            crate::storage::replace_document_body_in_transaction(tx, &guide, &updated, "验收入口位置更新前", now)?;
        }
    }
    Ok(())
}

fn prepare(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    for (ordinal, key, name, body) in [
        (1, 3220, "采访提纲", "给梁师傅的三个问题\n\n第一盏灯在哪儿亮？谁先听见接班的脚步？交接簿一直放在哪里？"),
        (2, 3221, "二稿", "交班从那枚带划痕的钥匙开始。\n\n下面留给正文摘录。"),
    ] {
        tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,?6)", params![id(key), id(ARTICLE), name, body, ordinal, now])?;
    }
    Ok(())
}
