import { untranslated } from "../i18n/runtime";
import type { DocumentType } from "../types";

/** Libraries store types in Chinese whatever the interface language is; only their labels are translated. */
const LABELS: Record<DocumentType, string> = {
  未分类: "未分类", 独立原创故事: "独立原创故事", 二次创作: "二次创作", 续作: "续作", 灵感碎片: "灵感碎片", 资料: "资料"
};
export const DOCUMENT_TYPES = Object.keys(LABELS) as DocumentType[];
export const UNCATEGORIZED = untranslated("未分类");
export const documentTypeLabel = (type: string): string => LABELS[type as DocumentType] ?? type;
