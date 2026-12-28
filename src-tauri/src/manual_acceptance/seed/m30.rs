use super::{Batch, Document, BATCHES};

pub(super) const MAP: u16 = 3020;
const FOLDER: u16 = 3000;
const DESK: u16 = 3001;
pub(super) const BATCH: Batch = Batch {
    name: "M30", folder: FOLDER, home: 3010, draft: 3014, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M30"), (DESK, Some(FOLDER), "渡口小记")],
    documents: &[
        Document { key: 3010, folder: FOLDER, title: "M30 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m30.md"), untitled_number: None },
        Document { key: 3011, folder: DESK, title: "渡口原稿", body: "### 过河\n早班船离岸前，船工把缆绳绕在腕上。\n\n靠近木桥的时候，他指了指岸边。\n\n黄昏再来，潮水已经漫过第一级石阶。", untitled_number: None },
        Document { key: 3012, folder: DESK, title: "踏勘手绘图", body: "桥面朝北，图上方为北岸。红点是旧灯塔，绿点是避雨棚。\n\n{{FERRY_MAP}}\n\n昨晚的水位线已经退了。", untitled_number: None },
        Document { key: 3013, folder: DESK, title: "船工口述", body: "老周说，直到钟楼敲过六下，才会解开第一根缆绳。", untitled_number: None },
        Document { key: 3014, folder: FOLDER, title: "", body: "雨刚停，晚班车从路口拐进来。", untitled_number: Some(5) },
    ],
    images: &[(MAP, include_bytes!("../../../../scripts/manual-acceptance/ferry-map.png"))],
    overview_additions: &[("keep-preview-tab", include_str!("../../../../scripts/manual-acceptance/m30-overview.md"))],
    extras: None,
};
