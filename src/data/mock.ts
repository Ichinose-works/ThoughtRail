import type { ThoughtDocument, ThoughtFolder } from "../types";

export const mockFolders: ThoughtFolder[] = [
  { id: "inbox", name: "收件箱", accent: "#d97706", parentId: null, rank: "a0", sortMode: "manual" },
  { id: "night-train", name: "雨夜列车", accent: "#367d70", parentId: null, rank: "a1", sortMode: "manual" },
  { id: "mist-harbor", name: "雾港", accent: "#59708b", parentId: null, rank: "a2", sortMode: "manual" },
  { id: "nameless-islands", name: "无名群岛", accent: "#7a6a9a", parentId: null, rank: "a3", sortMode: "manual" },
  { id: "fanwork", name: "二创", accent: "#9a654f", parentId: null, rank: "a4", sortMode: "manual" },
  { id: "sparks", name: "灵感碎片", accent: "#af861f", parentId: null, rank: "a5", sortMode: "manual" }
];

const titleSeeds = [
  "雨夜列车上的陌生来信",
  "终点站不存在",
  "把车票折成两半的人",
  "雾港最后一盏灯",
  "潮汐把名字送回来",
  "无名群岛观测记录",
  "钟楼背面的第二条街",
  "醒来后世界少了一种颜色",
  "只在周三出现的邮局",
  "关于旧地图的一点想法",
  "她把结局写在故事开头",
  "暂时还没有名字的片段"
];

const paragraphSeeds = [
  "列车离开旧城以后，雨一直追着车窗向后流。她在座位夹层里摸到一封没有署名的信，纸边已经被潮气卷起。",
  "信件似乎来自十年后的自己，但里面没有预言，只写着一些极普通的生活细节：站台上的橘猫、被换掉的路牌，以及某个人把车票折成两半的习惯。",
  "或许重点不是「未来知道什么」，而是未来的她为什么拼命想让现在的自己记住这些无关紧要的小事。",
  "雾从港口一路漫进城里，街道的尽头只剩下灯塔规律的闪光。每次灯光扫过窗户，房间里的摆设都会稍微改变位置。",
  "这个故事可以从一个非常小的误会开始：所有人都知道那座岛不存在，只有主角收到了一封写着返航日期的船票。",
  "## 继续发展的方向\n\n- 让重复出现的物件承担时间线索\n- 保留一个无法被解释的小细节\n- 结尾回到开头出现过的普通动作"
];

const kinds = ["原创故事", "续作候选", "人物片段", "场景", "二创", "ひらめき"];

function paddedIndex(index: number): string {
  return String(index + 1).padStart(5, "0");
}

export function buildMockDocuments(count: number): ThoughtDocument[] {
  return Array.from({ length: count }, (_, index) => {
    const folder = mockFolders[index % mockFolders.length];
    const paragraphCount = 2 + (index % 6);
    const paragraphs = Array.from(
      { length: paragraphCount },
      (_, paragraphIndex) => paragraphSeeds[(index + paragraphIndex) % paragraphSeeds.length]
    );

    return {
      id: `mock-${paddedIndex(index)}`,
      title: `${titleSeeds[index % titleSeeds.length]}${index >= titleSeeds.length ? ` · ${paddedIndex(index)}` : ""}`,
      body: paragraphs.join("\n\n"),
      folderId: folder.id,
      kind: kinds[index % kinds.length],
      tags: ["时间错位", "来信", index % 3 === 0 ? "需要续写" : "重复意象"],
      updatedLabel: index < 4 ? "今天" : index < 18 ? "昨天" : `${1 + (index % 28)} 日前`,
      createdAt: Date.now() - index * 2 * 60 * 60 * 1000,
      updatedAt: Date.now() - index * 60 * 60 * 1000,
      sequence: index,
      viewState: {
        documentId: `mock-${paddedIndex(index)}`,
        anchor: 0,
        head: 0,
        scrollTop: 0,
        updatedAt: 0
      }
    };
  });
}

export function estimateDocumentHeight(body: string): number {
  const visualLines = body
    .split("\n")
    .reduce((total, line) => total + Math.max(1, Math.ceil(line.length / 44)), 0);
  return Math.min(920, Math.max(190, 126 + visualLines * 28));
}
