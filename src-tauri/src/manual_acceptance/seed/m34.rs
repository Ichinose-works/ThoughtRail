use super::{id, Batch, Document, FixtureResult, BATCHES};
use rusqlite::{params, Transaction};

const FOLDER: u16 = 3400;
const HOME: u16 = 3410;

pub(super) const BATCH: Batch = Batch {
    name: "M34", folder: FOLDER, home: HOME, draft: 3411, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M34")],
    documents: &[
        Document { key: HOME, folder: FOLDER, title: "M34 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m34.md"), untitled_number: None },
        Document { key: 3411, folder: FOLDER, title: "", body: "船工送来一封讲述渡口往事的信。", untitled_number: Some(9) },
    ],
    images: &[],
    overview_additions: &[("side-archive", include_str!("../../../../scripts/manual-acceptance/m34-overview.md"))],
    extras: Some(prepare),
};

fn prepare(tx: &Transaction<'_>, now: i64) -> FixtureResult<()> {
    for (key, ordinal, name, body, archived_at) in [
        (3420, 1, "渡口采访", "船工把信递给我。\n\n末班船过桥时，两岸的灯刚好亮起。", None),
        (3421, 2, "岸灯札记", "今天记下岸边第三盏灯的位置。", None),
        (3422, 3, "上周记录", "上周涨水，石阶只露出最后两级。", Some(now)),
    ] {
        tx.execute("INSERT INTO side_drafts(id,document_id,name,body,ordinal,created_at,updated_at,archived_at)
            VALUES(?1,?2,?3,?4,?5,?6,?6,?7)", params![id(key),id(HOME),name,body,ordinal,now,archived_at])?;
    }
    Ok(())
}
