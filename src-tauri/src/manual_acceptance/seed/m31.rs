use super::{m30, Batch, Document, BATCHES};

const FOLDER: u16 = 3100;
const DESK: u16 = 3101;
pub(super) const BEFORE_QUIET: u16 = 3120;
pub(super) const BEFORE_DENSE: u16 = 3121;

pub(super) const BATCH: Batch = Batch {
    name: "M31", folder: FOLDER, home: 3110, draft: 3115, idle_draft: None,
    previous_home_digest: Some("a9577278361404073c03ec199231167383f3d37b3796b3cc3af2b1a64ac7f4c8"),
    folders: &[(FOLDER, Some(BATCHES), "M31"), (DESK, Some(FOLDER), "渡口采写")],
    documents: &[
        Document { key: 3110, folder: FOLDER, title: "M31 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m31.md"), untitled_number: None },
        Document { key: 3111, folder: DESK, title: "渡口晚班",
            body: "### 离岸之前\n晚班船迟到了几分钟。老周没有看表，只把缆绳松开，搭在脚边的木箱上。\n\n船经过木桥时，他指了指北岸。我顺着他的手望过去。\n\n### 回到石阶\n潮痕停在第二级石阶。有人把一枝折断的芦苇横放在那里，记下今天水到过的地方。", untitled_number: None },
        Document { key: 3112, folder: DESK, title: "北岸图记",
            body: "图上方是北岸。绿点标避雨棚，红点标旧灯塔。\n\n{{FERRY_MAP}}\n\n从船头看，木桥横过水面，塔在桥的东侧。", untitled_number: None },
        Document { key: 3113, folder: DESK, title: "船工手记",
            body: "傍晚的钟响第六下，老周才解缆。他把耳朵侧向岸上，还有一趟班船没有回来。", untitled_number: None },
        Document { key: 3114, folder: DESK, title: "改版前的工作区",
            body: "### 单篇写作\n{{BEFORE_QUIET}}\n\n### 三篇资料同时打开\n{{BEFORE_DENSE}}", untitled_number: None },
        Document { key: 3115, folder: FOLDER, title: "", body: "石阶上的潮水正在退去。", untitled_number: Some(6) },
    ],
    images: &[
        (m30::MAP, include_bytes!("../../../../scripts/manual-acceptance/ferry-map.png")),
        (BEFORE_QUIET, include_bytes!("../../../../docs/assets/m31-workspace/before-quiet.png")),
        (BEFORE_DENSE, include_bytes!("../../../../docs/assets/m31-workspace/before-dense.png")),
    ],
    overview_additions: &[
        ("workspace-writing", include_str!("../../../../scripts/manual-acceptance/m31-overview.md")),
        ("title-and-side-draft", include_str!("../../../../scripts/manual-acceptance/m31-title-and-side.md")),
    ],
    extras: None,
};
