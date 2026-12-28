import { resourceMarkdownInsertion } from "./resourceInsertion";
export const THOUGHTRAIL_ASSET_URI_PREFIX = "thoughtrail-asset://";
export const MIN_IMAGE_WIDTH = 1;
export const MAX_IMAGE_WIDTH = 4096;

export interface ThoughtRailImageReference {
  assetId: string;
  alt: string;
  syntaxFrom: number;
  syntaxTo: number;
  urlFrom: number;
  urlTo: number;
  displayWidth?: number;
}

export interface ImageInsertionItem {
  assetId: string;
  fileName: string;
  /** A reused library picture keeps its description and width. */
  alt?: string;
  width?: number | null;
}

const INTERNAL_IMAGE_PATTERN =
  /!\[([^\]\n]*)\]\((thoughtrail-asset:\/\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))(?: "tr-width=(\d{1,5})")?\)/gi;

export function parseThoughtRailImageReferences(body: string): ThoughtRailImageReference[] {
  return [...body.matchAll(INTERNAL_IMAGE_PATTERN)].map((match) => {
    const syntaxFrom = match.index;
    const whole = match[0];
    const url = match[2];
    const urlFrom = syntaxFrom + whole.indexOf(url);
    return {
      assetId: match[3],
      alt: match[1],
      syntaxFrom,
      syntaxTo: syntaxFrom + whole.length,
      urlFrom,
      urlTo: urlFrom + url.length,
      ...(match[4] && Number(match[4]) >= MIN_IMAGE_WIDTH && Number(match[4]) <= MAX_IMAGE_WIDTH ? { displayWidth: Number(match[4]) } : {})
    };
  });
}

export function imageWidthChange(body: string, from: number, width: number | null) {
  const reference = parseThoughtRailImageReferences(body).find(reference => reference.syntaxFrom === from);
  if (!reference || (width !== null && (!Number.isFinite(width) || width < MIN_IMAGE_WIDTH || width > MAX_IMAGE_WIDTH))) return null;
  return { from: reference.urlTo, to: reference.syntaxTo - 1,
    insert: width === null ? "" : ` "tr-width=${Math.round(width)}"` };
}

export function isSupportedImageFile(file: File): boolean {
  return (
    ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(file.type) ||
    /\.(png|jpe?g|gif|webp)$/i.test(file.name)
  );
}

export function imageAltFromFileName(fileName: string): string {
  const withoutExtension = fileName.replace(/\.(png|jpe?g|gif|webp)$/i, "");
  const cleaned = withoutExtension
    .replace(/[\[\]\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return [...(cleaned || "图片")].slice(0, 80).join("");
}

export function buildImageMarkdownInsertion(
  body: string,
  requestedPosition: number,
  items: readonly ImageInsertionItem[]
): { from: number; insert: string; cursor: number } | null {
  if (items.length === 0) return null;
  const from = Math.max(0, Math.min(body.length, requestedPosition));
  const images = items
    .map((item) => {
      const alt = item.alt === undefined ? imageAltFromFileName(item.fileName) : item.alt.replace(/[\]\r\n]+/g, " ");
      const width = item.width && Number.isInteger(item.width) && item.width >= MIN_IMAGE_WIDTH && item.width <= MAX_IMAGE_WIDTH
        ? ` "tr-width=${item.width}"` : "";
      return `![${alt}](${THOUGHTRAIL_ASSET_URI_PREFIX}${item.assetId}${width})`;
    })
    .join("\n");
  const insert = resourceMarkdownInsertion(body, from, images);
  return { from, insert, cursor: from + insert.length };
}
