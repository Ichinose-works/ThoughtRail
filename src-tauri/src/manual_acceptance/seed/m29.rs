use super::{id, Batch, Document, FixtureResult, BATCHES};
use rusqlite::{params, Transaction};

const FOLDER: u16 = 2900;
const DESK: u16 = 2901;
const NORTH: u16 = 2902;
const SOUTH: u16 = 2903;
const EDITING: u16 = 2904;
const TITLES: u16 = 2905;
const HOME: u16 = 2910;
const ROUTE: u16 = 2911;
const LETTER: u16 = 2912;
const OUTLINE: u16 = 2913;
const DRAFTING: u16 = 2914;
const LONG_PAGE: u16 = 2915;
const PRIVATE_EXERCISE: u16 = 2916;
const TITLE_DEMO: u16 = 2917;
const PROPOSED: u16 = 2918;
pub(super) const TALL_IMAGE: u16 = 2920;

pub(super) const BATCH: Batch = Batch {
    name: "M29",
    folder: FOLDER,
    home: HOME,
    previous_home_digest: None,
    draft: TITLE_DEMO,
    idle_draft: None,
    folders: &[
        (FOLDER, Some(BATCHES), "M29"),
        (DESK, Some(FOLDER), "写作桌"),
        (NORTH, Some(DESK), "北岸"),
        (SOUTH, Some(DESK), "南岸"),
        (EDITING, Some(FOLDER), "编辑练习"),
        (TITLES, Some(FOLDER), "拟题与封存"),
    ],
    documents: &[
        Document {
            key: HOME, folder: FOLDER, title: "M29 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m29.md"), untitled_number: None,
        },
        Document {
            key: ROUTE, folder: DESK, title: "河岸路线",
            body: "早班走北岸，先到堤下。水尺旁系着一条蓝绳。\n\n转过桥脚，石壁上刻着水尺的旧读数。\n\n过午再到下游，水尺顶端刚好露出一道白线。\n\n归途中把水尺的四次读数记入巡河表。", untitled_number: None,
        },
        Document {
            key: LETTER, folder: DESK, title: "桥头来信",
            body: "致桥头值班员\n\n木桥第七块踏板上，有一枚朝着上游的三角刻痕。\n\n信封里还夹着半张旧船票。我把邮戳的日期抄在背面，等明天来人时一起核对。", untitled_number: None,
        },
        Document {
            key: OUTLINE, folder: DESK, title: "值班提纲",
            body: "早班\n\n记下交班的时间与地点。\n\n午班\n\n把桥头来信里的原话引到这里，然后在后面写自己的核对意见。\n\n晚班\n\n列出第二天还要看的两处河岸。", untitled_number: None,
        },
        Document {
            key: DRAFTING, folder: EDITING, title: "河岸手稿",
            body: "清晨有人沿着堤顶走了一圈。\n\n我想把这句话放在开篇，暂且保留原样。\n\n煤灰色的旧船靠在坡脚。\n\n白鹭落在栏杆外沿，直到钟声响起才飞走。", untitled_number: None,
        },
        Document {
            key: LONG_PAGE, folder: EDITING, title: "长页与资源",
            body: include_str!("../../../../scripts/manual-acceptance/m29-editor.md"), untitled_number: None,
        },
        Document {
            key: PRIVATE_EXERCISE, folder: TITLES, title: "封存便条",
            body: "这是虚构的展览道具登记。\n\n纸条上的识别码是 野菱七六。投递前记下这四个字，随后用它分别查普通搜索与私密正文搜索。", untitled_number: None,
        },
        Document {
            key: TITLE_DEMO, folder: TITLES, title: "",
            body: "雨刚停，沿河旧站台的灯一盏盏亮起来。水光沿着白线慢慢后退，晚班车折进弯道。", untitled_number: Some(3),
        },
        Document {
            key: PROPOSED, folder: TITLES, title: "",
            body: "薄雾散开，桥头的信号灯照亮了迟到的班船。船长向岸边的人挥了挥手。", untitled_number: Some(4),
        },
    ],
    images: &[(TALL_IMAGE, include_bytes!("../../../../scripts/manual-acceptance/river-gauge.png"))],
    overview_additions: &[
        ("november-editor-workspace", include_str!("../../../../scripts/manual-acceptance/m29-overview.md")),
        ("november-menu-heading-thumbnail", include_str!("../../../../scripts/manual-acceptance/m29-rework.md")),
    ],
    extras: Some(prepare),
};

fn prepare(tx: &Transaction<'_>, _: i64) -> FixtureResult<()> {
    for (rank, folder) in [DESK, EDITING, TITLES].into_iter().enumerate() {
        tx.execute(
            "UPDATE folders SET tree_rank=?2 WHERE id=?1",
            params![id(folder), rank as i64 + 1],
        )?;
    }
    for (rank, folder) in [NORTH, SOUTH].into_iter().enumerate() {
        tx.execute(
            "UPDATE folders SET tree_rank=?2 WHERE id=?1",
            params![id(folder), rank as i64 + 3],
        )?;
    }
    tx.execute(
        "UPDATE documents SET proposed_title='雾散后的班船', proposed_body_hash=content_hash WHERE id=?1",
        [id(PROPOSED)],
    )?;
    Ok(())
}
