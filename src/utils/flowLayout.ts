import { parseThoughtRailImageReferences } from "./images";
import { imageDisplaySize, imageHeightLimit, imageRowPadding, knownImageDimensions, pendingImageHeight, type ImageHeightLimit } from "./imageDimensions";
import type { ImageAsset } from "../types";

export interface FlowTextGeometry { width: number; fontSize: number; lineHeight: number; letterSpacing: number; imageHeightLimit?: ImageHeightLimit }
// Without a measured flow viewport, use the bounds of a full-height window.
const FALLBACK_IMAGE_HEIGHT_LIMIT = imageHeightLimit(1080);
export const DEFAULT_FLOW_TEXT_GEOMETRY: FlowTextGeometry = { width: 760, fontSize: 14, lineHeight: 24.5, letterSpacing: 0 };

// An estimate only, superseded by the virtualizer's measured card. Do not cap a
// long document or count a resource as its Markdown line. No offscreen rendering.
export function estimateFlowLayoutHeight(body: string, assets: ReadonlyMap<string, ImageAsset>, geometry: FlowTextGeometry) {
  const width = Math.max(100, geometry.width), fontSize = Math.max(8, geometry.fontSize);
  let resourceHeight = 0;
  const images = parseThoughtRailImageReferences(body);
  for (const image of [...images].reverse()) {
    const asset = assets.get(image.assetId), size = asset && knownImageDimensions(asset);
    const limit = geometry.imageHeightLimit ?? FALLBACK_IMAGE_HEIGHT_LIMIT;
    resourceHeight += (size ? imageDisplaySize(size, width, image.displayWidth, limit).height : asset ? pendingImageHeight(limit) : 24) +
      imageRowPadding(limit.compact);
    body = body.slice(0, image.syntaxFrom) + body.slice(image.syntaxTo);
  }
  body = body.replace(/\[[^\]\n]*\]\(thoughtrail-file:\/\/[^)]+\)/g, () => { resourceHeight += 40; return ""; });
  const lines = body.split("\n").reduce((total, line) => {
    const estimatedWidth = [...line].reduce((sum, char) => sum + fontSize * (char.charCodeAt(0) > 255 ? 1 : 0.55) + geometry.letterSpacing, 0);
    return total + Math.max(1, Math.ceil(estimatedWidth / width));
  }, 0);
  return Math.max(150, 110 + resourceHeight + lines * geometry.lineHeight);
}
