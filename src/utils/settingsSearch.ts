import type { AppSettingsSection } from "../components/AppSettingsDialog";
import { closeness } from "./nameMatch";
import { SHORTCUT_DEFINITIONS, type ShortcutPreferences } from "./shortcutPreferences";

export interface SettingsEntry {
  section: AppSettingsSection;
  /** The part of the page it stands in; a whole page has none. */
  group?: string;
  label: string;
  /** Other words people look for. */
  words?: string;
  /** What to look for on the page, best first, when the page does not show the label itself. */
  find?: readonly string[];
}

/** Rows that wait for a model lead to where one is chosen. */
const needsModel = (label: string) => [label, "默认模型"];

/** Rows that wait for a picture lead to where one is chosen. */
const needsPicture = (label: string) => [label, "图片…", "图片"];

/** Every row of the settings by the name it has on its page. `SettingsSearch.test.tsx` opens each of them. */
export const SETTINGS_ROWS: readonly SettingsEntry[] = [
  { section: "editor", group: "语言（Language）", label: "语言（Language）", words: "界面语言 中文 英文 英语 english chinese" },
  { section: "editor", group: "主题", label: "主题", words: "深色 浅色 暗色 夜间 配色 皮肤" },
  { section: "editor", group: "主题", label: "背景图片", words: "壁纸 自定义 插画 更换 移除 位置 对齐 居中 靠左 靠右", find: ["更换…", "图片…", "图片"] },
  ...[["图片浓淡", "背景 透明度 清楚"], ["图片摆放", "背景 填满 完整显示 平铺 裁切 显示不全"], ["图片大小", "背景 缩放 放大"], ["正文垫纸", "背景 看不清 底色 透明度"], ["延伸到目录", "背景 侧栏 左侧栏"],
    ["信息栏与设置", "背景 透明度 状态栏 历史 回收站"], ["取自图片的配色", "提取 颜色 深色"]].map(([label, words]) =>
    ({ section: "editor" as const, group: "主题", label, words, find: needsPicture(label) })),
  { section: "editor", group: "主题", label: "自定义颜色", words: "强调色 目录 背景 文字 选中 配色" },
  { section: "editor", group: "主题", label: "文件夹颜色", words: "重新分配" },
  { section: "editor", group: "正文", label: "正文字号", words: "字体大小 文字大小 放大 缩小 缩放" },
  { section: "editor", group: "正文", label: "正文字体", words: "本机字体 宋体 黑体" },
  { section: "editor", group: "正文", label: "行高", words: "行距 行间距" },
  { section: "editor", group: "正文", label: "字距", words: "字间距 字符间距" },
  { section: "editor", group: "稿名", label: "稿名的字体和字号", words: "标题 字体大小", find: ["稿名"] },
  { section: "editor", group: "稿名", label: "题下线", words: "标题 分隔线" },
  { section: "editor", group: "图片", label: "正文里的图片", words: "预览 高度 大小 紧凑" },
  { section: "editor", group: "应用图标", label: "应用图标", words: "任务栏 桌面 快捷方式 开始菜单" },
  { section: "editor", label: "恢复默认外观", words: "重置" },

  { section: "other", group: "打开与新建", label: "多页签", words: "标签页 单篇 窗口" },
  { section: "other", group: "打开与新建", label: "一图流单独开页签", words: "标签页 连续阅读" },
  { section: "other", group: "打开与新建", label: "单击目录即打开文档", words: "双击 侧栏" },
  { section: "other", group: "打开与新建", label: "关闭时删除空白新稿", words: "临时 草稿 清理 自动删除" },
  { section: "other", group: "编辑", label: "自动补全", words: "括号 引号 配对符号 列表" },
  { section: "other", group: "编辑", label: "显示字数", words: "字数统计" },
  { section: "other", group: "目录与窗口", label: "新窗口收起目录", words: "侧栏 隐藏" },
  { section: "other", group: "目录与窗口", label: "定位时折叠其他文件夹", words: "侧栏 收起" },
  { section: "other", group: "目录与窗口", label: "底部显示完整路径", words: "状态栏 位置" },
  { section: "other", group: "目录与窗口", label: "在「已解决」里新建时放到上一层", words: "文件夹 完成" },
  { section: "other", group: "目录与窗口", label: "标出还可能被清理的新稿", words: "临时 草稿" },
  { section: "other", group: "编辑", label: "高亮与选区相同的文字", words: "选中 匹配" },
  { section: "other", group: "专注", label: "显示标题", words: "快速记录" },
  { section: "other", group: "专注", label: "滚动时显示顶部分隔线", words: "快速记录" },
  { section: "other", group: "导出", label: "转换为通用 Markdown", words: "下划线 注释 折叠块" },
  { section: "other", group: "导出", label: "包含收在侧稿里的段落", words: "隐藏 摘录 收进侧稿" },

  { section: "shortcuts", label: "行前缀", words: "列表 编号 预设" },
  { section: "shortcuts", label: "移动到文件夹", words: "归类 总集" },
  { section: "shortcuts", label: "恢复默认快捷键", words: "重置", find: ["恢复默认"] },

  { section: "ai", group: "默认模型", label: "默认模型", words: "选择模型 换模型 全部任务" },
  { section: "ai", group: "默认模型", label: "每项任务分别选模型", words: "单独" },
  { section: "ai", group: "默认模型", label: "推理强度和输出详略度", words: "高级控制 思考", find: needsModel("高级控制") },
  { section: "ai", group: "服务与密钥", label: "Ollama（本机）", words: "地址 端口 连接 本地模型" },
  { section: "ai", group: "服务与密钥", label: "OpenAI", words: "api key 密钥 gpt 云端" },
  { section: "ai", group: "服务与密钥", label: "Google", words: "api key 密钥 gemini 云端" },
  { section: "ai", group: "服务与密钥", label: "Anthropic", words: "api key 密钥 claude 云端" },
  { section: "ai", group: "润色", label: "润色程度", words: "强度 改动", find: needsModel("润色程度") },
  ...["空闲时用本机模型给未命名的文档拟题", "未命名的文档显示拟题", "标出由 AI 写的标题"].map(label =>
    ({ section: "ai" as const, group: "拟题", label, words: "自动命名 标题", find: needsModel(label) })),
  { section: "ai", group: "指令", label: "润色时不改的词", words: "专有名词 保护 术语", find: needsModel("润色时不改的词") },
  ...["生成标题的指令", "润色的指令", "整理标签的指令"].map(label =>
    ({ section: "ai" as const, group: "指令", label, words: "提示词 prompt", find: needsModel(label) })),
  { section: "ai", label: "语义搜索", words: "按意思 搜索时默认使用 索引 重建 删除" },
  { section: "ai", group: "语义搜索", label: "向量模型", words: "embedding 嵌入 索引" },

  { section: "library", label: "当前库", words: "改名 重命名 切换 新建 位置 路径" },
  { section: "library", label: "备份", words: "立即备份 检验 恢复 还原 数据库" },
  { section: "library", group: "导出", label: "导出整个想法库", words: "markdown" },
  { section: "library", group: "文件与图片", label: "引用文件时留副本的上限", words: "附件 快照 大小" },
  { section: "library", group: "文件与图片", label: "图片与文件占用", words: "清理 空间 附件 资源" },
  { section: "library", group: "这个库的约定", label: "新文件夹的排序", words: "默认排序 总集" },
  { section: "library", group: "这个库的约定", label: "搬移库设置", words: "导入 导出 迁移 同步" },

  { section: "about", label: "使用技巧", words: "帮助 说明" },
  { section: "about", label: "版本迭代", words: "更新日志 新功能" },
  { section: "about", group: "反馈问题", label: "诊断记录", words: "日志 错误" }
];

/** Names first, closest first; then what only matches by another word or by where it stands. */
export function searchSettings(terms: readonly string[], sections: readonly { id: AppSettingsSection; label: string }[],
  shortcuts: ShortcutPreferences): SettingsEntry[] {
  const names = new Map(sections.map(section => [section.id, section.label]));
  const entries: SettingsEntry[] = [
    ...sections.map(({ id, label }) => ({ section: id, label })),
    ...SETTINGS_ROWS,
    ...SHORTCUT_DEFINITIONS.map(({ id, group, label, description }) =>
      ({ section: "shortcuts" as const, group, label, words: `${description} ${shortcuts[id]}` }))
  ];
  return entries.flatMap(entry => {
    const near = closeness(entry.label, terms)
      ?? (closeness([names.get(entry.section), entry.group, entry.label, entry.words].join(" "), terms) === null ? null : 2);
    return near === null ? [] : [{ near, entry }];
  }).sort((a, b) => a.near - b.near).map(({ entry }) => entry);
}
