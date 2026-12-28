import { expect, it } from "vitest";
import { DEFAULT_FLOW_TEXT_GEOMETRY as geometry, estimateFlowLayoutHeight } from "./flowLayout";
import { clearImageDimensions, imageDisplaySize, imageHeightLimit, imageRowPadding, rememberImageDimensions } from "./imageDimensions";
import type { ImageAsset } from "../types";
it("estimates resource height before mounting, reuses decoded sizes, and does not cap long text", () => {
  const asset = {id:'00000000-0000-4000-8000-000000000001',sha256:'hash',mimeType:'image/png'} as ImageAsset;
  const assets=new Map([[asset.id,asset]]), image=`![图片](thoughtrail-asset://${asset.id})`;
  clearImageDimensions();
  const plain=estimateFlowLayoutHeight('文字',assets,geometry);
  expect(estimateFlowLayoutHeight(image,assets,geometry)).toBeGreaterThan(plain+100);
  rememberImageDimensions(asset,{width:400,height:1000});
  const known=estimateFlowLayoutHeight(image,assets,geometry);
  // A 2:5 portrait keeps a 135 px short side: 135 × 337.5.
  expect(known).toBeCloseTo(110 + 337.5 + 16 + geometry.lineHeight);
  expect(estimateFlowLayoutHeight(image.replace(')', ' "tr-width=40")'),assets,geometry)).toBeLessThan(known);
  expect(estimateFlowLayoutHeight('长文\n'.repeat(100),assets,geometry)).toBeGreaterThan(2000);
  expect(estimateFlowLayoutHeight('[文件](thoughtrail-file://id)',assets,geometry)).toBeGreaterThan(plain);
  clearImageDimensions();
});

it("bounds default portrait rows by the scroll viewport but leaves a manual width unbounded", () => {
  const asset = { id: "00000000-0000-4000-8000-000000000001", sha256: "portrait", mimeType: "image/png" } as ImageAsset;
  const automatic = '![竖图](thoughtrail-asset://' + asset.id + ')';
  const manual = '![竖图](thoughtrail-asset://' + asset.id + ' "tr-width=600")';
  const assets = new Map([[asset.id, asset]]);
  const small = { ...geometry, imageHeightLimit: imageHeightLimit(360) };
  const large = { ...geometry, imageHeightLimit: imageHeightLimit(720) };
  const estimate = (markdown: string, size: typeof small) => estimateFlowLayoutHeight(markdown, assets, size);
  clearImageDimensions();
  const pending = estimate(automatic, small);
  rememberImageDimensions(asset, { width: 200, height: 1200 });
  expect(estimate(automatic, small)).toBeGreaterThan(pending);
  const row = (markdown: string, size: typeof small) => estimate(markdown, size) - 110 - geometry.lineHeight;
  // The row of a 1:6 portrait, padding included, takes at most half of the scroll viewport.
  expect(row(automatic, small)).toBeCloseTo(180);
  expect(row(automatic, large)).toBeCloseTo(360);
  expect(row(automatic, { ...geometry, imageHeightLimit: imageHeightLimit(1000) })).toBeCloseTo(360 + 16);
  // The stored width is shown as stored, limited only by the picture's 200 pixels.
  expect(estimate(manual, small)).toBe(estimate(manual, large));
  expect(row(manual, large)).toBeCloseTo(1200 + 16);
  const limit = large.imageHeightLimit;
  expect(row(automatic, large)).toBeCloseTo(imageDisplaySize({ width: 200, height: 1200 }, geometry.width, undefined, limit).height +
    imageRowPadding(limit.compact));
  clearImageDimensions();
});
