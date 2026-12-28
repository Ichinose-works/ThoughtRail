use super::{id, Batch, Document, FixtureResult, BATCHES};
use rusqlite::{params, Transaction};

const FOLDER: u16 = 3700;
const HOME: u16 = 3710;
const CUT: u16 = 3713;
const COLLECTION: u16 = 3720;

pub(super) const BATCH: Batch = Batch {
    name: "M37", folder: FOLDER, home: HOME, draft: 3711, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M37")],
    documents: &[
        Document { key: HOME, folder: FOLDER, title: "M37 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m37.md"), untitled_number: None },
        Document { key: 3711, folder: FOLDER, title: "", body: "清早的渡口还没开闸，卖早点的推车已经停在台阶下面，蒸笼冒着白气。", untitled_number: Some(18) },
        Document { key: 3712, folder: FOLDER, title: "原图粘回练习",
            body: "右键下面这张图选「复制图片」，再到最后的空行按 Ctrl+V：\n\n{{M37_SOURCE}}\n\n粘到这里：\n\n", untitled_number: None },
        Document { key: CUT, folder: FOLDER, title: "摘录剪切练习",
            body: "第一段：渡船的汽笛响了两声，岸上的人才慢慢站起来。\n\n\
第二段：售票亭的窗口贴着新的时刻表，末班船改到晚上九点。\n\n\
第三段：老周把缆绳盘好，坐在船头抽了一支烟。", untitled_number: None },
    ],
    images: &[],
    overview_additions: &[("window-order-image-reuse-and-cut", include_str!("../../../../scripts/manual-acceptance/m37-overview.md"))],
    extras: Some(prepare),
};

fn prepare(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
        VALUES(?1,?2,'剪切收集','从正文剪下来的句子接在这里。',1,?3,?3)", params![id(COLLECTION), id(CUT), now])?;
    Ok(())
}
