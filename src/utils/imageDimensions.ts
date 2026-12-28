import type { ImageAsset } from "../types";
export interface ImageDimensions { width: number; height: number }
const sizes = new Map<string, ImageDimensions>();
const key = (asset: ImageAsset) => `${asset.id}:${asset.sha256}:${asset.mimeType}`;
export function rememberImageDimensions(asset: ImageAsset, size: ImageDimensions) {
  sizes.set(key(asset), size);
}
export const knownImageDimensions = (asset: ImageAsset) => sizes.get(key(asset));
export const clearImageDimensions = () => sizes.clear();

export const DEFAULT_IMAGE_HEIGHT_PERCENT = 33;
export const MIN_IMAGE_HEIGHT_PERCENT = 5;
/** A default landscape or square preview is this high; a portrait uses it as its width. */
export const COMPACT_IMAGE_HEIGHT = 135;
/** The tallest default portrait preview. */
export const TALL_IMAGE_HEIGHT = 360;
const TALL_IMAGE_VIEWPORT_PERCENT = 50;
/** Matches the stylesheet's default preview width. */
const DEFAULT_IMAGE_WIDTH = 720;
const MAX_IMAGE_ROW_PADDING = 16;

/** Height bounds for previews without a manual width in one scroll viewport. */
export interface ImageHeightLimit {
  /** Landscape and square height, portrait short side, and the base of the row padding. */
  compact: number;
  /** The highest a portrait may grow while keeping its short side near `compact`. */
  tall: number;
}

// Each budget includes the figure's padding so it limits the occupied editor row.
function rowBudget(viewportHeight: number, percent: number) {
  const budget = Math.max(1, Math.floor(viewportHeight * percent / 100));
  return budget - Math.min(MAX_IMAGE_ROW_PADDING, budget / 5);
}

/** A custom percentage of the editor height replaces both default bounds. */
export function imageHeightLimit(viewportHeight: number, customPercent?: number): ImageHeightLimit {
  if (customPercent !== undefined) {
    const height = rowBudget(viewportHeight, customPercent);
    return { compact: height, tall: height };
  }
  const compact = Math.min(COMPACT_IMAGE_HEIGHT, rowBudget(viewportHeight, DEFAULT_IMAGE_HEIGHT_PERCENT));
  const half = Math.floor(Math.max(1, viewportHeight) * TALL_IMAGE_VIEWPORT_PERCENT / 100) - imageRowPadding(compact);
  return { compact, tall: Math.max(compact, Math.min(TALL_IMAGE_HEIGHT, half)) };
}
export const sameImageHeightLimit = (left: ImageHeightLimit | undefined, right: ImageHeightLimit | undefined) =>
  left?.compact === right?.compact && left?.tall === right?.tall;
export const imageRowPadding = (compactHeight: number) => Math.min(MAX_IMAGE_ROW_PADDING, compactHeight / 4);

/**
 * A manual width is bounded only by the editor width and the picture's own pixels.
 * Otherwise a portrait keeps its short side near the compact height up to the tall bound.
 */
export function imageDisplaySize(size: ImageDimensions, availableWidth: number, displayWidth: number | undefined, limit: ImageHeightLimit) {
  const widthScale = Math.min(1, Math.max(1, availableWidth) / size.width, (displayWidth ?? DEFAULT_IMAGE_WIDTH) / size.width);
  const maxHeight = displayWidth !== undefined ? Infinity : size.height > size.width
    ? Math.min(limit.tall, limit.compact * size.height / size.width) : limit.compact;
  const scale = Math.min(widthScale, Math.max(0, maxHeight) / size.height);
  return { width: size.width * scale, height: size.height * scale };
}
export const pendingImageHeight = (limit: ImageHeightLimit) => Math.min(280, limit.compact);
