import { describe, expect, it } from "vitest";
import { COMPACT_IMAGE_HEIGHT, TALL_IMAGE_HEIGHT, imageDisplaySize, imageHeightLimit, imageRowPadding } from "./imageDimensions";
import { MAX_IMAGE_WIDTH } from "./images";

// A typical single view: its default bounds are 135 and 360.
const ordinary = imageHeightLimit(900);
const shown = (width: number, height: number, limit = ordinary, displayWidth?: number, available = 760) => {
  const size = imageDisplaySize({ width, height }, available, displayWidth, limit);
  return { width: Math.round(size.width * 10) / 10, height: Math.round(size.height * 10) / 10 };
};

describe("default image previews", () => {
  it("keeps landscape and square pictures at the compact height", () => {
    expect(ordinary).toEqual({ compact: COMPACT_IMAGE_HEIGHT, tall: TALL_IMAGE_HEIGHT });
    // The author's reference screenshot stays 294 × 135.
    expect(shown(1176, 540)).toEqual({ width: 294, height: 135 });
    expect(shown(1000, 1000)).toEqual({ width: 135, height: 135 });
  });

  it("lets a portrait keep a short side of about 135 px up to 360 px high", () => {
    expect(shown(1080, 1920)).toEqual({ width: 135, height: 240 });
    expect(shown(600, 1800)).toEqual({ width: 120, height: 360 });
    expect(shown(500, 5000)).toEqual({ width: 36, height: 360 });
  });

  it("limits a portrait row to half of a short viewport and shrinks the compact height as before", () => {
    const low = imageHeightLimit(400);
    expect(low.compact).toBe(116);
    const portrait = shown(1080, 1920, low);
    expect(portrait.height + imageRowPadding(low.compact)).toBeLessThanOrEqual(200);
    expect(portrait.height).toBe(184);
    expect(shown(1176, 540, low).height).toBe(116);
    // Even a tiny viewport never makes the portrait bound smaller than the landscape one.
    const tiny = imageHeightLimit(60);
    expect(tiny.tall).toBeGreaterThanOrEqual(tiny.compact);
  });

  it("leaves small pictures at their natural size and respects the editor width", () => {
    expect(shown(24, 12)).toEqual({ width: 24, height: 12 });
    expect(shown(90, 160)).toEqual({ width: 90, height: 160 });
    expect(shown(1080, 1920, ordinary, undefined, 100)).toEqual({ width: 100, height: 177.8 });
  });

  it("uses a custom editor-height percentage for every unsized picture", () => {
    const custom = imageHeightLimit(600, 50);
    expect(custom).toEqual({ compact: 284, tall: 284 });
    expect(shown(1080, 1920, custom).height).toBe(284);
    expect(shown(2000, 1000, custom).height).toBe(284);
  });
});

describe("manual image widths", () => {
  it("shows the stored width without any height bound", () => {
    const low = imageHeightLimit(300, 5);
    expect(shown(200, 1200, low, 600)).toEqual({ width: 200, height: 1200 });
    expect(shown(200, 1200, low, 150)).toEqual({ width: 150, height: 900 });
    expect(shown(1080, 1920, ordinary, 900, 700)).toEqual({ width: 700, height: 1244.4 });
  });

  it("lets plus reach the smaller of the editor width and the original pixels", () => {
    expect(shown(200, 1200, ordinary, MAX_IMAGE_WIDTH).width).toBe(200);
    expect(shown(1080, 1920, ordinary, MAX_IMAGE_WIDTH, 700).width).toBe(700);
  });
});
