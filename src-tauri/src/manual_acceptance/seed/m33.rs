use super::{id, Batch, Document, FixtureResult, BATCHES};
use rusqlite::{params, Transaction};

const FOLDER: u16 = 3300;
const HOME: u16 = 3310;

pub(super) const BATCH: Batch = Batch {
    name: "M33", folder: FOLDER, home: HOME, draft: 3312, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M33")],
    documents: &[
        Document { key: HOME, folder: FOLDER, title: "M33 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m33.md"), untitled_number: None },
        Document { key: 3311, folder: FOLDER, title: "渡口初稿",
            body: "傍晚的雨刚停，第一趟晚班船沿着北岸驶来。\n\n先记下乘客的话，再想开头怎么写。", untitled_number: None },
        Document { key: 3312, folder: FOLDER, title: "", body: "岸灯亮起的时候，远处传来了汽笛。", untitled_number: Some(8) },
    ],
    images: &[],
    overview_additions: &[("side-editing", include_str!("../../../../scripts/manual-acceptance/m33-overview.md"))],
    extras: Some(prepare),
};

fn prepare(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    let questions = id(3320);
    for (key, ordinal, name, body) in [
        (3320, 1, "采访提纲", "晚班船靠哪座桥？\n\n记下船工说过的第一句话。"),
        (3321, 2, "二稿", "雨停以后，北岸渡口的石阶上留下两排脚印。\n\n船工弯腰拎起缆绳，抬头看了一眼岸灯。"),
    ] {
        tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
            VALUES(?1,?2,?3,?4,?5,?6,?6)", params![id(key),id(HOME),name,body,ordinal,now-60_000])?;
    }
    crate::storage::side_drafts::history::checkpoint(tx, &questions, now-60_000, "periodic")?;
    tx.execute("UPDATE side_drafts SET body=?1,revision=revision+1,updated_at=?2 WHERE id=?3",
        params!["晚班船几点靠岸？\n\n问问船工，最后一班渡船通常有几位乘客。",now,questions])?;
    Ok(())
}
