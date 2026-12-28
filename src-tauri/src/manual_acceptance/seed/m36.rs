use super::{id, Batch, Document, FixtureResult, BATCHES};
use rusqlite::{params, Transaction};

const FOLDER: u16 = 3600;
const HOME: u16 = 3610;
const EXCERPT: u16 = 3613;
const COLLECTION: u16 = 3620;
/// Untitled drafts with a current proposal, ready to adopt without running a model.
const PROPOSED: [(u16, &str); 4] = [
    (3614, "河堤路灯"),
    (3615, "桂花糕与早班船"),
    (3616, "码头潮汐牌"),
    (3617, "江面口琴声"),
];

pub(super) const BATCH: Batch = Batch {
    name: "M36", folder: FOLDER, home: HOME, draft: 3611, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M36")],
    documents: &[
        Document { key: HOME, folder: FOLDER, title: "M36 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m36.md"), untitled_number: None },
        Document { key: 3611, folder: FOLDER, title: "", body: "傍晚的渡口起了雾，对岸的灯只剩一团光晕。售票员把末班船的牌子翻了过来。", untitled_number: Some(13) },
        Document { key: 3612, folder: FOLDER, title: "图片替换练习",
            body: "选中方括号这一段再粘贴截图，图片会替换选中的文字：\n\n\
岸边的水尺【把这几个字换成图片】在雨后又涨了一格。\n\n\
多处练习：甲处的几个字在这里，乙处的几个字在那里。", untitled_number: None },
        Document { key: EXCERPT, folder: FOLDER, title: "多段摘录练习",
            body: "第一段：渡口的石阶一共十二级，涨水时只露出最上面四级。\n\n\
第二段：老周在第六级刻了一道记号，那是去年秋天最高的水位。\n\n\
第三段：候船的人喜欢坐在第九级，那里正好晒得到下午的太阳。\n\n\
第四段：最下面一级长满青苔，没人敢踩。", untitled_number: None },
        Document { key: 3614, folder: FOLDER, title: "", body: "雨停以后，河堤上的路灯一盏接一盏亮起来，像有人沿着堤岸慢慢走过去点灯。", untitled_number: Some(14) },
        Document { key: 3615, folder: FOLDER, title: "", body: "早班船上遇到一位卖桂花糕的老人，她说每年这个时候都会坐船去对岸的集市。", untitled_number: Some(15) },
        Document { key: 3616, folder: FOLDER, title: "", body: "码头新换的木牌上写着潮汐时刻，最高潮在下午三点二十分。", untitled_number: Some(16) },
        Document { key: 3617, folder: FOLDER, title: "", body: "夜里听见江面上有人吹口琴，曲子断断续续，直到最后一班渡轮靠岸才停。", untitled_number: Some(17) },
    ],
    images: &[],
    overview_additions: &[("image-paste-excerpts-and-adoption", include_str!("../../../../scripts/manual-acceptance/m36-overview.md"))],
    extras: Some(prepare),
};

fn prepare(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    for (rank, (key, title)) in PROPOSED.into_iter().enumerate() {
        // Distinct modification times give the adoption list a stable newest-first order.
        tx.execute(
            "UPDATE documents SET proposed_title=?2, proposed_body_hash=content_hash, updated_at=?3 WHERE id=?1",
            params![id(key), title, now - 60_000 * (rank as i64 + 1)],
        )?;
    }
    tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at)
        VALUES(?1,?2,'摘录收集','这里收集正文里摘出来的句子。',1,?3,?3)", params![id(COLLECTION), id(EXCERPT), now])?;
    Ok(())
}
