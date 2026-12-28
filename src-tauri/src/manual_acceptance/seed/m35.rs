use super::{Batch, Document, BATCHES};

const FOLDER: u16 = 3500;
const HOME: u16 = 3510;
pub(super) const PHONE: u16 = 3520;
pub(super) const STRIP: u16 = 3521;
pub(super) const SCROLL: u16 = 3522;
pub(super) const WIDE: u16 = 3523;

const LONG_BODY: &str = "### 渡口夜班记录\n\n\
第一段：晚班船靠岸时，岸上的灯刚亮。\n\n第二段：老周把缆绳绕了三圈，才回头看水尺。\n\n\
第三段：水尺上的红线比昨天低了一格。\n\n第四段：候船的人把伞靠在栏杆上，伞尖还在滴水。\n\n\
第五段：对岸传来两声汽笛，没有人起身。\n\n第六段：售票亭的窗口关了一半，里面的收音机还开着。\n\n\
第七段：一只白鹭从桥下飞过，贴着水面往东去。\n\n第八段：老周说，再等十分钟就收工。\n\n\
第九段：最后一位乘客跑下石阶，鞋底沾着泥。\n\n第十段：船离岸时，岸灯在水里拉出一道长影。\n\n\
第十一段：过了桥洞，风一下子大起来。\n\n第十二段：船头的旗子被吹得笔直。\n\n\
第十三段：北岸的避雨棚下已经没人了。\n\n第十四段：老周把船速放慢，让船顺着水流靠过去。\n\n\
第十五段：缆绳甩上岸，正好挂住木桩。\n\n第十六段：乘客跳上石阶，回头说了声谢谢。\n\n\
第十七段：返程时，河面上只剩我们一条船。\n\n第十八段：远处的灯塔每隔六秒亮一次。\n\n\
第十九段：老周数着灯塔的闪光，算回程还要多久。\n\n第二十段：靠回南岸时，钟楼刚敲过十点。\n\n\
最后一行：滚到底时，这一行停在信息栏上方，下面不再留出大片空白。";

pub(super) const BATCH: Batch = Batch {
    name: "M35", folder: FOLDER, home: HOME, draft: 3511, idle_draft: None,
    previous_home_digest: None,
    folders: &[(FOLDER, Some(BATCHES), "M35")],
    documents: &[
        Document { key: HOME, folder: FOLDER, title: "M35 本轮验收",
            body: include_str!("../../../../scripts/manual-acceptance/m35.md"), untitled_number: None },
        Document { key: 3511, folder: FOLDER, title: "", body: "傍晚去渡口等船，候船室里只有一盏灯。售票员说末班船晚了二十分钟，因为上游放水。", untitled_number: Some(10) },
        Document { key: 3512, folder: FOLDER, title: "长图对照",
            body: "横图（对照，应与改版前一样高）：\n\n{{M35_WIDE}}\n\n\
9:16 手机截图：\n\n{{M35_PHONE}}\n\n1:3 长条：\n\n{{M35_STRIP}}\n\n1:10 长截图：\n\n{{M35_SCROLL}}\n\n\
下面这张截图以前用「+」放大过，宽度已存为 480：\n\n{{M35_PHONE_480}}", untitled_number: None },
        Document { key: 3513, folder: FOLDER, title: "多段选择练习",
            body: "第一段文字甲：渡口的石阶一共十二级。\n\n第二段文字乙：涨水时只露出最上面四级。\n\n\
第三段文字丙：老周在第六级刻了一道记号。\n\n第四段文字丁：那道记号是去年秋天最高的水位。", untitled_number: None },
        Document { key: 3514, folder: FOLDER, title: "三行短稿",
            body: "岸灯亮了。\n船还没来。\n候船室很安静。", untitled_number: None },
        Document { key: 3515, folder: FOLDER, title: "长稿到底", body: LONG_BODY, untitled_number: None },
        Document { key: 3516, folder: FOLDER, title: "", body: "下午去看了新修的木栈道。栈道比旧的宽一倍，扶手刷了防水漆，走上去还有松木的味道。", untitled_number: Some(11) },
        Document { key: 3517, folder: FOLDER, title: "", body: "渡口的老钟停了三天，今天终于修好。修钟的师傅说，是发条被潮气锈住了。", untitled_number: Some(12) },
    ],
    images: &[
        (PHONE, include_bytes!("../../../../scripts/manual-acceptance/m35-phone.png")),
        (STRIP, include_bytes!("../../../../scripts/manual-acceptance/m35-strip.png")),
        (SCROLL, include_bytes!("../../../../scripts/manual-acceptance/m35-scroll.png")),
        (WIDE, include_bytes!("../../../../scripts/manual-acceptance/m35-wide.png")),
    ],
    overview_additions: &[("tall-images-and-passages", include_str!("../../../../scripts/manual-acceptance/m35-overview.md"))],
    extras: None,
};
